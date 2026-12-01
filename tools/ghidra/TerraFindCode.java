// Post-analysis: find functions auto-analysis missed (reached only through pointers, veneers or tail calls).
// Repeats until nothing new:
//  (1) long-branch veneers `ldr.w pc,[pc,#0]` + literal (FLASH<->ITCM), made functions so Ghidra thunks them,
//  (2) Thumb pointers (odd words in FLASH/ITCM/DTCM, or `adr rX, func+1` in code) that point at undefined
//      bytes or at code outside any function (auto-analysis disassembles some without making functions),
//  (3) push {..,lr} / stmdb sp!,{..,lr} prologues in such places,
//  (4) tail-call targets: `b.w` jumps that Ghidra folded into the caller's body across other code, or
//      calls/jumps to code that Ghidra left outside any function,
//  (5) other code left outside functions: a function at its first push (e.g. a leaf behind a const table).
// At the end, orphan code that nothing flows into is cleared (data that auto-analysis disassembled).
// Before each round, bogus data references into ITCM are removed: ITCM sits at 0x0, so NULL-struct
// accesses (ldr r0,[rX,#2] with rX=0) and scalars such as 0x1000 or 0xAC44 (44100) became data refs and
// even blocked the veneers at 0x0 (TerraSetup raises the constant-reference minimum; this catches the rest).
// Candidates from (2) and (3) are kept only if the function's code is self-consistent (no bad
// instruction, no flow into the middle of other code); prologue hits must also reach a return.
// Code disassembled for a rejected candidate is cleared again.
// @category TERRA

import ghidra.app.cmd.disassemble.DisassembleCommand;
import ghidra.app.cmd.function.CreateFunctionCmd;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressIterator;
import ghidra.program.model.address.AddressRange;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.address.AddressSetView;
import ghidra.program.model.listing.Data;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.Listing;
import ghidra.program.model.mem.Memory;
import ghidra.program.model.mem.MemoryBlock;
import ghidra.program.model.symbol.FlowType;
import ghidra.program.model.symbol.Reference;
import ghidra.program.model.symbol.ReferenceManager;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

public class TerraFindCode extends GhidraScript {
    static final String[] CODE = {"FLASH", "ITCM"};
    Memory mem;
    Listing listing;
    int rejected;

    @Override
    public void run() throws Exception {
        mem = currentProgram.getMemory();
        listing = currentProgram.getListing();
        int before = currentProgram.getFunctionManager().getFunctionCount();
        for (int round = 1; round <= 10; round++) {
            int refs = clearItcmDataRefs();
            int found = veneerScan() + pointerScan() + prologueScan() + tailCallScan() + orphanScan();
            analyzeChanges(currentProgram);
            println("round " + round + ": " + refs + " bogus ITCM refs removed, " + found + " new functions");
            if (found == 0) break;
        }
        int cleared = clearDeadOrphans();
        int after = currentProgram.getFunctionManager().getFunctionCount();
        println("findcode: " + before + " -> " + after + " functions, " + rejected + " candidates rejected, "
            + cleared + " bytes of unreachable orphan code cleared");
    }

    boolean isCode(MemoryBlock b) {
        return b != null && b.isExecute() && b.isInitialized() && b.getName().matches("FLASH|ITCM");
    }

    boolean undefinedAt(Address a) {
        return listing.getUndefinedDataAt(a) != null && getFunctionContaining(a) == null;
    }

    // Undefined bytes, or an instruction auto-analysis disassembled but left outside any function.
    boolean freeAt(Address a) {
        return getFunctionContaining(a) == null
            && (listing.getUndefinedDataAt(a) != null || listing.getInstructionAt(a) != null);
    }

    // Makes a function at a candidate entry (disassembling it if needed) and keeps it only if its code
    // is consistent; otherwise removes the function and clears the code it disassembled.
    int tryFunction(Address a, boolean needReturn) throws Exception {
        AddressSetView fresh = null;
        if (listing.getInstructionAt(a) == null) {
            DisassembleCommand cmd = new DisassembleCommand(a, null, true);
            cmd.applyTo(currentProgram, monitor);
            fresh = cmd.getDisassembledAddressSet();
            if (fresh == null || fresh.isEmpty()) return 0;
        }
        Function f = listing.getInstructionAt(a) == null ? null : createFunction(a, null);
        if (f != null && consistent(f.getBody(), needReturn)) return 1;
        if (f != null) removeFunction(f);
        if (fresh != null) clearListing(fresh);
        rejected++;
        return 0;
    }

