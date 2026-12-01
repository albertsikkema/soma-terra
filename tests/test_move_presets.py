from pathlib import Path

import pytest

from terra.preset import DUMP_SIZE, PITCH_SHIFTER_AREA
from terra.smp import SmpKind, decode_smp, encode_smp
from tools.move_presets import ERASED, check, main, move, plan, records

TAIL = bytes(range(240)) * 4  # stands in for the pitch-shifter area after the 96 presets
assert 96 * 32 + len(TAIL) == DUMP_SIZE


def dump_with(used: dict[int, int]) -> bytes:
    """A dump whose slot index -> record marker (byte 0 = marker, then 31 more bytes)."""
    recs = [ERASED] * 96
    for index, marker in used.items():
        recs[index] = bytes([marker]) + bytes([index]) * 31
    return b"".join(recs) + TAIL


FACTORY_LAYOUT = {**{i: 1 for i in range(16)}, **{16 + i: 2 for i in range(16)}, 32 + 10: 3, 32 + 11: 3,
                  48 + 0: 4, 48 + 4: 4, 48 + 9: 4, **{64 + i: 5 for i in range(16)}, **{80 + i: 6 for i in range(16)}}


def test_factory_layout_keeps_every_slot_and_frees_bank_1():
    dump = dump_with(FACTORY_LAYOUT)
    moves, notes = plan(dump)
    assert notes == []
    assert len(moves) == 69
    assert all(src % 16 == dst % 16 for src, dst in moves.items())  # every preset keeps its sensor
    banks = {src // 16: dst // 16 for src, dst in moves.items()}
    assert banks == {0: 1, 1: 2, 2: 3, 3: 3, 4: 4, 5: 5}  # banks 3 and 4 share one bank
    after = move(dump, moves)
    check(dump, after, moves)
    assert records(after)[:16] == [ERASED] * 16
    assert after[PITCH_SHIFTER_AREA:] == TAIL


def test_colliding_slots_move_to_the_first_free_slot():
    # every bank has slot 1 used: six banks can't keep slot 1 in five target banks
    dump = dump_with({b * 16: b + 1 for b in range(6)})
    moves, notes = plan(dump)
    assert len(moves) == 6 and len(notes) == 1
    check(dump, move(dump, moves), moves)
    assert sorted(moves.values()) == [16, 17, 32, 48, 64, 80]


def test_too_many_presets_are_refused():
    with pytest.raises(ValueError, match="don't fit"):
        plan(dump_with({i: 7 for i in range(81)}))


def test_check_catches_a_lost_preset():
    dump = dump_with(FACTORY_LAYOUT)
    moves, _ = plan(dump)
    broken = bytearray(move(dump, moves))
    broken[16 * 32] = 0xFF  # erase one moved preset
    with pytest.raises(AssertionError):
        check(dump, bytes(broken), moves)


def test_script_writes_a_loadable_file(tmp_path, capsys):
    src, dst = tmp_path / "in.smp", tmp_path / "TERRA_B1.smp"
    src.write_bytes(encode_smp(SmpKind.FULL_DUMP, dump_with(FACTORY_LAYOUT)))
    main([str(src), str(dst)])
    kind, dump = decode_smp(dst.read_bytes())
    assert kind == SmpKind.FULL_DUMP and len(dump) == DUMP_SIZE
    assert "69 presets, bank 1 empty" in capsys.readouterr().out


def test_real_factory_file():
    path = Path(__file__).resolve().parents[1] / "firmware" / "TERRA_0.smp"
    if not path.is_file():
        pytest.skip("local factory .smp is absent")
    _, dump = decode_smp(path.read_bytes())
    moves, notes = plan(dump)
    assert len(moves) == 69 and notes == []
    check(dump, move(dump, moves), moves)
