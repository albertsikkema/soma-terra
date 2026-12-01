import random

import pytest

from terra.demo import SYNTHETIC_PRESET, DemoTerra
from terra.editor import (
    LIVE, BadReply, Nak, ReplyTimeout, Session, check_reply, note_label, sent_note, with_scale,
    with_sound, write_request,
)
from terra.preset import Preset
from terra.smp import SmpKind, decode_smp
from terra.sysex import Command, build_reply, parse_request

FAST = 0.05  # timeout for fault tests


def random_record(rng: random.Random) -> bytes:
    record = bytes(rng.randrange(256) for _ in range(32))
    return bytes([record[0] & 0x7F]) + record[1:]  # byte 0 != 0xFF


def session(**kwargs) -> tuple[Session, DemoTerra]:
    device = DemoTerra(**kwargs)
    return Session(device, timeout=FAST), device


def sent_records(device: DemoTerra) -> list[tuple[Command, bytes]]:
    out = []
    for message in device.requests:
        request = parse_request(message)
        if request.data:
            out.append((request.command, decode_smp(request.data)[1]))
    return out


@pytest.mark.parametrize("seed", range(20))
def test_with_scale_changes_only_scale_fields(seed):
    rng = random.Random(seed)
    base = random_record(rng)
    notes = tuple(rng.randrange(128) for _ in range(12))
    fine = tuple(rng.randrange(-128, 128) for _ in range(12))
    out = with_scale(base, notes, fine)
    assert out[24:] == base[24:]
    assert [b & 0x80 for b in out[:12]] == [b & 0x80 for b in base[:12]]  # pitch-shifter bits kept
    assert Preset.decode(out).notes == notes and Preset.decode(out).microtune == fine


@pytest.mark.parametrize("seed", range(20))
def test_with_sound_changes_only_knob_bytes(seed):
    rng = random.Random(seed)
    base = random_record(rng)
    knobs = tuple(rng.randrange(256) for _ in range(6))
    out = with_sound(base, knobs)
    assert out[:26] == base[:26] and out[26:] == bytes(knobs)


def test_unchanged_edits_reproduce_record_exactly():
    base = SYNTHETIC_PRESET.encode()
    p = Preset.decode(base)
    assert with_scale(base, p.notes, p.microtune) == base
    assert with_sound(base, p.knobs) == base


def test_write_request_targets_live_and_wraps_valid_container():
    record = SYNTHETIC_PRESET.encode()
    for command in (Command.WRITE_SCALE, Command.WRITE_SOUND):
        request = parse_request(write_request(command, record))
        assert (request.command, request.bank, request.preset) == (command, LIVE, LIVE)
        assert decode_smp(request.data) == (SmpKind.PRESET, record)


@pytest.mark.parametrize("command", [Command.WRITE_PRESET, Command.WRITE_DUMP, Command.READ_PRESET])
def test_write_request_refuses_other_commands(command):
    with pytest.raises(ValueError):
        write_request(command, SYNTHETIC_PRESET.encode())


def test_write_request_refuses_record_terra_would_ignore():
    record = b"\xff" + SYNTHETIC_PRESET.encode()[1:]
    with pytest.raises(ValueError, match="0xFF"):
        write_request(Command.WRITE_SCALE, record)


def test_every_request_targets_live_preset():
    s, device = session()
    s.read()
    s.apply_scale((61,) * 12, (3,) * 12)
    s.apply_sound((1, 2, 3, 4, 5, 6))
    s.restore()
    s.read()
    assert len(device.requests) == 6
    assert all(parse_request(m).bank == LIVE and parse_request(m).preset == LIVE for m in device.requests)
    assert device.slot_requests == 0


def test_read_keeps_first_snapshot_as_original():
    s, _ = session()
    first = s.read()
    s.apply_sound((9,) * 6)
    second = s.read()
    assert s.original == first == SYNTHETIC_PRESET.encode()
    assert s.device == second != first


def test_apply_before_read_sends_nothing():
    s, device = session()
    with pytest.raises(RuntimeError):
        s.apply_sound((0,) * 6)
    with pytest.raises(RuntimeError):
        s.restore()
    assert device.requests == []


def test_apply_sound_carries_device_scale_not_unsent_edits():
    s, device = session()
    s.read()
    s.apply_sound((10, 20, 30, 40, 50, 60))
    (command, record), = sent_records(device)
    assert command == Command.WRITE_SOUND
    assert record[:26] == SYNTHETIC_PRESET.encode()[:26]
    assert record[26:] == bytes([10, 20, 30, 40, 50, 60])


