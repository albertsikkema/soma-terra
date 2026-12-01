// Apply the curated function table in notes/symbols.md after code discovery.
// Script args: <symbols markdown>
// @category TERRA

import ghidra.app.script.GhidraScript;
import ghidra.program.model.listing.Function;
import ghidra.program.model.symbol.SourceType;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Pattern;

public class ApplySymbols extends GhidraScript {
    private static final String APP_SHA256 =
        "3b63da20243d9796099428ddae3721f76fccdfc5a5df81bfeced38c0b7c702d6";
    private static final Pattern ROW =
        Pattern.compile("^\\| 0x([0-9A-Fa-f]{8}) \\| ([a-z][a-z0-9_]*) \\|");

    @Override
    public void run() throws Exception {
        if (!APP_SHA256.equals(currentProgram.getExecutableSHA256())) {
            throw new IllegalArgumentException("symbol map requires the stock V1.7 application");
        }
        int count = 0;
        boolean inFunctions = false;
        for (String line : Files.readAllLines(Path.of(getScriptArgs()[0]))) {
            if (line.startsWith("## ")) inFunctions = line.equals("## Functions");
            if (!inFunctions) continue;
            var match = ROW.matcher(line);
            if (!match.find()) continue;
            var address = toAddr(Long.parseLong(match.group(1), 16));
            Function function = getFunctionAt(address);
            if (function == null) {
                throw new IllegalStateException("no function at " + address);
            }
            function.setName(match.group(2), SourceType.USER_DEFINED);
            count++;
        }
        if (count == 0) throw new IllegalArgumentException("no function rows in symbol map");
        println("symbols: applied " + count + " function names");
    }
}
