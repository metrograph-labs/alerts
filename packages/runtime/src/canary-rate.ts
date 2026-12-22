/**
 * The rate of the canary failures of a source on recorded ages. The replay gives each age to the same judge as the
 * runtime, with only the ages before it. A gate then holds the count of the failures of each record. Thus a change of a hand limit,
 * of the quantile or of the window that adds failures does not pass.
 *
 * Only the gate and its script import this module. The runtime does not load it.
 */
import { CANARY_AGE_WINDOW, judgeCanary, liveCanaryLimit, type Duration, type Instant } from "@mark1russell7/alerts";
import { z } from "zod";
import { CANARY_AGES_FORMAT } from "./canary-ages.ts";

/** The format of the file of the records. */
export const CANARY_RECORDS_FORMAT = "alerts-canary-records/1";

/** The record of one source. */
export interface CanaryRecord {
  /** The age of the newest item at each fetch, the oldest first. */
  readonly ages: readonly Duration[];
  /** The most failures that the replay of the ages gives. The gate fails above it. */
  readonly most: number;
}

/** The result of the replay of the ages of one source. */
export interface CanaryReplay {
  readonly checks: number;
  /** The count of the failures with the hand limit alone. */
  readonly hand: number;
  /** The count of the failures with the live limit, as in the runtime. */
  readonly live: number;
  /** The most failures in a row with the live limit. A source is silent after two of them. */
  readonly longest: number;
}

/** This function replays the ages of one source against its hand limit, with the judge and the window of the runtime. */
export function replayCanary(ages: readonly Duration[], limit: Duration): CanaryReplay {
  let [hand, live, run, longest] = [0, 0, 0, 0];
  ages.forEach((age, index) => {
    if (age > limit) hand += 1;
    const before = ages.slice(Math.max(0, index - CANARY_AGE_WINDOW), index);
    const { pass } = judgeCanary({ pass: age <= limit, reason: "", age, limit }, liveCanaryLimit(before, limit));
    run = pass ? 0 : run + 1;
    if (!pass) live += 1;
    longest = Math.max(longest, run);
  });
  return { checks: ages.length, hand, live, longest };
}

/** This function gives the ages of the newest item that a fetch each `every` finds, from the publish times of a source. */
export function sampledAges(times: readonly Instant[], every: Duration): Duration[] {
  if (!(every > 0)) throw new RangeError("The time between two fetches must be more than 0.");
  const sorted = [...times].sort((a, b) => a - b);
  const [first, last] = [sorted[0], sorted.at(-1)];
  if (first === undefined || last === undefined) return [];
  const ages: Duration[] = [];
  let newest = 0;
  for (let at = first; at <= last; at += every) {
    while (newest + 1 < sorted.length && sorted[newest + 1]! <= at) newest += 1;
    ages.push(at - sorted[newest]!);
  }
  return ages;
}

const agesFileSchema = z.object({ format: z.literal(CANARY_AGES_FORMAT), ages: z.record(z.string(), z.array(z.number().nonnegative())) });
const recordsSchema = z.strictObject({
  format: z.literal(CANARY_RECORDS_FORMAT),
  records: z.record(z.string(), z.strictObject({ ages: z.array(z.number().nonnegative()).min(1), most: z.int().nonnegative() })),
});

/** This function reads the text of the file of the records. A wrong file throws. */
export function parseCanaryRecords(text: string): Readonly<Record<string, CanaryRecord>> {
  return recordsSchema.parse(JSON.parse(text)).records;
}

/**
 * This function makes the records from the text of the file of the ages of a copy (`canary-ages.json`). The bound of
 * each record is the count of the failures of its replay today. A source with no hand limit in `limits` gives no record.
 */
export function canaryRecords(text: string, limits: Readonly<Record<string, Duration>>): { readonly records: Readonly<Record<string, CanaryRecord>>; readonly unknown: readonly string[] } {
  const { ages } = agesFileSchema.parse(JSON.parse(text));
  const known = Object.entries(ages).filter(([source, list]) => limits[source] !== undefined && list.length > 0);
  return {
    records: Object.fromEntries(known.map(([source, list]) => [source, { ages: list, most: replayCanary(list, limits[source]!).live }])),
    unknown: Object.keys(ages).filter((source) => limits[source] === undefined),
  };
}
