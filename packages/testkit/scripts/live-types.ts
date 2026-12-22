/**
 * This script reads the live mix of the event types from a copy of the log of one copy of the system. It prints the values
 * for `LIVE_TYPES` of `src/seed-store.ts`, and the ratio of each count to the value that `LIVE_TYPES` has now.
 *
 * Give a copy of the log (`VACUUM INTO`), not the live file. The output has counts and byte sizes only.
 *
 * Usage: `node scripts/live-types.ts --log <copy of runtime.sqlite> [--days <days>]`. The default is the days of `LIVE_MIX`.
 */
import { parseArgs } from "node:util";
import { readLiveTypes, typeRatios } from "../src/live-types.ts";
import { LIVE_MIX, LIVE_TYPES } from "../src/seed-store.ts";

const line = (text: string): void => void process.stdout.write(`${text}\n`);
const { values } = parseArgs({ options: { log: { type: "string" }, days: { type: "string", default: String(LIVE_MIX.days) } } });
const days = Number(values.days);
if (values.log === undefined) throw new Error("Give the copy of the log: --log <copy of runtime.sqlite>.");

const read = readLiveTypes(values.log, days);
const ratios = typeRatios(read.types, LIVE_TYPES);
line(`The window is ${String(days)} days, from ${new Date(read.start).toISOString()} to ${new Date(read.end).toISOString()}.`);
if (read.short) line("The log starts after the start of the window, thus the counts are for less time. Give fewer days.");
for (const [type, { count, bytes }] of Object.entries(read.types)) {
  const ratio = ratios[type];
  line(`  ${JSON.stringify(type)}: { count: ${String(count)}, bytes: ${String(bytes)} }, // ${ratio === undefined ? "not in LIVE_TYPES" : `${ratio.toFixed(2)} of LIVE_TYPES`}`);
}
for (const [type, ratio] of Object.entries(ratios)) if (ratio === 0) line(`  The log has no event of the type ${type}.`);
