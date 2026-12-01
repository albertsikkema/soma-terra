// Pre-analysis setup for the TERRA V1.7 image (imported raw at 0x08020000, ARM:LE:32:Cortex).
// Adds the STM32H7 RAM/peripheral blocks, loads the scatter-loaded ITCM code and DTCM data
// (tools/scatterload.py), labels peripheral registers from an SVD and creates the vector-table functions.
// Script args: <ram dir> <svd file>
// @category TERRA

import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.address.AddressSet;
import ghidra.program.model.data.PointerDataType;
import ghidra.program.model.mem.Memory;
import ghidra.program.model.mem.MemoryBlock;
import ghidra.program.model.symbol.SourceType;
import ghidra.program.model.symbol.Symbol;
import ghidra.program.model.symbol.SymbolTable;
import ghidra.program.model.symbol.SymbolType;
import java.io.File;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

public class TerraSetup extends GhidraScript {
    static final long FLASH = 0x08020000L;
    static final long LOAD_DATA = 0x08051EE0L; // scatter-load compressed ITCM/DTCM images up to the end of the image
    static final long DTCM_LOAD_LIMIT = 0x2001C000L; // above this the dump holds the emulator's stack
    static final String[] CORE_VECTORS = {null, "Reset_Handler", "NMI_Handler", "HardFault_Handler",
        "MemManage_Handler", "BusFault_Handler", "UsageFault_Handler", null, null, null, null,
        "SVC_Handler", "DebugMon_Handler", null, "PendSV_Handler", "SysTick_Handler"};

    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        if (args.length != 2) throw new IllegalArgumentException("args: <ram dir> <svd file>");
        File ramDir = new File(args[0]);
        Memory mem = currentProgram.getMemory();

        MemoryBlock flash = mem.getBlock(addr(FLASH));
        flash.setName("FLASH");
        flash.setPermissions(true, false, true);
        mem.split(flash, addr(LOAD_DATA));
        MemoryBlock load = mem.getBlock(addr(LOAD_DATA));
        load.setName("LOAD_DATA");
        load.setPermissions(true, false, false);

        byte[] itcm = Files.readAllBytes(new File(ramDir, "itcm.bin").toPath());
        MemoryBlock b = mem.createInitializedBlock("ITCM", addr(0), 0x10000, (byte) 0, monitor, false);
        b.setPermissions(true, true, true);
        mem.setBytes(addr(0), itcm);
        clearCortexVectorDefaults();
        // ITCM code sits at 0x0: NULL-struct accesses and small scalars would become refs into it.
        for (String opt : new String[] {"Min absolute reference", "Speculative reference min"}) {
            setAnalysisOption(currentProgram, "ARM Constant Reference Analyzer." + opt, "65536");
        }
        // It turns float/code words that look like PERIPH addresses (0x4xxxxxxx) into pointer tables, cutting
        // ITCM DSP code short. Code pointer tables are found by TerraFindCode's pointer scan instead.
        setAnalysisOption(currentProgram, "Create Address Tables", "false");

        byte[] dtcm = Files.readAllBytes(new File(ramDir, "dtcm.bin").toPath());
        int n = (int) Math.min(dtcm.length, DTCM_LOAD_LIMIT - 0x20000000L);
        b = mem.createInitializedBlock("DTCM", addr(0x20000000L), 0x20000, (byte) 0, monitor, false);
        b.setPermissions(true, true, false);
        mem.setBytes(addr(0x20000000L), dtcm, 0, n);

        ram(mem, "AXI_SRAM", 0x24000000L, 0x80000, false);
        ram(mem, "SRAM123", 0x30000000L, 0x48000, false);
        ram(mem, "SRAM4", 0x38000000L, 0x10000, false);
        ram(mem, "PERIPH", 0x40000000L, 0x20000000L, true);
        ram(mem, "SYSTEM", 0xE0000000L, 0x100000, true);

