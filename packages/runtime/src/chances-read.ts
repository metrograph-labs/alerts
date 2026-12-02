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
 *
 * The value `works` of each record is the low end of the 95% Wilson interval of the successes in the trials. The gate
 * calculates it again with the same function, thus the record and the gate agree. A record holds no private value.
 */

import { wilson, Z95 } from "@mark1russell7/rigor-statistics";
import type { ChanceMeasure, TimeWindow } from "./placement-chances.ts";

/** The schema of the file of the measured chances. */
export const CHANCES_READ_SCHEMA = "chances-read/1";

/** The unit of one trial: one hour of a copy or of a channel, one call, or one fetch of a source. */
export type ChanceUnit = "hour" | "call" | "fetch";

/** The method of a measure. */
export type ChanceMethod = "status-page" | "fetch-gaps" | "channel-calls" | "check-flips";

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

/** The order of the kinds of parts in the file: the copies, the providers, the sources, the regions, then the rest. */
const PART_ORDER: readonly string[] = ["program-", "provider:", "source:", "region:"];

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
 * This function gives the file of the measured chances. It keeps only the records of the parts of the joined stack, one
 * record for each part: the first record of a part wins. The records are in the order of `PART_ORDER`, then of the part ids.
 *
 * @param parts - The ids of the parts of the joined stack.
 */
export function chancesRead(input: { readonly date: string; readonly reader: string; readonly chances: readonly MeasuredChance[]; readonly parts: ReadonlySet<string> }): ChancesReadResult {
  const kept = new Map<string, MeasuredChance>();
  const unknown: string[] = [];
  for (const chance of input.chances) {
    if (!input.parts.has(chance.part)) unknown.push(chance.part);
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