    // Every flow of the new instructions must land on a new instruction, or on existing code that is not
    // inside another function (or is its entry); a missing instruction there means a bad instruction.
    boolean consistent(AddressSetView set, boolean needReturn) {
        boolean returns = false;
        for (Instruction i : listing.getInstructions(set, true)) {
            FlowType ft = i.getFlowType();
            if (ft.isTerminal()) returns = true;
            Address fall = i.getFallThrough();
            if (fall != null && !set.contains(fall)) return false;
            for (Address t : i.getFlows()) {
                if (set.contains(t)) continue;
                Function g = getFunctionContaining(t);
                if (listing.getInstructionAt(t) == null || (g != null && !g.getEntryPoint().equals(t))) return false;
                if (ft.isJump() && !ft.isConditional()) returns = true; // tail call into existing code
            }
        }
        return returns || !needReturn;
    }

    // Keeps refs into ITCM that are code pointers (function entries) or PC-relative literal loads in ITCM.
    int clearItcmDataRefs() throws Exception {
        MemoryBlock itcm = mem.getBlock("ITCM");
        ReferenceManager rm = currentProgram.getReferenceManager();
        List<Reference> bogus = new ArrayList<>();
        AddressIterator it = rm.getReferenceDestinationIterator(new AddressSet(itcm.getStart(), itcm.getEnd()), true);
        while (it.hasNext()) {
            Address to = it.next();
            if (getFunctionAt(to) != null) continue;
            for (Reference r : getReferencesTo(to)) {
                Address from = r.getFromAddress();
                long d = to.subtract(from);
                boolean literal = itcm.contains(from) && r.getReferenceType().isRead() && d >= 0 && d < 4100;
                if (!r.getReferenceType().isFlow() && !literal) bogus.add(r);
            }
        }
        for (Reference r : bogus) {
            rm.delete(r);
            Data d = listing.getDefinedDataAt(r.getToAddress());
            if (d != null && !rm.hasReferencesTo(d.getAddress())) clearListing(d.getAddress());
        }
        return bogus.size();
    }

    int veneerScan() throws Exception {
        int found = 0;
        for (String name : CODE) {
            MemoryBlock b = mem.getBlock(name);
            for (Address a = b.getStart(); a.compareTo(b.getEnd().subtract(7)) <= 0; a = a.add(4)) {
                if (mem.getInt(a) != 0xF000F8DF || !undefinedAt(a)) continue; // ldr.w pc, [pc, #0]
                if (disassemble(a) && createFunction(a, null) != null) found++;
            }
        }
        return found;
    }

    int pointerScan() throws Exception {
        int found = 0;
        for (String name : new String[] {"FLASH", "ITCM", "DTCM"}) {
            MemoryBlock b = mem.getBlock(name);
            for (Address a = b.getStart(); a.compareTo(b.getEnd().subtract(3)) <= 0; a = a.add(4)) {
                if (listing.getInstructionContaining(a) != null) continue; // literal pools sit in data, not code
                long v = mem.getInt(a) & 0xFFFFFFFFL;
                if ((v & 1) == 0) continue;
                Address t = toAddr(v & ~1L);
                if (!isCode(mem.getBlock(t)) || !freeAt(t)) continue;
                found += tryFunction(t, false);
            }
        }
        // adr/addw rX, pc, #odd: callback pointers such as hdma->XferCpltCallback = UART_DMA...Cplt
        List<Address> adrTargets = new ArrayList<>();
        ReferenceManager rm = currentProgram.getReferenceManager();
        for (String name : CODE) {
            MemoryBlock b = mem.getBlock(name);
            AddressIterator it = rm.getReferenceDestinationIterator(new AddressSet(b.getStart(), b.getEnd()), true);
            while (it.hasNext()) {
                Address to = it.next();
                if ((to.getOffset() & 1) == 0 || !freeAt(to.subtract(1))) continue;
                for (Reference r : getReferencesTo(to)) {
                    if (r.getReferenceType().isData() && listing.getInstructionAt(r.getFromAddress()) != null) {
                        adrTargets.add(to.subtract(1));
                        break;
                    }
                }
            }
        }
        for (Address t : adrTargets) {
            if (freeAt(t)) found += tryFunction(t, false);
        }
        return found;
    }

