"""Make a TERRA memory file with bank 1 empty: move all presets to banks 2-6.

Reads a full-memory .smp (96 presets + pitch-shifter tables, as TERRA saves with S + G + H or SOMA ships
as TERRA_0.smp), moves the presets and writes a new .smp to load with L + G + H from a FAT32 USB stick
(TERRA loads the first file named TERRA_**.smp).

Each preset keeps its slot (its sensor) within the bank: source banks are placed in order into the lowest
target bank, from bank 2 up, where all their used slots are still free. So full banks move as a whole, and
sparse banks can share one. A preset that can't keep its slot goes to the first free slot, reported. The
pitch-shifter tables after the presets are copied unchanged. A slot counts as used when its byte 0 is not
0xFF (TERRA's own test in preset_load / preset_apply); free slots are written fully erased (0xFF).

usage: uv run python -m tools.move_presets [IN.smp] [OUT.smp]
       defaults: firmware/TERRA_0.smp -> build/TERRA_B1.smp
"""

import sys
from pathlib import Path

from terra.preset import DUMP_SIZE, PITCH_SHIFTER_AREA, RECORD_SIZE, Preset
from terra.smp import SmpKind, decode_smp, encode_smp

BANKS, SLOTS = 6, 16
ERASED = b"\xff" * RECORD_SIZE
ROOT = Path(__file__).resolve().parents[1]


def records(dump: bytes) -> list[bytes]:
    return [dump[i : i + RECORD_SIZE] for i in range(0, PITCH_SHIFTER_AREA, RECORD_SIZE)]


def used(record: bytes) -> bool:
    return record[0] != 0xFF


def plan(dump: bytes, free_bank: int = 0) -> tuple[dict[int, int], list[str]]:
    """Source index -> target index for every used preset, and notes about presets that moved slot."""
    recs = records(dump)
    targets = [b for b in range(BANKS) if b != free_bank]
    taken: set[int] = set()
    moves: dict[int, int] = {}
    notes: list[str] = []
    lowest = 0  # banks are placed in order: a later source bank never goes below an earlier one
    leftovers: list[int] = []
    for bank in range(BANKS):
        slots = [s for s in range(SLOTS) if used(recs[bank * SLOTS + s])]
        if not slots:
            continue
        for i in range(lowest, len(targets)):
            target = targets[i]
            if all(target * SLOTS + s not in taken for s in slots):
                for s in slots:
                    moves[bank * SLOTS + s] = target * SLOTS + s
                    taken.add(target * SLOTS + s)
                lowest = i
                break
        else:
            leftovers += [bank * SLOTS + s for s in slots]
    free = [t * SLOTS + s for t in targets for s in range(SLOTS) if t * SLOTS + s not in taken]
    if len(leftovers) > len(free):
        raise ValueError(f"{len(moves) + len(leftovers)} presets don't fit in {len(targets) * SLOTS} slots")
    for src, dst in zip(leftovers, free, strict=False):
        moves[src] = dst
        notes.append(f"bank {src // SLOTS + 1} slot {src % SLOTS + 1} -> bank {dst // SLOTS + 1} slot "
                     f"{dst % SLOTS + 1}: its own slot was taken, moved to the first free one")
    return moves, notes


def move(dump: bytes, moves: dict[int, int]) -> bytes:
    recs = records(dump)
    out = [ERASED] * (BANKS * SLOTS)
    for src, dst in moves.items():
        out[dst] = recs[src]
    return b"".join(out) + dump[PITCH_SHIFTER_AREA:]


def check(before: bytes, after: bytes, moves: dict[int, int], free_bank: int = 0) -> None:
    """The result must hold every used preset once, byte for byte, an empty free bank and the same tables."""
    if len(after) != DUMP_SIZE or after[PITCH_SHIFTER_AREA:] != before[PITCH_SHIFTER_AREA:]:
        raise AssertionError("pitch-shifter tables changed")
    old, new = records(before), records(after)
    if sorted(r for r in old if used(r)) != sorted(r for r in new if used(r)):
        raise AssertionError("the set of presets changed")
    if any(used(new[free_bank * SLOTS + s]) for s in range(SLOTS)):
        raise AssertionError(f"bank {free_bank + 1} is not empty")
    for src, dst in moves.items():
        if new[dst] != old[src]:
            raise AssertionError(f"slot {dst} doesn't hold source slot {src}")


def describe(record: bytes) -> str:
    p = Preset.decode(record)
    return f"engine {p.engine:2}, sensor-1 note {p.notes[0]}"


def main(argv: list[str]) -> None:
    src = Path(argv[0]) if argv else ROOT / "firmware" / "TERRA_0.smp"
    dst = Path(argv[1]) if len(argv) > 1 else ROOT / "build" / "TERRA_B1.smp"
    kind, dump = decode_smp(src.read_bytes())
    if kind != SmpKind.FULL_DUMP:
        sys.exit(f"{src}: not a full-memory file (kind {kind.name})")
    moves, notes = plan(dump)
    after = move(dump, moves)
    check(dump, after, moves)
    blob = encode_smp(SmpKind.FULL_DUMP, after)
    if decode_smp(blob) != (SmpKind.FULL_DUMP, after):
        raise AssertionError("written file doesn't decode back")
    by_bank: dict[tuple[int, int], list[int]] = {}
    for s, d in sorted(moves.items()):
        by_bank.setdefault((s // SLOTS, d // SLOTS), []).append(s % SLOTS + 1)
    for (sb, db), slots in sorted(by_bank.items()):
        same = all(moves[sb * SLOTS + s - 1] % SLOTS == s - 1 for s in slots)
        print(f"bank {sb + 1} -> bank {db + 1}: slots {', '.join(map(str, slots))}" + ("" if same else " (moved slots)"))
    for note in notes:
        print("note:", note)
    print(f"{len(moves)} presets, bank 1 empty, pitch-shifter tables unchanged")
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(blob)
    print(f"wrote {dst} ({len(blob)} bytes, CRC ok)")


if __name__ == "__main__":
    main(sys.argv[1:])
