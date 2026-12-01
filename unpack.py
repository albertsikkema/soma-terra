#!/usr/bin/env python3
"""Check a SOMA container (.smf firmware or .smp presets) and write its payload.

Header: "SOMA", 4 metadata bytes, "TERR", u32 LE CRC over 0x10..EOF (STM32 hardware CRC:
poly 0x04C11DB7, init 0xFFFFFFFF, no reflection, little-endian 32-bit words).
The .smf payload is the application image that loads at 0x08020000.

usage: unpack.py firmware/TERRA_V1.7.smf build/app.bin
"""
import sys

from terra.container import decode_container


def unpack(blob: bytes) -> bytes:
    _, payload = decode_container(blob)
    return payload


def main() -> None:
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    src, dst = sys.argv[1:]
    with open(src, "rb") as f:
        payload = unpack(f.read())
    with open(dst, "wb") as f:
        f.write(payload)
    print(f"{src}: CRC ok, {len(payload)} bytes -> {dst}")


if __name__ == "__main__":
    main()
