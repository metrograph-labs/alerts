/**
 * The read of the measured chances of the parts of a joined stack (AL-267). The gate of the joined stack reads the file
 * `chances-read/1`, and it puts each measured chance into the risk layer of the stack. This module makes that file from
 * the measures that the runtime has (`placement-chances.ts`) and from the fetch records of its log.
 *
 * - A copy of the system (`program-<copy>`) gets the measure of the fetch gaps of its log (`measureSite`), one trial for
 *   each hour.
 * - A provider of a channel (`provider:<provider>`) gets the measure of the calls of its channels (`measureChannel`), one
 *   trial for each hour with a call.
 * - A source (`source:<source>`) gets one trial for each fetch in the window. A fetch with no failure is a success.
 * - With the parts of a joined stack, a person gets the parts `phone:<person>` and `person:<person>` from the
 *   acknowledgments (`chances-reach.ts`), one trial for each episode.
 * - The weather radio (`source:nwr`) gets one trial for each daily read of its outage list (`nwr-outages.ts`).
 *
 * The value `works` of each record is the low end of the 95% Wilson interval of the successes in the trials. The gate
 * calculates it again with the same function, thus the record and the gate agree. A record holds no private value.
 */

import { CHANNEL_ID as PUSHOVER } from "@mark1russell7/alerts-channel-pushover";
import { CHANNEL_ID as TWILIO_CALL, TEXT_CHANNEL_ID as TWILIO_TEXT } from "@mark1russell7/alerts-channel-twilio";
import { wilson, Z95 } from "@mark1russell7/rigor-statistics";
import { openDatabase } from "@mark1russell7/sqlite";
import { MIN_REACH_TRIALS, reachCounts, readReachFacts, REACH_LIMIT } from "./chances-reach.ts";
import { MIN_NWR_READS, nwrCount, type NwrReads } from "./nwr-outages.ts";
import { DAY_MS, FETCH_GAP_MS, measureChannel, measureSite, readChannelCalls, readFetchTimes, readLogEnd, readLogStart, type ChanceMeasure, type TimeWindow } from "./placement-chances.ts";

/** The schema of the file of the measured chances. */
export const CHANCES_READ_SCHEMA = "chances-read/1";

/** The unit of one trial: one hour of a copy or of a channel, one call (one episode of a person), or one fetch of a source. */
export type ChanceUnit = "hour" | "call" | "fetch";

/** The method of a measure. */
export type ChanceMethod = "status-page" | "fetch-gaps" | "channel-calls" | "check-flips" | "outage-list";

/** The measured chance of one part of the joined stack. */
export interface MeasuredChance {
  /** The id of the part in the joined stack. */
  readonly part: string;
  /** The low end of the 95% Wilson interval of `successes` in `trials`. */
  readonly works: number;
  /** The point value: `successes / trials`. */
  readonly mean: number;
  readonly successes: number;
  readonly trials: number;
  readonly unit: ChanceUnit;
  /** The start of the window, as an ISO time. */
  readonly from: string;
  /** The end of the window, as an ISO time. */
  readonly to: string;
  readonly method: ChanceMethod;
  /** The source in plain words. It holds no private value. */
  readonly source: string;
}

/** The file of the measured chances. */
export interface ChancesRead {
  readonly schema: typeof CHANCES_READ_SCHEMA;
  /** The local date of the read, as `YYYY-MM-DD`. */
  readonly date: string;
  /** The program that made the read. */
  readonly reader: string;
  readonly chances: readonly MeasuredChance[];
}

/** The input of `measuredChance`. */
export interface ChanceCount {
  readonly part: string;
  readonly successes: number;
  readonly trials: number;
  readonly unit: ChanceUnit;
  readonly window: TimeWindow;
  readonly method: ChanceMethod;
  readonly source: string;
}

/**
 * This function gives the record of one part from its counts.
 *
 * @throws RangeError when the trials are not a whole count of 1 or more. It also throws when the successes are not a whole
 * count from 0 to the trials.
 */
export function measuredChance(count: ChanceCount): MeasuredChance {
  const { successes, trials } = count;
  if (!Number.isInteger(trials) || trials < 1) throw new RangeError(`The part ${count.part} needs 1 or more whole trials.`);
  if (!Number.isInteger(successes) || successes < 0 || successes > trials) throw new RangeError(`The part ${count.part} needs whole successes of 0 to ${String(trials)}.`);
  return {
    part: count.part,
    works: wilson(successes, trials, Z95).low,
    mean: successes / trials,
    successes,
    trials,
    unit: count.unit,
    from: new Date(count.window.from).toISOString(),
    to: new Date(count.window.to).toISOString(),
    method: count.method,
    source: count.source,
  };
}

/**
 * This function gives the record of one part from a measure of hours (`measureSite` or `measureChannel`). Each hour of the
 * measure is one trial, and each hour that was not down is a success.
 */
export function hourChance(part: string, method: ChanceMethod, measure: ChanceMeasure, source: string): MeasuredChance {
  const { hours, downHours } = measure.down;
  return measuredChance({ part, successes: hours - downHours, trials: hours, unit: "hour", window: measure.window, method, source });
}