def test_apply_scale_then_sound_updates_device_per_section():
    s, device = session()
    s.read()
    notes = tuple(n + 1 for n in SYNTHETIC_PRESET.notes)
    s.apply_scale(notes, SYNTHETIC_PRESET.microtune)
    s.apply_sound((1,) * 6)
    assert Preset.decode(s.device).notes == notes and Preset.decode(s.device).knobs == (1,) * 6
    assert s.device == device.live


def test_read_with_bad_crc_is_not_displayed_or_kept():
    s, device = session()
    device.faults.append("bad_crc")
    with pytest.raises(BadReply, match="CRC"):
        s.read()
    assert s.original is None and s.device is None


@pytest.mark.parametrize("apply", ["scale", "sound"])
def test_nak_is_failure_and_device_state_unchanged(apply):
    s, device = session()
    before = s.read()
    device.faults.append("nak")
    with pytest.raises(Nak):
        s.apply_scale((70,) * 12, (0,) * 12) if apply == "scale" else s.apply_sound((0,) * 6)
    assert s.device == before and not s.unknown


@pytest.mark.parametrize("apply", ["scale", "sound"])
def test_timeout_is_failure_and_marks_section_unknown(apply):
    s, device = session()
    before = s.read()
    device.faults.append("timeout")
    with pytest.raises(ReplyTimeout):
        s.apply_scale((70,) * 12, (0,) * 12) if apply == "scale" else s.apply_sound((0,) * 6)
    assert s.device == before and s.unknown == {apply}
    s.read()
    assert not s.unknown


def test_read_timeout_and_nak_fail():
    s, device = session()
    device.faults.extend(["timeout", "nak"])
    with pytest.raises(ReplyTimeout):
        s.read()
    with pytest.raises(Nak):
        s.read()
    assert s.original is None


def test_restore_returns_live_preset_to_original():
    s, device = session()
    original = s.read()
    s.apply_scale((50,) * 12, (-5,) * 12)
    s.apply_sound((0,) * 6)
    results = s.restore()
    assert [(r.part, r.ok) for r in results] == [("scale", True), ("sound", True)]
    assert device.live == original == s.device


def test_restore_reports_partial_failure():
    s, device = session()
    original = s.read()
    s.apply_scale((50,) * 12, (0,) * 12)
    s.apply_sound((0,) * 6)
    device.faults.extend([None, "timeout"])
    results = s.restore()
    assert results[0].ok and results[0].part == "scale"
    assert not results[1].ok and isinstance(results[1].error, ReplyTimeout)
    # The demo applied the write but dropped the reply, so the editor can't know: it says unknown.
    assert device.live == original
    assert s.unknown == {"sound"} and s.device[24:] != original[24:]


def test_restore_sends_original_scale_bytes_including_pitch_shifter():
    record = bytes([SYNTHETIC_PRESET.encode()[0] | 0x80]) + SYNTHETIC_PRESET.encode()[1:]  # pitch-shifter bit 0
    s, device = session(record=record)
    s.read()
    s.apply_scale((40,) * 12, (0,) * 12)
    s.restore()
    assert device.live == record


@pytest.mark.parametrize("reply", [
    build_reply(Command.WRITE_SOUND, 0, LIVE, True),  # wrong bank echo
    build_reply(Command.WRITE_SCALE, LIVE, LIVE, True),  # wrong command
    b"\xf0\x7e\x54\x45\x52\x09\x7f\x7f\x02\xf7",  # invalid ack byte
])
def test_check_reply_rejects_mismatch(reply):
    with pytest.raises(BadReply):
        check_reply(reply, Command.WRITE_SOUND)


def test_sent_note_matches_hardware_observation():
    # One TERRA, pitch-shifter 0: raw 60 was sent as note 72, which Ableton names C4.
    assert sent_note(60, 0) == 72 and note_label(60, 0) == "72 C4"
    assert note_label(34, 0) == "46 A#1" and note_label(0, 0) == "12 C-1"


def test_labels_match_logged_midi_out_of_one_terra():
    # Stored notes read from the TERRA and the names MIDI Monitor (60 = C3) logged for them.
    stored = (34, 36, 41, 46, 45, 47, 48, 52, 55, 57, 59, 60)
    logged = ("A#1", "C2", "F2", "A#2", "A2", "B2", "C3", "E3", "G3", "A3", "B3", "C4")
    assert tuple(note_label(n, 0).split()[1] for n in stored) == logged


def test_sent_note_unknown_with_pitch_shifter_or_out_of_range():
    assert sent_note(60, 0x001) is None and note_label(60, 0x001) == "?"
    assert sent_note(116, 0) is None and note_label(116, 0) == "?"
