/**
 * This script writes the file of the measured chances (`chances-read/1`, AL-267) from the log of one copy of the system.
 * The gate of the joined stack reads the file, and it puts each chance into the risk layer of the stack. The script and the
 * weekly read of the runtime (`chances-job.ts`) use the same function, `chancesFromLog`.
 *
 * - With `--log`, the script reads a copy of the log that you made, and it writes the file `--out`.
 * - With `--live`, the script makes a copy of the live log in the private folder `--home` (`VACUUM INTO`). It reads the copy,
 *   writes `<home>/chances-read.json` and deletes the copy. The weekly read of the runtime starts this mode in a child process.
 *
 * With `--joined`, the file holds only the parts of the joined stack. With no `--joined`, the file holds each measured
 * part, and the gate of the joined stack ignores the parts that it does not have. The file holds no key, no number, no
 * address and no id of a check. The script writes it with the mode 0o600.
 *
 * Usage: `node scripts/chances-read.ts --log <copy of runtime.sqlite> --copy <copy id> --out <file> [--joined <joined.json>] [--days 30]`
 * Usage: `node scripts/chances-read.ts --live <runtime.sqlite> --home <private folder> --copy <copy id> [--joined <joined.json>] [--days 30]`
 */

import { readFile } from "node:fs/promises";
import { constants, setPriority } from "node:os";
import { parseArgs } from "node:util";
import { writeFileAtomic } from "@procedures/fs/files";
import { countOf, errorMessage } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { chancesFromLog, chancesReadText, joinedParts, type LogChances } from "../src/chances-read.ts";
import { writeLiveChancesRead } from "../src/chances-job.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });
const USAGE = [
  "Usage: node scripts/chances-read.ts --log <copy of runtime.sqlite> --copy <copy id> --out <file> [--joined <joined.json>] [--days 30]",
  "Usage: node scripts/chances-read.ts --live <runtime.sqlite> --home <private folder> --copy <copy id> [--joined <joined.json>] [--days 30]",
];

const { values } = parseArgs({
  options: {
    log: { type: "string" },
    live: { type: "string" },
    home: { type: "string" },
    copy: { type: "string" },
    joined: { type: "string" },
    out: { type: "string" },
    days: { type: "string", default: "30" },
  },
});
const { log, live, home, copy, joined, out } = values;
const days = Number(values.days);
const logMode = log !== undefined && out !== undefined && live === undefined && home === undefined;
const liveMode = live !== undefined && home !== undefined && log === undefined && out === undefined;
if (copy === undefined || !(logMode || liveMode) || !Number.isInteger(days) || days < 2) {
  for (const line of USAGE) print.error(line);
  process.exit(2);
}

/** This function prints the summary of a read. */
function report(path: string, result: LogChances): void {
  const { read, unknown, skipped, window } = result;
  print.line(`The file ${path} has ${countOf(read.chances.length, "measured chance")} from ${new Date(window.from).toISOString()} to ${new Date(window.to).toISOString()}.`);
  for (const chance of read.chances) print.line(`  ${chance.part}: ${String(chance.successes)} of ${String(chance.trials)} ${chance.unit}s, works ${chance.works.toFixed(6)}`);
  if (unknown.length > 0) print.line(`The joined stack has no part for ${countOf(unknown.length, "record")}: ${unknown.join(", ")}.`);
  for (const line of skipped) print.line(`No record: ${line}`);
}

try {
  if (liveMode) {
    // The read is a background job of the runtime. The lowest priority keeps the processors free for the runtime.
    try {
      setPriority(constants.priority.PRIORITY_LOW);
    } catch {
      // A host that refuses the change keeps the normal priority.
    }
    const written = await writeLiveChancesRead({ live, home, copy, days, ...(joined === undefined ? {} : { joined }) });
    report(written.path, written.result);
  } else if (logMode) {
    const parts = joined === undefined ? undefined : joinedParts(await readFile(joined, "utf8"));
    if (joined !== undefined && parts === undefined) {
      print.error(`The file ${joined} is not a joined stack with a list of parts.`);
      process.exit(2);
    }
    const result = chancesFromLog({ log, copy, days, parts });
    if (result === undefined) {
      print.error(`The log ${log} has no event.`);
      process.exit(2);
    }
    await writeFileAtomic(out, chancesReadText(result.read), { mode: 0o600 });
    report(out, result);
  }
} catch (error) {
  print.error(errorMessage(error));
  process.exit(1);
}