/** One fetch of a source in the log: its source, its start and its result. */
export interface FetchTry {
  readonly source: string;
  readonly at: number;
  /** True when the fetch has a failure. */
  readonly failed: boolean;
}

/**
 * This function gives the fetch try of the body of one `fetch` event of the log. A body that does not parse, or that has
 * no source or no valid time, gives `undefined`.
 */
export function fetchTryOf(body: string): FetchTry | undefined {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  const record = typeof value === "object" && value !== null ? (value as { readonly record?: unknown }).record : undefined;
  if (typeof record !== "object" || record === null) return undefined;
  const { source, at, failure } = record as { readonly source?: unknown; readonly at?: unknown; readonly failure?: unknown };
  const time = typeof at === "string" ? Date.parse(at) : typeof at === "number" ? at : Number.NaN;
  if (typeof source !== "string" || source === "" || !Number.isFinite(time)) return undefined;
  return { source, at: time, failed: failure !== undefined && failure !== null };
}

/** The fewest fetches of a source that give a record. A source with fewer fetches in the window gives no record. */
export const MIN_SOURCE_FETCHES = 24;

/**
 * This function gives the count of the fetches of each source in a window, in the order of the source ids. Only a fetch in
 * the window counts. A source with fewer than `MIN_SOURCE_FETCHES` fetches gives no count.
 */
export function sourceCounts(fetches: readonly FetchTry[], window: TimeWindow): readonly { readonly source: string; readonly successes: number; readonly trials: number }[] {
  const counts = new Map<string, { successes: number; trials: number }>();
  for (const fetch of fetches) {
    if (fetch.at < window.from || fetch.at > window.to) continue;
    const count = counts.get(fetch.source) ?? { successes: 0, trials: 0 };
    count.trials += 1;
    if (!fetch.failed) count.successes += 1;
    counts.set(fetch.source, count);
  }
  return [...counts.entries()]
    .filter(([, count]) => count.trials >= MIN_SOURCE_FETCHES)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([source, count]) => ({ source, ...count }));
}

/** The part id of a source in the joined stack. */
export const sourcePart = (source: string): string => `source:${source}`;

/** The part id of a copy of the system in the joined stack. */
export const programPart = (copy: string): string => `program-${copy}`;

/** The part id of a provider in the joined stack. */
export const providerPart = (provider: string): string => `provider:${provider}`;

/** The part id of the phone of a person in the joined stack. */
export const phonePart = (person: string): string => `phone:${person}`;

/** The part id of a person in the joined stack. */
export const personPart = (person: string): string => `person:${person}`;

/** The source id of the weather radio in the joined stack. The runtime has no source with this id. */
export const NWR_SOURCE = "nwr";

/** The order of the kinds of parts in the file: the copies, the providers, the sources, the regions, the phones, the persons, then the rest. */
const PART_ORDER: readonly string[] = ["program-", "provider:", "source:", "region:", "phone:", "person:"];

const rankOf = (part: string): number => {
  const index = PART_ORDER.findIndex((prefix) => part.startsWith(prefix));
  return index === -1 ? PART_ORDER.length : index;
};

/** The result of `chancesRead`. */
export interface ChancesReadResult {
  readonly read: ChancesRead;
  /** The parts of the records that the joined stack does not have. The file does not hold them. */
  readonly unknown: readonly string[];
}

/**
 * This function gives the file of the measured chances, with one record for each part: the first record of a part wins.
 * The records are in the order of `PART_ORDER`, then of the part ids.
 *
 * - With `parts`, the file keeps only the records of the parts of the joined stack.
 * - With no `parts`, the file keeps each record. Then the gate of the joined stack ignores the parts that it does not have.
 *
 * @param parts - The ids of the parts of the joined stack, or `undefined` to keep each record.
 */
export function chancesRead(input: { readonly date: string; readonly reader: string; readonly chances: readonly MeasuredChance[]; readonly parts?: ReadonlySet<string> | undefined }): ChancesReadResult {
  const kept = new Map<string, MeasuredChance>();
  const unknown: string[] = [];
  for (const chance of input.chances) {
    if (input.parts !== undefined && !input.parts.has(chance.part)) unknown.push(chance.part);
    else if (!kept.has(chance.part)) kept.set(chance.part, chance);
  }
  const chances = [...kept.values()].sort((a, b) => rankOf(a.part) - rankOf(b.part) || (a.part < b.part ? -1 : a.part > b.part ? 1 : 0));
  return { read: { schema: CHANCES_READ_SCHEMA, date: input.date, reader: input.reader, chances }, unknown };
}

/** This function gives the ids of the parts of a joined stack (`stack/1`). A text that is not a stack gives `undefined`. */
export function joinedParts(text: string): ReadonlySet<string> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || !Array.isArray((value as { readonly parts?: unknown }).parts)) return undefined;
  const ids = ((value as { readonly parts: readonly unknown[] }).parts).flatMap((part) =>
    typeof part === "object" && part !== null && typeof (part as { readonly id?: unknown }).id === "string" ? [(part as { readonly id: string }).id] : [],
  );
  return new Set(ids);
}

