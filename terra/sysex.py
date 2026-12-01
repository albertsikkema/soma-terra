"""TERRA SysEx messages, per the official "TERRA SYSEX IMPLEMENTATION" document.

Request:  F0 7E 54 45 52 <cmd> <bank> <preset> <cmd> <data...> F7
Reply:    F0 7E 54 45 52 <cmd> <bank> <preset> <ack> <data...> F7

The data is a .smp file (see terra.smp) packed 4 bytes -> 5 seven-bit bytes. The spec gives
no payload lengths; a full dump is 4048 bytes (16-byte header + 4032-byte
EEPROM image), as documented in terramod's docs/midi-sysex.md (GPL-2.0,
facts only).
"""

from dataclasses import dataclass
from enum import IntEnum

HEADER = bytes([0xF0, 0x7E, 0x54, 0x45, 0x52])  # F0, non-real-time, "TER"
END = 0xF7
ALL = 0x7F  # bank: full dump; preset: live preset (not stored in EEPROM)
BANK_COUNT = 6
PRESETS_PER_BANK = 16
ACK_OK, ACK_FAIL = 0x00, 0x01


class Command(IntEnum):
    READ_DUMP = 0x00
    WRITE_DUMP = 0x01
    READ_ALL_PITCH_SHIFTERS = 0x02  # TERRA replies with a full dump
    WRITE_ALL_PITCH_SHIFTERS = 0x03
    READ_PITCH_SHIFTER = 0x04
    WRITE_PITCH_SHIFTER = 0x05
    READ_PRESET = 0x06
    WRITE_PRESET = 0x07
    READ_SOUND = 0x08  # TERRA replies with a single preset
    WRITE_SOUND = 0x09
    READ_SCALE = 0x0A  # TERRA replies with a single preset
    WRITE_SCALE = 0x0B


@dataclass(frozen=True)
class Request:
    command: Command
    bank: int
    preset: int
    data: bytes = b""


@dataclass(frozen=True)
class Reply:
    command: Command
    bank: int
    preset: int
    ok: bool
    data: bytes = b""


def pack7(data: bytes) -> bytes:
    """Load each little-endian word and emit its 4+7+7+7+7 bits high-first.

    This matches the STM32 word loads in the V1.7 transmit routines.
    """
    if len(data) % 4:
        raise ValueError(f"data length {len(data)} is not a multiple of 4")
    out = bytearray()
    for i in range(0, len(data), 4):
        word = int.from_bytes(data[i : i + 4], "little")
        out += bytes((word >> shift) & 0x7F for shift in (28, 21, 14, 7, 0))
    return bytes(out)


def unpack7(data: bytes) -> bytes:
    """Inverse of pack7."""
    if len(data) % 5:
        raise ValueError(f"packed length {len(data)} is not a multiple of 5")
    out = bytearray()
    for i in range(0, len(data), 5):
        group = data[i : i + 5]
        if group[0] > 0x0F or max(group) > 0x7F:
            raise ValueError(f"invalid packed group at offset {i}: {group.hex(' ')}")
        word = 0
        for byte in group:
            word = (word << 7) | byte
        out += word.to_bytes(4, "little")
    return bytes(out)


def _check_address(bank: int, preset: int) -> None:
    if not (0 <= bank < BANK_COUNT or bank == ALL):
        raise ValueError(f"bank {bank} out of range")
    if not (0 <= preset < PRESETS_PER_BANK or preset == ALL):
        raise ValueError(f"preset {preset} out of range")


def build_request(command: int, bank: int, preset: int, data: bytes = b"") -> bytes:
    """Frame a message to TERRA; `data` is the unpacked .smp content."""
    command = Command(command)
    _check_address(bank, preset)
    return HEADER + bytes([command, bank, preset, command]) + pack7(data) + bytes([END])


def _split_frame(message: bytes) -> tuple[bytes, bytes]:
    """Return the 4 bytes after the device ID and the packed data."""
    if len(message) < len(HEADER) + 5 or message[: len(HEADER)] != HEADER:
        raise ValueError("not a TERRA SysEx message")
    if message[-1] != END:
        raise ValueError("missing F7 at end of message")
    fields = message[len(HEADER) : len(HEADER) + 4]
    return fields, message[len(HEADER) + 4 : -1]


def parse_request(message: bytes) -> Request:
    (command, bank, preset, repeat), packed = _split_frame(message)
    if repeat != command:
        raise ValueError(f"command byte {command:#x} not repeated (got {repeat:#x})")
    _check_address(bank, preset)
    return Request(Command(command), bank, preset, unpack7(packed))


def build_reply(command: int, bank: int, preset: int, ok: bool, data: bytes = b"") -> bytes:
    """Frame a reply as TERRA sends it (used by the offline demo device)."""
    command = Command(command)
    ack = ACK_OK if ok else ACK_FAIL
    return HEADER + bytes([command, bank, preset, ack]) + pack7(data) + bytes([END])


def parse_reply(message: bytes) -> Reply:
    (command, bank, preset, ack), packed = _split_frame(message)
    if ack not in (ACK_OK, ACK_FAIL):
        raise ValueError(f"invalid ack byte {ack:#x}")
    return Reply(Command(command), bank, preset, ack == ACK_OK, unpack7(packed))
