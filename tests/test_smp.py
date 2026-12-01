from pathlib import Path

import pytest

from terra.container import encode_container, stm32_crc
from terra.smp import SmpKind, decode_smp, encode_smp
from terra.sysex import Command, build_request, parse_request
from unpack import unpack


def test_stm32_crc_known_value():
    assert stm32_crc(bytes(4)) == 0xC704DD7B
    with pytest.raises(ValueError, match="multiple of 4"):
        stm32_crc(bytes(3))


@pytest.mark.parametrize(("kind", "size"), [
    (SmpKind.PRESET, 32),
    (SmpKind.FULL_DUMP, 4032),
    (SmpKind.PITCH_SHIFTER, 32),
])
def test_smp_header_and_round_trip(kind, size):
    payload = bytes(i % 256 for i in range(size))
    blob = encode_smp(kind, payload)
    assert blob[:12] == b"SOMA" + bytes([kind, 0, 0, 0]) + b"TERR"
    assert blob[12:16] == stm32_crc(payload).to_bytes(4, "little")
    assert blob[16:] == payload
    assert decode_smp(blob) == (kind, payload)


def test_preset_write_has_expected_wire_header():
    payload = bytes(range(32))
    msg = build_request(Command.WRITE_PRESET, 0, 0x7F, encode_smp(SmpKind.PRESET, payload))
    # Frame prefix, followed by "SOMA" loaded as 0x414D4F53.
    assert msg[:14] == bytes.fromhex("f0 7e 54 45 52 07 00 7f 07 04 0a 35 1e 53")
    assert len(msg) == 70
    assert decode_smp(parse_request(msg).data) == (SmpKind.PRESET, payload)


@pytest.mark.parametrize(("blob", "error"), [
    (b"SOMA", "truncated"),
    (b"NOPE" + bytes(12), "not a SOMA"),
    (b"SOMA" + bytes(4) + b"NOPE" + bytes(4), "not a SOMA"),
    (encode_container(b"....", bytes(32)), "not a valid SmpKind"),
    (encode_container(bytes([2, 0, 0, 0]), bytes(28)), "must be 32 bytes"),
])
def test_decode_rejects_bad_header_or_size(blob, error):
    with pytest.raises(ValueError, match=error):
        decode_smp(blob)


def test_corrupt_payload_fails_crc():
    blob = encode_smp(SmpKind.PRESET, bytes(32))
    with pytest.raises(ValueError, match="CRC mismatch"):
        decode_smp(blob[:-1] + b"\x01")


def test_encode_rejects_wrong_size():
    with pytest.raises(ValueError, match="must be 4032 bytes"):
        encode_smp(SmpKind.FULL_DUMP, bytes(32))


def test_unroller_keeps_firmware_metadata_opaque():
    assert unpack(encode_container(b"....", bytes(4))) == bytes(4)


def test_stock_smp_round_trip():
    path = Path(__file__).resolve().parents[1] / "firmware" / "TERRA_0.smp"
    if not path.is_file():
        pytest.skip("local stock .smp file is absent")
    original = path.read_bytes()
    kind, payload = decode_smp(original)
    assert kind == SmpKind.FULL_DUMP
    assert encode_smp(kind, payload) == original