/** This function gives the local date of a time, as `YYYY-MM-DD`. The time zone is the time zone of the process. */
export function localDate(time: number): string {
  const date = new Date(time);
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** The fewest days of the window of a read. */
export const MIN_CHANCE_DAYS = 2;

/** The days of the window of a read when the input gives no days. */
export const DEFAULT_CHANCE_DAYS = 30;

/** The program name in the field `reader` of the file. */
export const CHANCES_READER = "alerts-runtime";

/** The providers of the channels, and the channels of each provider. */
const PROVIDERS: readonly { readonly provider: string; readonly channels: readonly string[] }[] = [
  { provider: "pushover", channels: [PUSHOVER] },
  { provider: "twilio", channels: [TWILIO_CALL, TWILIO_TEXT] },
];

/** The input of `chancesFromLog`. */
export interface LogChancesInput {
  /** The path of a copy of the log (`runtime.sqlite`). The function opens it to read only. Do not give the live file. */
  readonly log: string;
  /** The id of the copy of the system that wrote the log. */
  readonly copy: string;
  /** The days of the window, `MIN_CHANCE_DAYS` or more. */
  readonly days: number;
  /** The ids of the parts of the joined stack. With no parts, the file keeps each record. */
  readonly parts?: ReadonlySet<string> | undefined;
  /** The daily reads of the outage list of the weather radio. With no reads, the file has no record of it. */
  readonly nwr?: NwrReads | undefined;
}

/** The result of `chancesFromLog`. */
export interface LogChances extends ChancesReadResult {
  readonly window: TimeWindow;
  /** The parts with no record, each with its reason. */
  readonly skipped: readonly string[];
}

/**
 * This function gives the file of the measured chances from a copy of the log of one copy of the system. The script
 * `chances-read.ts` and the weekly read of the runtime use it.
 *
 * - The copy (`program-<copy>`) gets the measure of the fetch gaps of its log, one trial for each hour.
 * - Pushover and Twilio get the measure of the calls of their channels.
 * - Each source gets one trial for each fetch.
 * - Each person of the joined stack gets one trial for each episode. With no joined stack, the file has no person,
 *   because the id of a person is private.
 * - The weather radio gets one trial for each daily read of its outage list.
 *
 * The window ends at the last event of the log and starts `days` days before. It starts at the first event of the log
 * when the log is shorter. The date of the file is the local date of the end of the window.
 *
 * @returns The file and its window, or `undefined` for a log with no event.
 * @throws RangeError when `days` is not a whole count of `MIN_CHANCE_DAYS` or more.
 */
export function chancesFromLog(input: LogChancesInput): LogChances | undefined {
  const { log, copy, days } = input;
  if (!Number.isInteger(days) || days < MIN_CHANCE_DAYS) throw new RangeError(`The window needs ${String(MIN_CHANCE_DAYS)} or more whole days.`);
  const end = readLogEnd(log);
  if (end === undefined) return undefined;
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

  // The persons and their phones: one trial for each episode. Only the parts of the joined stack get a record.
  const wanted = [...(input.parts ?? [])].flatMap((part) => (part.startsWith("phone:") || part.startsWith("person:") ? [part] : []));
  if (wanted.length === 0) skipped.push("phone and person: no joined stack names a person");
  else {
    const minutes = String(REACH_LIMIT / 60_000);
    const counts = new Map(
      reachCounts(readReachFacts(log), window).flatMap((count) => [
        [phonePart(count.person), { ...count.phone, source: `the life-safety messages in the log of the copy ${copy}: a message is good when the person acknowledged it through the message in one day` }],
        [personPart(count.person), { ...count.answer, source: `the acknowledged life-safety messages in the log of the copy ${copy}: an answer is good when it came in ${minutes} minutes` }],
      ]),
    );
    for (const part of wanted) {
      const count = counts.get(part);
      if (count === undefined || count.trials < MIN_REACH_TRIALS) skipped.push(`${part}: ${String(count?.trials ?? 0)} trials, fewer than ${String(MIN_REACH_TRIALS)}`);
      else chances.push(measuredChance({ part, successes: count.successes, trials: count.trials, unit: "call", window, method: "channel-calls", source: count.source }));
    }
  }

  // The weather radio: one trial for each daily read of its outage list.
  if (input.nwr !== undefined) {
    const part = sourcePart(NWR_SOURCE);
    const count = nwrCount(input.nwr, window);
    if (count === undefined) skipped.push(`${part}: fewer than ${String(MIN_NWR_READS)} reads of the outage list`);
    else chances.push(measuredChance({ part, ...count, unit: "fetch", window, method: "outage-list", source: "the daily reads of the NWR outage list: a read that does not list the transmitter as out of service is a success" }));
  }

  return { ...chancesRead({ date: localDate(end), reader: CHANCES_READER, chances, parts: input.parts }), window, skipped };
}

/** This function gives the text of the file of the measured chances: JSON with an indent of 2 and a last new line. */
export function chancesReadText(read: ChancesRead): string {
  return `${JSON.stringify(read, null, 2)}\n`;
}
