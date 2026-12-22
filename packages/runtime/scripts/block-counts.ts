/**
 * This script gives the count of the long blocks of each phase since the good start of the runtime, and a verdict for the
 * steps before the view. It reads the memory status file one time and starts nothing. Thus it is safe on a small host.
 *
 * With no path, the script reads the file in the home folder that `ALERTS_HOME` names.
 *
 * Usage: `node scripts/block-counts.ts [<runtime-memory.json>]`
 *
 * The exit code is 0 for no block before the view, 1 for a block there, 2 for a wrong command and 3 for no verdict.
 * A file that is absent or bad gives no verdict.
 */
import { readFileSync } from "node:fs";
import { errorMessage } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { blockCountsLines, readBlockCounts } from "../src/block-counts.ts";
import { alertsHome } from "../src/config.ts";
import { memoryStatusPath } from "../src/memory-status.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });
const [path = memoryStatusPath(alertsHome(process.env, process.cwd())), ...rest] = process.argv.slice(2);
if (rest.length > 0 || path.startsWith("-")) {
  print.error("Usage: node scripts/block-counts.ts [<runtime-memory.json>]");
  process.exitCode = 2;
} else {
  try {
    const counts = readBlockCounts(readFileSync(path, "utf8"));
    if (counts.tag === "err") throw new Error(counts.error);
    for (const line of blockCountsLines(counts.value)) print.line(line);
    process.exitCode = { clear: 0, blocks: 1, short: 3, hidden: 3 }[counts.value.verdict];
  } catch (error) {
    print.error(errorMessage(error));
    process.exitCode = 3;
  }
}
