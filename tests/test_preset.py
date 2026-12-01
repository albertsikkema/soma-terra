from pathlib import Path

import pytest

from terra.preset import DUMP_SIZE, Preset, slot_index, split_dump

DUMP_PATH = Path(__file__).parent.parent / "build" / "presets.bin"


def make_preset(**changes) -> Preset:
    fields = dict(
        notes=tuple(range(60, 72)), pitch_shifter=0xA5C, microtune=(-128, 127, 0, -1) * 3,
        engine=63, echo=True, variation=0b101011, gyro_sensitivity=5, knobs=(0, 1, 127, 128, 254, 255),
    )
    return Preset(**(fields | changes))


def test_encode_bit_layout():
    raw = make_preset().encode()
    assert len(raw) == 32
    assert raw[0] == 60 and raw[2] == 0x80 | 62  # bit 2 of 0xA5C is set
    assert raw[12:16] == bytes([0x80, 0x7F, 0x00, 0xFF])
    assert raw[24] == 0x80 | 0x40 | 63  # variation bit 0, echo, engine
    assert raw[25] == (0b10101 << 3) | 5
    assert raw[26:] == bytes([0, 1, 127, 128, 254, 255])


@pytest.mark.parametrize("raw", [bytes(32), b"\xff" * 32, bytes(range(32)), bytes(range(224, 256))])
def test_decode_encode_round_trip(raw):
    assert Preset.decode(raw).encode() == raw


def test_preset_round_trip():
    preset = make_preset()
    assert Preset.decode(preset.encode()) == preset


def test_decode_rejects_wrong_length():
    with pytest.raises(ValueError):
        Preset.decode(bytes(31))


@pytest.mark.parametrize("changes", [
    {"engine": 64}, {"variation": -1}, {"gyro_sensitivity": 8}, {"pitch_shifter": 1 << 12},
    {"notes": (128,) * 12}, {"microtune": (128,) * 12}, {"knobs": (256,) * 6}, {"knobs": (0,) * 5},
])
def test_encode_rejects_out_of_range(changes):
    with pytest.raises(ValueError):
        make_preset(**changes).encode()


def test_split_dump_marks_empty_records():
    record = make_preset().encode()
    dump = record + b"\xff" * (DUMP_SIZE - 32)
    slots = split_dump(dump)
    assert len(slots) == 96
    assert slots[0] == record and slots[1:] == [None] * 95


def test_split_dump_rejects_wrong_size():
    with pytest.raises(ValueError):
        split_dump(bytes(DUMP_SIZE - 1))


def test_slot_index():
    assert slot_index(0, 0) == 0 and slot_index(5, 15) == 95
    with pytest.raises(ValueError):
        slot_index(6, 0)


def test_real_dump_round_trips():
    if not DUMP_PATH.exists():
        pytest.skip(f"{DUMP_PATH} not present")
    records = [r for r in split_dump(DUMP_PATH.read_bytes()) if r is not None]
    assert records
    for record in records:
        assert Preset.decode(record).encode() == record
