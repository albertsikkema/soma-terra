// Post-analysis export: decompile every function to <out dir>/<addr>_<name>.c and write
// <out dir>/functions.tsv (address, name, size, callers) so the output can be searched with rg.
// callers = functions that call or jump to the entry, directly or through thunks (veneers).
// Also writes <out dir>/gaps.tsv: undefined byte ranges in FLASH and the ITCM image with a rough kind.
// Script args: <out dir>
// @category TERRA

import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.listing.Function;
import java.io.File;
import java.io.PrintWriter;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressRange;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.address.AddressSetView;
import ghidra.program.model.mem.Memory;
import ghidra.program.model.mem.MemoryBlock;
import ghidra.program.model.symbol.Reference;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Files;
import java.util.HashSet;
import java.util.Set;

public class ExportDecomp extends GhidraScript {
    @Override
    public void run() throws Exception {
        File out = new File(getScriptArgs()[0]);
        out.mkdirs();
        DecompInterface dec = new DecompInterface();
        dec.openProgram(currentProgram);
        int ok = 0, failed = 0;
        try (PrintWriter index = new PrintWriter(new File(out, "functions.tsv"))) {
            index.println("address\tname\tsize\tcallers");
            for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
                monitor.checkCancelled();
                String addr = String.format("%08x", f.getEntryPoint().getOffset());
                index.printf("%s\t%s\t%d\t%d%n", addr, f.getName(), f.getBody().getNumAddresses(),
                    callers(f).size());
                String body;
                if (f.isThunk()) { // veneers (ldr.w pc,[pc,#0]) and single-branch stubs
                    Function t = f.getThunkedFunction(true);
                    body = String.format("// thunk to %s @ 0x%08x%n", t.getName(), t.getEntryPoint().getOffset());
                    ok++;
                } else {
                    DecompileResults r = dec.decompileFunction(f, 60, monitor);
                    body = r.decompileCompleted() ? r.getDecompiledFunction().getC()
                        : "/* decompile failed: " + r.getErrorMessage() + " */\n";
                    if (r.decompileCompleted()) ok++; else failed++;
                }
                String file = addr + "_" + f.getName().replaceAll("[^A-Za-z0-9_.]", "_") + ".c";
                Files.writeString(new File(out, file).toPath(), "// " + f.getName() + " @ 0x" + addr + "\n" + body);
            }
        } finally {
            dec.dispose();
        }
        long bytes = 0;
        for (Function f : currentProgram.getFunctionManager().getFunctions(true)) bytes += f.getBody().getNumAddresses();
        println("decomp: " + currentProgram.getFunctionManager().getFunctionCount() + " functions, " + bytes
            + " bytes in function bodies");
        println("decomp: " + ok + " functions exported, " + failed + " failed, to " + out);
        writeGaps(new File(out, "gaps.tsv"));
    }

    void writeGaps(File file) throws Exception {
        Memory mem = currentProgram.getMemory();
        long total = 0;
        int n = 0;
        try (PrintWriter w = new PrintWriter(file)) {
            w.println("address\tsize\tkind");
            for (String name : new String[] {"FLASH", "ITCM"}) {
                MemoryBlock b = mem.getBlock(name);
                Address end = b.getEnd();
                while (end.compareTo(b.getStart()) > 0 && mem.getByte(end) == 0) end = end.previous(); // ITCM image
                AddressSetView gaps = currentProgram.getListing().getUndefinedRanges(
                    new AddressSet(b.getStart(), end), true, monitor);
                for (AddressRange r : gaps) {
                    byte[] bytes = new byte[(int) r.getLength()];
                    mem.getBytes(r.getMinAddress(), bytes);
                    w.printf("%08x\t%d\t%s%n", r.getMinAddress().getOffset(), bytes.length, kind(bytes));
                    total += bytes.length;
                    n++;
                }
            }
        }
        println("decomp: " + n + " undefined gaps, " + total + " bytes, to " + file);
    }

    // Rough guess: padding, ascii, pointers, float32 or data.
    static String kind(byte[] b) {
        int zero = 0, text = 0;
        for (byte x : b) {
            if (x == 0 || x == (byte) 0xFF) zero++;
            if ((x >= 0x20 && x < 0x7F) || x == 0 || x == '\n') text++;
        }
        if (zero == b.length) return "padding";
        if (b.length >= 4 && text * 10 >= b.length * 9 && zero < b.length / 2) return "ascii";
        int words = b.length / 4, ptr = 0, flt = 0;
        ByteBuffer bb = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < words; i++) {
            long v = bb.getInt(i * 4) & 0xFFFFFFFFL;
            long top = v >>> 24;
            if (top == 0x08 || top == 0x20 || top == 0x24 || top == 0x30 || top == 0x38 || top == 0x40) ptr++;
            float f = Math.abs(Float.intBitsToFloat((int) v));
            if (v == 0 || (f > 1e-6f && f < 1e6f)) flt++;
        }
        if (words > 0 && ptr * 2 >= words) return "pointers";
        if (words > 0 && flt * 4 >= words * 3) return "float32";
        return "data";
    }

    Set<Function> callers(Function f) {
        Set<Function> out = new HashSet<>();
        Set<Address> entries = new HashSet<>();
        entries.add(f.getEntryPoint());
        Address[] thunks = f.getFunctionThunkAddresses(true);
        if (thunks != null) entries.addAll(java.util.List.of(thunks));
        for (Address e : entries) {
            for (Reference r : getReferencesTo(e)) {
                Function c = getFunctionContaining(r.getFromAddress());
                if (r.getReferenceType().isFlow() && c != null && !entries.contains(c.getEntryPoint())) out.add(c);
            }
        }
        return out;
    }
}
