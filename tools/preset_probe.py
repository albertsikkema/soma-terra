"""Probe the TERRA V1.7 preset loader in Unicorn: which RAM changes for which record bit.

Runs preset_load (FUN_08038DD8, reads EEPROM 0x40 + slot*0x20 via eeprom_read and applies
it) or preset_apply (FUN_08038AB4, applies a RAM buffer) against a fake I2C EEPROM, starting
from the scatter-loaded RAM images in build/ram, and diffs RAM before/after.
eeprom_read/eeprom_write (addr, buf, len) addresses as documented by terramod
(github.com/toonst/terramod, symbols/terra_v1.7.toml); delay_ms is stubbed.

usage:
  uv run --no-project --with unicorn python tools/preset_probe.py            # field sweep
  uv run --no-project --with unicorn python tools/preset_probe.py HEX32      # one record, full diff
  options: --apply (use FUN_08038AB4(buf, 0) instead of FUN_08038DD8(0, 0)), --slot N
  --save: run preset_save (FUN_08038808) on known globals and decode what it writes
"""
import struct
import sys

from unicorn import UC_ARCH_ARM, UC_HOOK_CODE, UC_MODE_MCLASS, UC_MODE_THUMB, Uc
from unicorn.arm_const import (UC_ARM_REG_LR, UC_ARM_REG_PC, UC_ARM_REG_R0, UC_ARM_REG_R1,
                               UC_ARM_REG_R2, UC_ARM_REG_SP)

LOAD_BASE = 0x08020000
PRESET_LOAD = 0x08038DD8   # (mode, mode2): reads EEPROM[0x40 + slot*0x20]
PRESET_APPLY = 0x08038AB4  # (buf, mode)
PRESET_SAVE = 0x08038808  # (): packs globals into the record and writes EEPROM
EEPROM_READ = 0x0803AE58
EEPROM_WRITE = 0x0803AE78
DELAY_MS = 0x0803A7E8
SLOT = 0x2001C3BC          # current slot index (u32), see FUN_08038808
SCRATCH = 0x2001F000       # free DTCM below the stack for the --apply buffer
STOP = LOAD_BASE + 0x400
RECORD_BUF = 0x2001C2AC    # raw copy of the record that eeprom_read fills (not reported)
RAM = {  # name: (base, size, image)
    "itcm": (0x00000000, 0x10000, "itcm.bin"),
    "dtcm": (0x20000000, 0x20000, "dtcm.bin"),
    "axi": (0x24000000, 0x80000, "axi.bin"),
    "sram123": (0x30000000, 0x48000, "sram123.bin"),
    "sram4": (0x38000000, 0x10000, "sram4.bin"),
}
PERIPH = [(0x40000000, 0x20000000)]  # APB/AHB peripherals as plain RAM (GPIO etc.)
NAMES = {  # address: (name, type)
    0x20019B02: ("engine", "<H"), 0x20019B06: ("gyro_sens", "<H"), 0x20019B08: ("echo?", "<H"),
    0x20019B0A: ("variation", "<H"), 0x20019B14: ("gyro_gain f", "<f"),
    0x2001C3A8: ("preset_loaded flag", "<I"), 0x2001C3AC: ("same_engine flag", "<I"),
    0x20003394 + 0x1DE: ("ctx+1DE tail_index", "<H"), 0x20003394 + 0x1E0: ("ctx+1E0", "<H"),
    0x20003394 + 0x200: ("ctx+200", "<I"), 0x20003394 + 0x204: ("ctx+204 engine_changed", "<I"),
}
for i in range(6):
    NAMES[0x20003394 + 0x1A8 + 4 * i] = (f"ctx+{0x1A8 + 4 * i:X} knob{i}", "<f")


class Fw:
    def __init__(self, ramdir="build/ram", app="build/app.bin"):
        with open(app, "rb") as f:
            self.image = f.read()
        self.ramdir = ramdir
        self.eeprom = bytearray(0x1000)
        self.writes = []

    def _uc(self):
        uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
        uc.mem_map(LOAD_BASE, (len(self.image) + 0xFFFF) & ~0xFFFF)
        uc.mem_write(LOAD_BASE, self.image)
        for base, size, img in RAM.values():
            uc.mem_map(base, size)
            with open(f"{self.ramdir}/{img}", "rb") as f:
                uc.mem_write(base, f.read()[:size])
        for base, size in PERIPH:
            uc.mem_map(base, size)
        uc.hook_add(UC_HOOK_CODE, self._stub, begin=EEPROM_READ, end=EEPROM_READ + 1)
        uc.hook_add(UC_HOOK_CODE, self._stub, begin=EEPROM_WRITE, end=EEPROM_WRITE + 1)
        uc.hook_add(UC_HOOK_CODE, self._stub, begin=DELAY_MS, end=DELAY_MS + 1)
        return uc

    def _stub(self, uc, addr, _size, _data):
        a, buf, n = (uc.reg_read(r) for r in (UC_ARM_REG_R0, UC_ARM_REG_R1, UC_ARM_REG_R2))
        if addr == EEPROM_READ:
            uc.mem_write(buf, bytes(self.eeprom[a:a + n]))
        elif addr == EEPROM_WRITE:
            self.writes.append((a, bytes(uc.mem_read(buf, n))))
        uc.reg_write(UC_ARM_REG_R0, 0)
        uc.reg_write(UC_ARM_REG_PC, uc.reg_read(UC_ARM_REG_LR))  # return (LR has thumb bit)

    def run(self, record: bytes, slot=0, apply=False):
        """Return {addr: (old, new)} byte diffs over all RAM after loading `record`."""
        self.eeprom[0x40 + slot * 0x20:0x60 + slot * 0x20] = record
        uc = self._uc()
        uc.mem_write(SLOT, struct.pack("<I", slot))
        before = {n: bytes(uc.mem_read(b, s)) for n, (b, s, _) in RAM.items()}
        uc.reg_write(UC_ARM_REG_SP, 0x2001FF00)
        uc.reg_write(UC_ARM_REG_LR, STOP | 1)
        if apply:
            uc.mem_write(SCRATCH, record)
            uc.reg_write(UC_ARM_REG_R0, SCRATCH)
        else:
            uc.reg_write(UC_ARM_REG_R0, 0)
        uc.reg_write(UC_ARM_REG_R1, 0)
        uc.emu_start((PRESET_APPLY if apply else PRESET_LOAD) | 1, STOP, count=2_000_000)
        if uc.reg_read(UC_ARM_REG_PC) != STOP:
            raise SystemExit(f"did not return: pc={uc.reg_read(UC_ARM_REG_PC):#x}")
        diff = {}
        for n, (b, s, _) in RAM.items():
            after = bytes(uc.mem_read(b, s))
            for i, (x, y) in enumerate(zip(before[n], after)):
                if x != y and not (n == "dtcm" and b + i >= 0x2001F000) \
                        and not RECORD_BUF <= b + i < RECORD_BUF + 0x20:  # skip stack, raw copy
                    diff[b + i] = (x, y)
        self.uc = uc
        return diff


