"""TERRA V1.7 .smp files and the unframed data carried by SysEx.

Header byte 4 selects the record type. V1.7 writes zero to bytes 5–7
and doesn't check them on input (see notes/symbols.md).
"""

from enum import IntEnum

from terra.container import decode_container, encode_container
from terra.preset import DUMP_SIZE, RECORD_SIZE


class SmpKind(IntEnum):
    PRESET = 2
    FULL_DUMP = 3
    PITCH_SHIFTER = 4


_PAYLOAD_SIZES = {
    SmpKind.PRESET: RECORD_SIZE,
    SmpKind.FULL_DUMP: DUMP_SIZE,
    SmpKind.PITCH_SHIFTER: RECORD_SIZE,
}


def _check_size(kind: SmpKind, payload: bytes) -> None:
    expected = _PAYLOAD_SIZES[kind]
    if len(payload) != expected:
        raise ValueError(f"{kind.name} payload must be {expected} bytes, got {len(payload)}")


def encode_smp(kind: SmpKind, payload: bytes) -> bytes:
    """Wrap a raw preset, pitch-shifter record, or full EEPROM dump."""
    kind = SmpKind(kind)
    _check_size(kind, payload)
    return encode_container(bytes([kind, 0, 0, 0]), payload)


def decode_smp(blob: bytes) -> tuple[SmpKind, bytes]:
    """Check the header, CRC and payload size; return the record type and data."""
    metadata, payload = decode_container(blob)
    kind = SmpKind(metadata[0])
    _check_size(kind, payload)
    return kind, payload
