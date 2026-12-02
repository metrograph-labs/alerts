/**
 * This script writes the file of the measured chances (`chances-read/1`, AL-267) from a copy of the log of one copy of the
 * system. The gate of the joined stack reads the file, and it puts each chance into the risk layer of the stack.
 *
 * - The copy (`program-<copy>`) gets the measure of the fetch gaps of its log, one trial for each hour.
 * - Pushover (`provider:pushover`) and Twilio (`provider:twilio`) get the measure of the calls of their channels.
 * - Each source (`source:<id>`) gets one trial for each fetch.
 *
 * The window ends at the last event of the log and starts `--days` days before. It starts at the first event of the log
 * when the log is shorter, because the log has no evidence of the time before its first event. The file holds only the parts of the
 * joined stack. It holds no key, no number, no address and no id of a check. The script writes it with the mode 0o600.
 *
 * Usage: `node scripts/chances-read.ts --log <copy of runtime.sqlite> --copy <copy id> --joined <joined.json> --out <file> [--days 30]`
 */

import { readFile, rename, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { CHANNEL_ID as PUSHOVER } from "@mark1russell7/alerts-channel-pushover";
import { CHANNEL_ID as TWILIO_CALL, TEXT_CHANNEL_ID as TWILIO_TEXT } from "@mark1russell7/alerts-channel-twilio";
import { openDatabase } from "@mark1russell7/sqlite";
import { countOf } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import {
  chancesRead,
  fetchTryOf,
  hourChance,
  joinedParts,
  measuredChance,
  programPart,
  providerPart,
  sourceCounts,
  sourcePart,
  type FetchTry,
  type MeasuredChance,
} from "../src/chances-read.ts";
import { DAY_MS, FETCH_GAP_MS, measureChannel, measureSite, readChannelCalls, readFetchTimes, readLogEnd, readLogStart, type TimeWindow } from "../src/placement-chances.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });

const { values } = parseArgs({
  options: { log: { type: "string" }, copy: { type: "string" }, joined: { type: "string" }, out: { type: "string" }, days: { type: "string", default: "30" } },
});
const { log, copy, joined, out } = values;
const days = Number(values.days);
if (log === undefined || copy === undefined || joined === undefined || out === undefined || !Number.isInteger(days) || days < 2) {
  print.error("Usage: node scripts/chances-read.ts --log <copy of runtime.sqlite> --copy <copy id> --joined <joined.json> --out <file> [--days 30]");
  process.exit(2);
}

const parts = joinedParts(await readFile(joined, "utf8"));
if (parts === undefined) {
  print.error(`The file ${joined} is not a joined stack with a list of parts.`);
  process.exit(2);
}
const end = readLogEnd(log);
if (end === undefined) {
  print.error(`The log ${log} has no event.`);
  process.exit(2);
}
const start = readLogStart(log) ?? end;
const window: TimeWindow = { from: Math.max(end - days * DAY_MS, start), to: end };
const inWindow = (time: number): boolean => time >= window.from && time <= window.to;
const chances: MeasuredChance[] = [];
const skipped: string[] = [];

// The copy: the fetch gaps of its log.
const site = measureSite(copy, readFetchTimes(log), end, FETCH_GAP_MS, window);
if (site.ok) chances.push(hourChance(programPart(copy), "fetch-gaps", site.measure, `the fetch gaps of the log of the copy ${copy}: a gap of more than 5 minutes is down time`));
else skipped.push(`${programPart(copy)}: ${site.reason}`);

// The providers: the calls of their channels.
const PROVIDERS: readonly { readonly provider: string; readonly channels: readonly string[] }[] = [
  { provider: "pushover", channels: [PUSHOVER] },
  { provider: "twilio", channels: [TWILIO_CALL, TWILIO_TEXT] },
];
for (const { provider, channels } of PROVIDERS) {
  const part = providerPart(provider);
  const calls = channels.flatMap((channel) => readChannelCalls(log, channel)).filter((call) => inWindow(call.time));
  const measured = measureChannel({ part, channel: channels.join("+"), works: 0, kind: "assumed", source: "" }, calls, end);
  if (measured.ok) chances.push(hourChance(part, "channel-calls", measured.measure, `the calls of the channels ${channels.join(" and ")} in the log of the copy ${copy}: an hour is down when a call failed by network, time-out or server error and no call had an answer`));
  else skipped.push(`${part}: ${measured.reason}`);
}

// The sources: one trial for each fetch.
const db = openDatabase(log, { readOnly: true });
let fetches: readonly FetchTry[];
try {
  fetches = db
    .prepare("SELECT body FROM events WHERE type = 'fetch' ORDER BY seq")
    .all()
    .flatMap((row) => {
      const fetch = fetchTryOf(String(row["body"]));
      return fetch === undefined ? [] : [fetch];
    });
} finally {
  db.close();
}
for (const count of sourceCounts(fetches, window)) {
  chances.push(
    measuredChance({ part: sourcePart(count.source), successes: count.successes, trials: count.trials, unit: "fetch", window, method: "fetch-gaps", source: `the fetches of the source ${count.source} in the log of the copy ${copy}: a fetch with no failure is a success` }),
  );
}

const date = new Date(end);
const local = `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const { read, unknown } = chancesRead({ date: local, reader: "alerts-runtime", chances, parts });
const temporary = `${out}.tmp`;
await writeFile(temporary, `${JSON.stringify(read, null, 2)}\n`, { mode: 0o600 });
await rename(temporary, out);

print.line(`The file ${out} has ${countOf(read.chances.length, "measured chance")} from ${new Date(window.from).toISOString()} to ${new Date(window.to).toISOString()}.`);
for (const chance of read.chances) print.line(`  ${chance.part}: ${String(chance.successes)} of ${String(chance.trials)} ${chance.unit}s, works ${chance.works.toFixed(6)}`);
if (unknown.length > 0) print.line(`The joined stack has no part for ${countOf(unknown.length, "record")}: ${unknown.join(", ")}.`);
for (const line of skipped) print.line(`No record: ${line}`);
