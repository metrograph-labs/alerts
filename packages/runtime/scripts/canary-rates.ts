/**
 * This script gives the rate of the canary failures of each source from the measured ages of a copy. The file of the ages is
 * `canary-ages.json` in the private folder of the copy. The ages are of public sources. They hold no person and no place.
 *
 * With `--out`, the script also writes the records of the gate `src/canary-rate.test.ts`. The bound of each record is its
 * count of failures today.
 *
 * Usage: `node scripts/canary-rates.ts --ages <copy of canary-ages.json> [--out data/canary-records.json]`
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { countOf } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { writeFileAtomicSync } from "@procedures/fs/files";
import { CANARY_HAND_LIMITS } from "../src/canary-hand-limits.ts";
import { CANARY_RECORDS_FORMAT, canaryRecords, replayCanary } from "../src/canary-rate.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });
const { values } = parseArgs({ options: { ages: { type: "string" }, out: { type: "string" } } });
if (values.ages === undefined) {
  print.error("Usage: node scripts/canary-rates.ts --ages <copy of canary-ages.json> [--out data/canary-records.json]");
  process.exit(2);
}
const { records, unknown } = canaryRecords(readFileSync(values.ages, "utf8"), CANARY_HAND_LIMITS);
for (const [source, record] of Object.entries(records)) {
  const { checks, hand, live, longest } = replayCanary(record.ages, CANARY_HAND_LIMITS[source]!);
  print.line(`${source}: ${countOf(live, "failure")} of ${countOf(checks, "check")} (${((100 * live) / checks).toFixed(2)} percent), ${String(longest)} in a row, ${String(hand)} with the hand limit alone.`);
}
if (unknown.length > 0) print.line(`No hand limit in the table, thus no record: ${unknown.join(", ")}.`);
if (values.out !== undefined) {
  writeFileAtomicSync(values.out, `${JSON.stringify({ format: CANARY_RECORDS_FORMAT, records })}\n`);
  print.line(`The file ${values.out} has ${countOf(Object.keys(records).length, "record")}.`);
}
