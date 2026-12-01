"""Shared SOMA TERRA container header and STM32 payload CRC."""

import struct

_HEADER = struct.Struct("<4s4s4sI")


def stm32_crc(data: bytes) -> int:
    """CRC-32 polynomial 0x04C11DB7, initial value all ones, LE input words."""
    if len(data) % 4:
        raise ValueError(f"payload length {len(data)} is not a multiple of 4")
    crc = 0xFFFFFFFF
    for (word,) in struct.iter_unpack("<I", data):
        crc ^= word
        for _ in range(32):
            crc = ((crc << 1) ^ 0x04C11DB7 if crc & 0x80000000 else crc << 1) & 0xFFFFFFFF
    return crc


def encode_container(metadata: bytes, payload: bytes) -> bytes:
    if len(metadata) != 4:
        raise ValueError("container metadata must be 4 bytes")
    return _HEADER.pack(b"SOMA", metadata, b"TERR", stm32_crc(payload)) + payload


def decode_container(blob: bytes) -> tuple[bytes, bytes]:
    """Validate a TERRA container and return its four metadata bytes and payload."""
    if len(blob) < _HEADER.size:
        raise ValueError("truncated SOMA TERRA header")
    magic, metadata, product, stored = _HEADER.unpack_from(blob)
    if magic != b"SOMA" or product != b"TERR":
        raise ValueError("not a SOMA TERRA container")
    payload = blob[_HEADER.size:]
    computed = stm32_crc(payload)
    if computed != stored:
        raise ValueError(f"CRC mismatch: stored {stored:08x}, computed {computed:08x}")
    return metadata, payload
