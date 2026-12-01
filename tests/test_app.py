"""Drives the real Tk window against the demo device. Needs a display (e.g. xvfb-run); skipped otherwise."""

import time

import pytest

tk = pytest.importorskip("tkinter")

from terra import app as app_module
from terra.preset import Preset
from terra.smp import decode_smp
from terra.sysex import Command, parse_request

FX_MIX = 4


@pytest.fixture
def ui(monkeypatch):
    monkeypatch.setattr(app_module, "DEMO_LATENCY", 0.05)
    monkeypatch.setattr(app_module, "port_names", lambda: ([], []))
    try:
        root = tk.Tk()
    except tk.TclError:
        pytest.skip("no display")
    ui = app_module.App(root)
    yield ui
    root.destroy()


def settle(ui, timeout=3.0):
    deadline = time.monotonic() + timeout
    ui.root.update()
    while ui.busy and time.monotonic() < deadline:
        ui.root.update()
        time.sleep(0.01)
    assert not ui.busy, "request did not finish"
    ui.root.update()


def disabled(button) -> bool:
    return button.instate(["disabled"])


def sent(ui):
    return [parse_request(m) for m in ui.session.transport.requests]


def test_apply_and_restore_disabled_until_read(ui):
    assert all(disabled(b) for b in (ui.scale_btn, ui.sound_btn, ui.restore_btn))
    assert not disabled(ui.read_btn)
    ui.read_btn.invoke()
    assert ui.busy and disabled(ui.read_btn) and disabled(ui.sound_btn)  # one request at a time
    settle(ui)
    assert not any(disabled(b) for b in (ui.read_btn, ui.scale_btn, ui.sound_btn, ui.restore_btn))
    assert ui.note_vars[0].get() == "60" and ui.scale_labels[0][0].cget("text") == "72 C4"


def test_slider_edits_send_nothing_until_apply(ui):
    ui.read_btn.invoke()
    settle(ui)
    for value in range(0, 256, 5):
        ui.knob_vars[FX_MIX].set(value)
        ui.root.update()
    ui.note_vars[2].set("65")
    assert len(ui.session.transport.requests) == 1  # only the read
    assert ui.unsent.cget("text") == "Unsent: scale 1 · sound 1"
    ui.sound_btn.invoke()
    settle(ui)
    request = sent(ui)[-1]
    record = decode_smp(request.data)[1]
    assert (request.command, request.bank, request.preset) == (Command.WRITE_SOUND, 0x7F, 0x7F)
    assert record[:26] == ui.session.original[:26]  # unsent scale edit not included
    assert record[26 + FX_MIX] == 255
    assert ui.unsent.cget("text") == "Unsent: scale 1 · sound 0"
    assert "ACK" in ui.status.cget("text")


def test_semitone_up_then_restore(ui):
    ui.read_btn.invoke()
    settle(ui)
    ui.note_vars[0].set("61")
    ui.scale_btn.invoke()
    settle(ui)
    assert Preset.decode(ui.session.transport.live).notes[0] == 61
    ui.restore_btn.invoke()
    settle(ui)
    assert ui.session.transport.live == ui.session.original
    assert ui.note_vars[0].get() == "60"
    assert all(parse_request(m).preset == 0x7F for m in ui.session.transport.requests)


@pytest.mark.parametrize("fault, shown", [("nak", "NAK"), ("timeout", "no reply"), ("bad_crc", "CRC")])
def test_failures_are_not_shown_as_success(ui, monkeypatch, fault, shown):
    ui.read_btn.invoke()
    settle(ui)
    ui.session.timeout = 0.2
    ui.knob_vars[FX_MIX].set(200)
    ui.session.transport.faults.append(fault)
    ui.sound_btn.invoke()
    settle(ui)
    status = ui.status.cget("text")
    if fault == "bad_crc":
        # A write reply carries no data, so only a read can show a CRC failure.
        assert "ACK" in status
        ui.session.transport.faults.append(fault)
        ui.read_btn.invoke()
        settle(ui)
        status = ui.status.cget("text")
    assert "FAILED" in status and shown in status and "ACK." not in status


def test_missing_midi_system_falls_back_to_demo(ui, monkeypatch):
    def broken():
        raise RuntimeError("MidiInAlsa::initialize: error creating ALSA sequencer client object.")

    monkeypatch.setattr(app_module, "port_names", broken)
    ui.rescan_btn.invoke()
    assert ui.in_box["values"] == (app_module.DEMO,)
    assert "MIDI unavailable" in ui.log_text.get("1.0", "end")


def test_partial_restore_names_failed_part(ui):
    ui.read_btn.invoke()
    settle(ui)
    ui.session.timeout = 0.2
    ui.knob_vars[FX_MIX].set(0)
    ui.sound_btn.invoke()
    settle(ui)
    ui.session.transport.faults.extend([None, "timeout"])
    ui.restore_btn.invoke()
    settle(ui)
    status = ui.status.cget("text")
    assert "PARTIAL" in status and "scale restored" in status and "sound NOT restored" in status
    assert "unknown" in ui.knob_labels[FX_MIX][1].cget("text")
    assert ui.unsent.cget("text") == "Unsent: scale 0 · sound ?"