def describe(fw, diff):
    """Group byte diffs into named globals (with values) or raw words."""
    seen, out = set(), []
    for addr in sorted(diff):
        if addr in seen:
            continue
        hit = next(((a, nt) for a, nt in NAMES.items() if a <= addr < a + struct.calcsize(nt[1])), None)
        if hit:
            a, (name, fmt) = hit
            n = struct.calcsize(fmt)
            val = struct.unpack(fmt, bytes(fw.uc.mem_read(a, n)))[0]
            out.append(f"{a:#010x} {name} = {val:.6g}" if fmt == "<f" else f"{a:#010x} {name} = {val}")
        else:
            a, n = addr & ~1, 2
            val = struct.unpack("<h", bytes(fw.uc.mem_read(a, 2)))[0]
            out.append(f"{a:#010x} i16 = {val}")
        seen.update(range(a, a + n))
    return out


def sweep(apply):
    fw = Fw()
    base = bytes(32)
    ref = fw.run(base, apply=apply)
    print("baseline (all-zero record):", "; ".join(describe(fw, ref)))
    ref_vals = {a: v[1] for a, v in ref.items()}
    for byte in range(32):
        bits = range(8) if byte >= 24 or byte in (0, 11, 12) else []
        tests = [(f"b{byte}.{bit}", 1 << bit) for bit in bits] or [(f"b{byte}=0x55", 0x55)]
        for label, val in tests:
            rec = bytearray(base)
            rec[byte] = val
            d = fw.run(bytes(rec), apply=apply)
            changed = {a for a in set(d) | set(ref_vals) if d.get(a, (0, None))[1] != ref_vals.get(a)}
            # only report addresses whose final value differs from the baseline run
            shown = describe(fw, {a: d.get(a, (0, 0)) for a in changed})
            print(f"{label:9} -> {'; '.join(shown) if shown else '(no change vs baseline)'}")


def save_probe():
    """Set known globals, run preset_save (FUN_08038808) and show the record it writes."""
    fw = Fw()
    uc = fw._uc()
    knobs = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]
    uc.mem_write(SLOT, struct.pack("<I", 3))
    uc.mem_write(0x20019B02, struct.pack("<H", 0x2A))  # engine
    uc.mem_write(0x20019B08, struct.pack("<H", 1))     # echo/reverb
    uc.mem_write(0x20019B0A, struct.pack("<H", 0x2B))  # variation
    uc.mem_write(0x20019B06, struct.pack("<H", 5))     # gyro
    uc.mem_write(0x2001C2EC, struct.pack("<6f", *knobs))
    uc.reg_write(UC_ARM_REG_SP, 0x2001FF00)
    uc.reg_write(UC_ARM_REG_LR, STOP | 1)
    uc.emu_start(PRESET_SAVE | 1, STOP, count=2_000_000)
    print("engine=0x2a echo=1 variation=0x2b gyro=5 knobs=", knobs)
    for a, data in fw.writes:
        print(f"eeprom_write {a:#x}: {data.hex(' ')}")
    rec = fw.writes[0][1]
    var = (rec[24] >> 7) | ((rec[25] >> 2) & 0x3E)
    print(f"decoded: engine={rec[24] & 0x3F:#x} echo={rec[24] >> 6 & 1} variation={var:#x} "
          f"gyro={rec[25] & 7} knobs={list(rec[26:32])}")


def main(argv):
    if "--save" in argv:
        return save_probe()
    apply = "--apply" in argv
    slot = int(argv[argv.index("--slot") + 1]) if "--slot" in argv else 0
    args = [a for a in argv if not a.startswith("--") and not (argv.index(a) > 0 and argv[argv.index(a) - 1] == "--slot")]
    if not args:
        return sweep(apply)
    fw = Fw()
    d = fw.run(bytes.fromhex(args[0]), slot=slot, apply=apply)
    print("\n".join(describe(fw, d)))
    for a, data in fw.writes:
        print(f"eeprom_write {a:#x}: {data.hex()}")


if __name__ == "__main__":
    main(sys.argv[1:])
