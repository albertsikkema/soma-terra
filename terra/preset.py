"""TERRA preset records (the payload of a .smp file / EEPROM image).

A dump is 4032 bytes: 6 banks x 16 presets of 32-byte records, then a
pitch-shifter area from 0xC00 (layout not decoded here). Erased records are
all 0xFF. Field layout from our own firmware analysis.
"""

from dataclasses import dataclass

RECORD_SIZE = 32
SENSOR_COUNT = 12
KNOB_COUNT = 6
PRESET_COUNT = 96
DUMP_SIZE = 4032
PITCH_SHIFTER_AREA = PRESET_COUNT * RECORD_SIZE  # 0xC00
EMPTY_RECORD = b"\xff" * RECORD_SIZE


@dataclass(frozen=True)
class Preset:
    notes: tuple[int, ...]  # MIDI note per sensor, 0-127
    pitch_shifter: int  # 12-bit index
    microtune: tuple[int, ...]  # per sensor, int8 in 1/125 semitone
    engine: int  # algorithm, 0-63
    echo: bool
    variation: int  # 0-63
    gyro_sensitivity: int  # 0-7
    knobs: tuple[int, ...]  # knob0..knob5, 0-255

    @classmethod
    def decode(cls, record: bytes) -> "Preset":
        if len(record) != RECORD_SIZE:
            raise ValueError(f"record must be {RECORD_SIZE} bytes, got {len(record)}")
        notes = record[0:12]
        mode, extra = record[24], record[25]
        return cls(
            notes=tuple(b & 0x7F for b in notes),
            pitch_shifter=sum((b >> 7) << n for n, b in enumerate(notes)),
            microtune=tuple(b - 256 if b > 127 else b for b in record[12:24]),
            engine=mode & 0x3F,
            echo=bool(mode & 0x40),
            variation=(mode >> 7) | ((extra >> 3) << 1),
            gyro_sensitivity=extra & 0x07,
            knobs=tuple(record[26:32]),
        )

    def encode(self) -> bytes:
        self._validate()
        notes = bytes(note | ((self.pitch_shifter >> n) & 1) << 7 for n, note in enumerate(self.notes))
        microtune = bytes(m & 0xFF for m in self.microtune)
        mode = self.engine | self.echo << 6 | (self.variation & 1) << 7
        extra = self.gyro_sensitivity | (self.variation >> 1) << 3
        return notes + microtune + bytes([mode, extra]) + bytes(self.knobs)

    def _validate(self) -> None:
        checks = {
            "notes": len(self.notes) == SENSOR_COUNT and all(0 <= n <= 127 for n in self.notes),
            "pitch_shifter": 0 <= self.pitch_shifter < 1 << 12,
            "microtune": len(self.microtune) == SENSOR_COUNT and all(-128 <= m <= 127 for m in self.microtune),
            "engine": 0 <= self.engine < 64,
            "variation": 0 <= self.variation < 64,
            "gyro_sensitivity": 0 <= self.gyro_sensitivity < 8,
            "knobs": len(self.knobs) == KNOB_COUNT and all(0 <= k <= 255 for k in self.knobs),
        }
        bad = [name for name, ok in checks.items() if not ok]
        if bad:
            raise ValueError(f"invalid preset fields: {', '.join(bad)}")


def split_dump(dump: bytes) -> list[bytes | None]:
    """Return the 96 preset records of a dump in bank-major order; None = empty."""
    if len(dump) != DUMP_SIZE:
        raise ValueError(f"dump must be {DUMP_SIZE} bytes, got {len(dump)}")
    records = (dump[i : i + RECORD_SIZE] for i in range(0, PITCH_SHIFTER_AREA, RECORD_SIZE))
    return [None if r == EMPTY_RECORD else r for r in records]


def slot_index(bank: int, preset: int) -> int:
    """Record index of bank 0-5, preset 0-15."""
    if not (0 <= bank < 6 and 0 <= preset < 16):
        raise ValueError(f"bank {bank} / preset {preset} out of range")
    return bank * 16 + preset
