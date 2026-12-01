#!/usr/bin/env bash
# Import build/app.bin into a fresh headless Ghidra project, analyse it and export
# the decompiled functions to build/decomp/. Needs Ghidra (`analyzeHeadless` on PATH, or
# GHIDRA_HEADLESS=/path/to/ghidra/support/analyzeHeadless) and build/ram from tools/scatterload.py.
set -euo pipefail
cd "$(dirname "$0")/.."

HEADLESS=${GHIDRA_HEADLESS:-analyzeHeadless}
SVD=${SVD:-build/STM32H743.svd}
for f in build/app.bin build/ram/itcm.bin build/ram/dtcm.bin "$SVD"; do
    [[ -f $f ]] || { echo "missing $f" >&2; exit 1; }
done

rm -rf build/ghidra build/decomp
mkdir -p build/ghidra
GHIDRA_HEADLESS_MAXMEM=${GHIDRA_HEADLESS_MAXMEM:-2G} "$HEADLESS" build/ghidra Terra \
    -import build/app.bin \
    -processor ARM:LE:32:Cortex -loader BinaryLoader -loader-baseAddr 0x08020000 \
    -scriptPath tools/ghidra \
    -preScript TerraSetup.java build/ram "$SVD" \
    -postScript TerraFindCode.java \
    -postScript ApplySymbols.java notes/symbols.md \
    -postScript ExportDecomp.java build/decomp \
    2>&1 | tee build/analyze.log | grep -E "TerraSetup|TerraFindCode|ApplySymbols|ExportDecomp|ERROR|Exception" || true
if ! grep -q "symbols: applied" build/analyze.log || ! grep -q "decomp: .* exported" build/analyze.log; then
    echo "analysis failed, see build/analyze.log" >&2
    exit 1
fi