    int prologueScan() throws Exception {
        List<Address> hits = new ArrayList<>();
        for (String name : CODE) {
            MemoryBlock b = mem.getBlock(name);
            for (Address a = b.getStart(); a.compareTo(b.getEnd().subtract(3)) <= 0; a = a.add(2)) {
                int hw = mem.getShort(a) & 0xFFFF;
                int hw2 = mem.getShort(a.add(2)) & 0xFFFF;
                boolean push = (hw & 0xFF00) == 0xB500;                        // push {..., lr}
                boolean stmdb = hw == 0xE92D && (hw2 & 0x4000) != 0;           // stmdb sp!, {..., lr}
                if ((push || stmdb) && freeAt(a)) hits.add(a);
            }
        }
        int found = 0;
        for (Address a : hits) {
            if (freeAt(a)) found += tryFunction(a, true);
        }
        return found;
    }

    // An unconditional jump whose target lies beyond another function is a tail call; Ghidra folds such a target into the caller when nothing else calls it.
    int tailCallScan() throws Exception {
        Set<Address> targets = new LinkedHashSet<>();
        List<Function> owners = new ArrayList<>();
        for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
            AddressSetView body = f.getBody();
            for (Instruction i : listing.getInstructions(body, true)) {
                FlowType ft = i.getFlowType();
                boolean jump = ft.isJump() && !ft.isConditional() && !ft.isComputed();
                if (!jump && !ft.isCall()) continue;
                for (Address t : i.getFlows()) {
                    // calls marked CALL_TERMINATOR, and jumps to code left outside any function
                    if (!body.contains(t) && listing.getInstructionAt(t) != null && freeAt(t)) {
                        if (targets.add(t)) owners.add(null);
                        continue;
                    }
                    if (!jump || !body.contains(t) || t.equals(f.getEntryPoint())) continue;
                    Address lo = t.compareTo(i.getAddress()) < 0 ? t : i.getAddress();
                    Address hi = t.compareTo(i.getAddress()) < 0 ? i.getAddress() : t;
                    AddressSetView between = new AddressSet(lo, hi).subtract(body);
                    boolean crossesFunction = currentProgram.getFunctionManager().getFunctionsOverlapping(between).hasNext();
                    if (crossesFunction && targets.add(t)) owners.add(f);
                }
            }
        }
        int found = 0, k = 0;
        for (Address t : targets) {
            Function owner = owners.get(k++);
            if (getFunctionAt(t) != null || createFunction(t, null) == null) continue;
            if (owner != null) CreateFunctionCmd.fixupFunctionBody(currentProgram, owner, monitor);
            found++;
        }
        return found;
    }

    AddressSet orphanCode() {
        AddressSet out = new AddressSet();
        for (String name : CODE) {
            MemoryBlock b = mem.getBlock(name);
            for (Instruction i : listing.getInstructions(new AddressSet(b.getStart(), b.getEnd()), true)) {
                if (getFunctionContaining(i.getAddress()) == null) out.add(i.getMinAddress(), i.getMaxAddress());
            }
        }
        return out;
    }

    int orphanScan() throws Exception {
        int found = 0;
        for (AddressRange r : orphanCode()) {
            for (Instruction i : listing.getInstructions(new AddressSet(r), true)) {
                if (i.getMnemonicString().startsWith("push") && freeAt(i.getAddress())) {
                    found += tryFunction(i.getAddress(), true);
                    break;
                }
            }
        }
        return found;
    }

    int clearDeadOrphans() throws Exception {
        int cleared = 0;
        for (AddressRange r : orphanCode()) {
            boolean reached = false;
            for (Instruction i : listing.getInstructions(new AddressSet(r), true)) {
                for (Reference ref : getReferencesTo(i.getAddress())) {
                    if (ref.getReferenceType().isFlow() && !r.contains(ref.getFromAddress())) reached = true;
                }
            }
            if (reached) continue;
            clearListing(r.getMinAddress(), r.getMaxAddress());
            cleared += r.getLength();
        }
        return cleared;
    }
}
