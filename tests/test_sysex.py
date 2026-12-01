import pytest

from terra.sysex import (
    Command, Reply, Request, build_request, pack7, parse_reply, parse_request, unpack7,
)


def test_pack7_word_order_matches_v17_firmware():
    # STM32 loads AB CD EF 12 as 0x12EFCDAB, then emits high bits first.
    raw = bytes.fromhex("ab cd ef 12")
    wire = bytes.fromhex("01 17 3f 1b 2b")
    assert pack7(raw) == wire
    assert unpack7(wire) == raw


@pytest.mark.parametrize("data", [b"", b"\x00" * 4, b"\xff" * 4, bytes(range(256)), b"\x80\x7f\x01\xfe" * 3])
def test_pack7_round_trip(data):
    packed = pack7(data)
    assert len(packed) == len(data) // 4 * 5
    assert all(b < 0x80 for b in packed)
    assert unpack7(packed) == data


def test_pack7_all_ones():
    assert pack7(b"\xff" * 4) == bytes([0x0F, 0x7F, 0x7F, 0x7F, 0x7F])


@pytest.mark.parametrize("bad", [b"\x00", b"\x00" * 5])
def test_pack7_rejects_partial_words(bad):
    with pytest.raises(ValueError):
        pack7(bad)


@pytest.mark.parametrize("bad", [b"\x00" * 4, bytes([0x10, 0, 0, 0, 0]), bytes([0, 0x80, 0, 0, 0])])
def test_unpack7_rejects_invalid(bad):
    with pytest.raises(ValueError):
        unpack7(bad)


def test_build_request_framing():
    msg = build_request(Command.WRITE_PRESET, 0, 1, b"\x01\x02\x03\x04")
    assert msg == bytes([0xF0, 0x7E, 0x54, 0x45, 0x52, 0x07, 0x00, 0x01, 0x07]) + pack7(b"\x01\x02\x03\x04") + b"\xf7"


def test_read_full_dump_request():
    assert build_request(Command.READ_DUMP, 0x7F, 0x7F) == bytes.fromhex("f07e544552 00 7f 7f 00 f7")


def test_request_round_trip():
    req = Request(Command.WRITE_SCALE, 5, 0x7F, bytes(range(8)))
    assert parse_request(build_request(req.command, req.bank, req.preset, req.data)) == req


@pytest.mark.parametrize("bank, preset", [(6, 0), (-1, 0), (0, 16), (0, 0x7E)])
def test_build_request_rejects_bad_address(bank, preset):
    with pytest.raises(ValueError):
        build_request(Command.READ_PRESET, bank, preset)


def test_build_request_rejects_unknown_command():
    with pytest.raises(ValueError):
        build_request(0x0C, 0, 0)


@pytest.mark.parametrize("msg", [
    bytes.fromhex("f07e54455206000007f7"),  # repeat mismatch
    bytes.fromhex("f07e54455206000006"),  # no F7
    bytes.fromhex("f07e41424306000006f7"),  # wrong device id
    bytes.fromhex("f07e545206f7"),  # too short
])
def test_parse_request_rejects_malformed(msg):
    with pytest.raises(ValueError):
        parse_request(msg)


def test_parse_reply_ok_and_fail():
    data = pack7(b"\xde\xad\xbe\xef")
    ok = parse_reply(bytes.fromhex("f07e544552 06 01 02 00") + data + b"\xf7")
    assert ok == Reply(Command.READ_PRESET, 1, 2, True, b"\xde\xad\xbe\xef")
    fail = parse_reply(bytes.fromhex("f07e54455207010201f7"))
    assert fail == Reply(Command.WRITE_PRESET, 1, 2, False, b"")


def test_parse_reply_rejects_bad_ack():
    with pytest.raises(ValueError):
        parse_reply(bytes.fromhex("f07e54455207010202f7"))
