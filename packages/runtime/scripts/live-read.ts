/**
 * This script writes the file of the live chances (`live-chances/1`, item M3-risk-now of the prep roadmap) from a copy of
 * the log of one copy of the system. A query of the risk in a window reads the file (`riskNow` of
 * `@mark1russell7/stack-endurance`).
 *
 * - The script replays the copy of the log with the fold of the runtime, and it gives the incidents at `--at`.
 * - The places come from the private configuration with no secret (`configPlaces`).
 * - The chance of each case at each place comes from the certainty of each open incident (`liveChancesFile`).
 *
 * Give a copy of the log (`VACUUM INTO`), not the live file. The file holds the ids of the places, the kind codes and the
 * anchors of the incidents. It holds no area, no key and no text of a report. The script writes it with the mode 0o600.
 *
 * Usage: `node scripts/live-read.ts --log <copy of runtime.sqlite> --out <file> [--days 7] [--at <ISO time>] [--config <config.json>]`
 */

import { readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_LINK_POLICY, incidents, linkRule, liveChancesFile } from "@mark1russell7/alerts";
import { openDatabase } from "@mark1russell7/sqlite";
import { countOf } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { configPath, PARTS_FOLDER, readParts } from "../src/config.ts";
import { FOLD_TYPES, parseEvent, type RuntimeEvent } from "../src/events.ts";
import { INSTANCE_SOURCES } from "../src/instance.ts";
import { configPlaces } from "../src/live-read.ts";
import { rebuild } from "../src/state.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });
const USAGE = "Usage: node scripts/live-read.ts --log <copy of runtime.sqlite> --out <file> [--days 7] [--at <ISO time>] [--config <config.json>]";

const { values } = parseArgs({
  options: { log: { type: "string" }, out: { type: "string" }, days: { type: "string", default: "7" }, at: { type: "string" }, config: { type: "string" } },
});
const { log, out } = values;
const days = Number(values.days);
const at = values.at === undefined ? Date.now() : Date.parse(values.at);
if (log === undefined || out === undefined || !(Number.isFinite(days) && days > 0) || Number.isNaN(at)) {
  print.error(USAGE);
  process.exit(2);
}

const config = values.config ?? configPath(process.env, process.cwd());
const parts = await readParts(join(dirname(config), PARTS_FOLDER));
if ("code" in parts) {
  print.error(`The folder ${PARTS_FOLDER} cannot be read (${parts.code}).`);
  process.exit(2);
}
const texts = parts.files.flatMap(({ name, file }) => ("text" in file ? [{ name, text: file.text }] : []));
if (texts.length < parts.files.length) {
  print.error(`A part of the folder ${PARTS_FOLDER} cannot be read.`);
  process.exit(2);
}
const read = configPlaces(await readFile(config, "utf8"), texts);
if (read.tag === "err") {
  for (const problem of read.error) print.error(problem);
  process.exit(2);
}

function* eventsOf(rows: Iterable<{ readonly body: string }>): Generator<RuntimeEvent> {
  for (const row of rows) yield parseEvent(JSON.parse(row.body));
}
const db = openDatabase(log, { readOnly: true });
let state: ReturnType<typeof rebuild>;
try {
  const rows = db.prepare("SELECT body FROM events WHERE type IN (SELECT value FROM json_each(?)) ORDER BY seq").iterate(JSON.stringify(FOLD_TYPES)) as unknown as Iterable<{ readonly body: string }>;
  state = rebuild(eventsOf(rows), { sources: INSTANCE_SOURCES, link: read.value.link ?? DEFAULT_LINK_POLICY });
} finally {
  db.close();
}

const open = incidents(state.merge, at, { link: linkRule(read.value.link ?? DEFAULT_LINK_POLICY) });
const file = liveChancesFile(open, read.value.places, { at, days });
const temporary = `${out}.tmp`;
await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
await rename(temporary, out);

print.line(`The file ${out} has ${countOf(file.chances.length, "live chance")} and ${countOf(file.unread.length, "incident")} with no read, from ${file.at} for ${String(days)} days.`);
for (const chance of file.chances) print.line(`  ${chance.case}: ${String(chance.low)} to ${String(chance.high)} (${chance.certainty})`);
