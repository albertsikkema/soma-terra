"""Write web/vectors.json: bytes produced by the Python codecs, which the JS port must reproduce.

usage: uv run python -m tools.make_vectors
"""

import json
import random
from pathlib import Path

from terra.container import encode_container, stm32_crc
from terra.preset import Preset
from terra.smp import SmpKind, decode_smp, encode_smp
from terra.sysex import Command, build_reply, build_request, pack7, parse_reply, unpack7

OUT = Path(__file__).resolve().parents[1] / "web" / "vectors.json"


def rand_bytes(rng: random.Random, n: int) -> bytes:
    return bytes(rng.randrange(256) for _ in range(n))


def preset_fields(p: Preset) -> dict:
    return {
        "notes": list(p.notes), "pitchShifter": p.pitch_shifter, "microtune": list(p.microtune),
        "engine": p.engine, "echo": p.echo, "variation": p.variation,
        "gyroSensitivity": p.gyro_sensitivity, "knobs": list(p.knobs),
    }


def errors(fn, cases) -> list[str]:
    """Hex inputs that must make `fn` raise; checked here so the file can't list a valid case."""
    out = []
    for blob in cases:
        try:
            fn(blob)
        except ValueError:
            out.append(blob.hex())
            continue
        raise AssertionError(f"{fn.__name__} accepted {blob.hex()}")
    return out


def main() -> None:
    rng = random.Random(1707)
    data = [b"", bytes(4), b"\xff" * 4, bytes.fromhex("abcdef12"), bytes(range(256))]
    data += [rand_bytes(rng, 4 * rng.randrange(1, 20)) for _ in range(20)]
    records = [bytes(32), b"\xff" * 32, bytes(range(32)), bytes(range(224, 256))]
    records += [rand_bytes(rng, 32) for _ in range(30)]
    smp_cases = [(SmpKind.PRESET, r) for r in records[:6]]
    smp_cases += [(SmpKind.PITCH_SHIFTER, rand_bytes(rng, 32)), (SmpKind.FULL_DUMP, rand_bytes(rng, 4032))]
    requests = [
        (Command.READ_PRESET, 0x7F, 0x7F, b""),
        (Command.READ_DUMP, 0x7F, 0x7F, b""),
        (Command.WRITE_SCALE, 0x7F, 0x7F, encode_smp(SmpKind.PRESET, records[5])),
        (Command.WRITE_SOUND, 0x7F, 0x7F, encode_smp(SmpKind.PRESET, records[6])),
        (Command.WRITE_PRESET, 0, 1, bytes(range(8))),
        (Command.READ_PITCH_SHIFTER, 5, 15, b""),
    ]
    replies = [
        build_reply(Command.READ_PRESET, 0x7F, 0x7F, True, encode_smp(SmpKind.PRESET, records[7])),
        build_reply(Command.WRITE_SOUND, 0x7F, 0x7F, True),
        build_reply(Command.WRITE_SCALE, 0x7F, 0x7F, False),
        bytes.fromhex("f07e544552 06 01 02 00") + pack7(b"\xde\xad\xbe\xef") + b"\xf7",
    ]
    vectors = {
        "generated_by": "tools/make_vectors.py from terra/*.py",
        "pack7": [{"data": d.hex(), "packed": pack7(d).hex()} for d in data],
        "unpack7_errors": errors(unpack7, [bytes(4), bytes([0x10, 0, 0, 0, 0]), bytes([0, 0x80, 0, 0, 0])]),
        "crc": [{"data": d.hex(), "crc": stm32_crc(d)} for d in data],
        "smp": [{"kind": int(k), "payload": p.hex(), "blob": encode_smp(k, p).hex()} for k, p in smp_cases],
        "smp_errors": errors(decode_smp, [
            b"SOMA",
            b"NOPE" + bytes(12),
            encode_container(b"....", bytes(32)),
            encode_container(bytes([2, 0, 0, 0]), bytes(28)),
            encode_smp(SmpKind.PRESET, bytes(32))[:-1] + b"\x01",
        ]),
        "presets": [{"record": r.hex(), "fields": preset_fields(Preset.decode(r))} for r in records],
        "requests": [
            {"command": int(c), "bank": b, "preset": p, "data": d.hex(), "message": build_request(c, b, p, d).hex()}
            for c, b, p, d in requests
        ],
        "replies": [
            {"message": m.hex(), "command": int(r.command), "bank": r.bank, "preset": r.preset,
             "ok": r.ok, "data": r.data.hex()}
            for m, r in ((m, parse_reply(m)) for m in replies)
        ],
    }
    for case in vectors["smp"]:  # sanity: the Python side round-trips its own vectors
        assert decode_smp(bytes.fromhex(case["blob"]))[1].hex() == case["payload"]
    OUT.write_text(json.dumps(vectors, indent=1) + "\n")
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
