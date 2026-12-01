"""Run the TERRA V1.7 scatter loader in Unicorn and dump the RAM it initialises.

Reset_Handler (0x08051CC4) calls SCATTERLOAD (0x08051B8C), which walks a table of
copy/zero/decompress entries and returns. We run just that call and dump every RAM
region up to its last non-zero byte, so the ITCM code and initial data can be loaded
into Ghidra. Approach after terramod (github.com/toonst/terramod, tools/scatter_emu.py).

Note: the DTCM dump runs up to INITIAL_SP and includes the emulator's stack use.

usage: uv run --no-project --with unicorn python tools/scatterload.py build/app.bin build/ram
"""
import os
import sys

from unicorn import UC_ARCH_ARM, UC_MODE_MCLASS, UC_MODE_THUMB, Uc
from unicorn.arm_const import UC_ARM_REG_LR, UC_ARM_REG_PC, UC_ARM_REG_SP

LOAD_BASE = 0x08020000
INITIAL_SP = 0x2001CD58
SCATTERLOAD = 0x08051B8C
RETURN_ADDR = LOAD_BASE + 0x400  # inside the vector table area, never executed
REGIONS = {                     # name: (base, size)
    "itcm": (0x00000000, 0x10000),
    "dtcm": (0x20000000, 0x20000),
    "axi": (0x24000000, 0x80000),
    "sram123": (0x30000000, 0x48000),
    "sram4": (0x38000000, 0x10000),
}


def run(image: bytes) -> Uc:
    uc = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    uc.mem_map(LOAD_BASE, (len(image) + 0xFFFF) & ~0xFFFF)
    uc.mem_write(LOAD_BASE, image)
    for base, size in REGIONS.values():
        uc.mem_map(base, size)

    uc.reg_write(UC_ARM_REG_SP, INITIAL_SP)
    uc.reg_write(UC_ARM_REG_LR, RETURN_ADDR | 1)
    uc.emu_start(SCATTERLOAD | 1, RETURN_ADDR, count=10_000_000)
    pc = uc.reg_read(UC_ARM_REG_PC)
    if pc != RETURN_ADDR:
        raise SystemExit(f"scatter loader did not return: stopped at {pc:#x}")
    return uc


def main(app: str, outdir: str) -> None:
    with open(app, "rb") as f:
        uc = run(f.read())
    os.makedirs(outdir, exist_ok=True)
    for name, (base, size) in REGIONS.items():
        data = bytes(uc.mem_read(base, size)).rstrip(b"\0")
        with open(os.path.join(outdir, f"{name}.bin"), "wb") as f:
            f.write(data)
        print(f"{name:8} {base:#010x} non-zero extent {len(data):#x}")


if __name__ == "__main__":
    main(*sys.argv[1:3])