        Map<Integer, String> irqs = loadSvd(new File(args[1]));
        createVectors(irqs);
    }

    // The Cortex pspec puts a vector table (MasterStackPointer, Reset, ... pointers) at 0x0; here 0x0 is
    // ITCM code (long-branch veneers), so drop those labels, entry points and data before analysis.
    void clearCortexVectorDefaults() throws Exception {
        AddressSet range = new AddressSet(addr(0), addr(0x3FF));
        SymbolTable st = currentProgram.getSymbolTable();
        List<Symbol> syms = new ArrayList<>();
        st.getSymbols(range, SymbolType.LABEL, true).forEachRemaining(syms::add);
        for (Symbol s : syms) {
            st.removeExternalEntryPoint(s.getAddress());
            s.delete();
        }
        clearListing(range);
        println("ITCM: removed " + syms.size() + " default vector labels at 0x0");
    }

    void ram(Memory mem, String name, long base, long size, boolean volatil) throws Exception {
        MemoryBlock b = mem.createUninitializedBlock(name, addr(base), size, false);
        b.setPermissions(true, true, false);
        b.setVolatile(volatil);
    }

    Address addr(long a) {
        return currentProgram.getAddressFactory().getDefaultAddressSpace().getAddress(a);
    }

    // Labels PERIPH_REG at every register address; returns IRQ number -> name.
    Map<Integer, String> loadSvd(File svd) throws Exception {
        Document doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(svd);
        Map<String, Element> byName = new HashMap<>();
        NodeList periphs = doc.getElementsByTagName("peripheral");
        for (int i = 0; i < periphs.getLength(); i++) {
            Element p = (Element) periphs.item(i);
            byName.put(text(p, "name"), p);
        }
        Map<Integer, String> irqs = new HashMap<>();
        int labels = 0;
        for (Element p : byName.values()) {
            String name = text(p, "name");
            long base = Long.decode(text(p, "baseAddress"));
            createLabel(addr(base), name, true, SourceType.IMPORTED);
            Element regSource = p.hasAttribute("derivedFrom") ? byName.get(p.getAttribute("derivedFrom")) : p;
            NodeList regs = regSource.getElementsByTagName("register");
            for (int j = 0; j < regs.getLength(); j++) {
                Element r = (Element) regs.item(j);
                long off = Long.decode(text(r, "addressOffset"));
                createLabel(addr(base + off), name + "_" + text(r, "name"), false, SourceType.IMPORTED);
                labels++;
            }
            NodeList ints = p.getElementsByTagName("interrupt");
            for (int j = 0; j < ints.getLength(); j++) {
                Element e = (Element) ints.item(j);
                irqs.put(Integer.parseInt(text(e, "value")), text(e, "name"));
            }
        }
        println("SVD: " + byName.size() + " peripherals, " + labels + " registers, " + irqs.size() + " IRQs");
        return irqs;
    }

    static String text(Element e, String tag) {
        for (Node c = e.getFirstChild(); c != null; c = c.getNextSibling()) {
            if (c instanceof Element && c.getNodeName().equals(tag)) return c.getTextContent().trim();
        }
        return null;
    }

    // Vector table at the image start: entry 0 = initial SP, then core exceptions, then IRQs.
    void createVectors(Map<Integer, String> irqs) throws Exception {
        int maxIrq = irqs.keySet().stream().max(Integer::compare).orElse(0);
        int created = 0;
        for (int i = 0; i < 16 + maxIrq + 1; i++) {
            Address slot = addr(FLASH + 4L * i);
            createData(slot, PointerDataType.dataType);
            if (i == 0) continue;
            String name = i < 16 ? CORE_VECTORS[i] : irqs.get(i - 16) == null ? null : irqs.get(i - 16) + "_IRQHandler";
            long target = getInt(slot) & 0xFFFFFFFFL;
            if (name == null || (target & 1) == 0) continue;
            Address fn = addr(target & ~1L);
            if (getFunctionAt(fn) == null) {
                disassemble(fn);
                createFunction(fn, null);
                created++;
            }
            createLabel(fn, name, false, SourceType.IMPORTED);
            createLabel(slot, "vec_" + name, true, SourceType.IMPORTED);
        }
        println("vectors: " + created + " handler functions created");
    }
}
