/**
 * The age limit of a canary from the measured publish times of a source (AL-207). A canary fails when the newest item
 * of a fetch is older than its limit. The largest normal age of the newest item is the largest normal gap between two
 * publications. So the limit is the upper bound of a high quantile of the measured gaps, plus a margin.
 *
 * The functions are pure. They read no clock. The same record gives the same limit, so a test can pin each limit.
 */
import { quantileSamples } from "@mark1russell7/rigor-statistics";
import type { CanaryResult, Duration, Instant } from "./contracts.ts";
import { delayLimit, type DelayLimitOptions } from "./lateness.ts";
import { durationText } from "./observe.ts";

/**
 * The default quantile and level of a canary limit: the upper bound of the 99th percentile of the gaps, at the level
 * 0.95. The runtime uses the same values for the limits of the lateness. The bound needs a record of 368 gaps or more.
 */
export const CANARY_LIMITS: DelayLimitOptions = { quantile: 0.99, level: 0.95 };

/** The options of `canaryLimit`. */
export interface CanaryLimitOptions {
  /**
   * The time that the limit adds to the bound of the gaps. It holds the delay from the time of an item to its
   * publication, and the resolution of the times of the record. A record of dates has a resolution of one day.
   */
  readonly margin: Duration;
  /** The quantile of the gaps. The default is the quantile of `CANARY_LIMITS`. */
  readonly quantile?: number;
  /** The level of confidence of the upper bound. The default is the level of `CANARY_LIMITS`. */
  readonly level?: number;
}

/**
 * This function gives the gaps between the publications of a record, in the order of the times. Each time counts one
 * time, because one publication can hold many items. A time that is not a finite number is not in the record.
 */
export function publishGaps(times: readonly Instant[]): Duration[] {
  const sorted = [...new Set(times.filter((time) => Number.isFinite(time)))].sort((a, b) => a - b);
  const gaps: Duration[] = [];
  for (let index = 1; index < sorted.length; index += 1) gaps.push(sorted[index]! - sorted[index - 1]!);
  return gaps;
}

/**
 * This function gives the age limit of a canary from the publish times of a source. The limit is the upper bound of
 * the quantile of the gaps (`publishGaps`), plus the margin. The bound comes from `quantileInterval` of rigor-statistics, through
 * `delayLimit`. A record with too few gaps for an upper bound gives `undefined`: no limit.
 */
export function canaryLimit(times: readonly Instant[], options: CanaryLimitOptions): Duration | undefined {
  const bound = delayLimit(publishGaps(times), { quantile: options.quantile ?? CANARY_LIMITS.quantile, level: options.level ?? CANARY_LIMITS.level });
  return bound === undefined ? undefined : bound + options.margin;
}

/**
 * The most ages of the newest item that the runtime keeps for the live limit of one source. This count is four times the
 * count that an upper bound needs. With more ages than the bound needs, the rank of the bound is below the largest age. Thus one outage in
 * the ages does not set the limit.
 */
export const CANARY_AGE_WINDOW: number = 4 * quantileSamples(CANARY_LIMITS.quantile, CANARY_LIMITS.level);

/** The largest live limit as a multiple of the hand limit of the check. Thus a series of outages cannot hide the next outage. */
export const CANARY_LIMIT_CEILING = 2;

/**
 * This function gives the step of the measured ages: the upper bound of the quantile of the growth of the age between two
 * fetches (AL-250). A fetch samples the age, thus the true largest age of a gap can be one step above each sampled age.
 * A record with too few steps for an upper bound gives `undefined`.
 */
function ageStep(ages: readonly Duration[], options: DelayLimitOptions): Duration | undefined {
  const steps: Duration[] = [];
  for (let index = 1; index < ages.length; index += 1) {
    const step = ages[index]! - ages[index - 1]!;
    if (step > 0) steps.push(step);
  }
  return delayLimit(steps, options);
}

/**
 * This function gives the live age limit of a canary from the measured ages of the newest item at each fetch (AL-207). The
 * limit is the upper bound of the quantile of the ages, plus the step of the ages (AL-250). The hand limit of the check
 * is the floor, and `CANARY_LIMIT_CEILING` times the hand limit is the ceiling. With too few ages for an upper bound, the
 * limit is the hand limit. The floor makes sure that a live limit does not add a failure at any time.
 *
 * On 2026-11-29 the bound of a keepalive canary was 20 minutes, the age of a missed keepalive at the sampled fetch.
 * A fetch later in the same gap saw an age above 20 minutes, and the check failed four times with no fault. The step
 * holds the part of the gap after the last sample.
 */
export function liveCanaryLimit(ages: readonly Duration[], hand: Duration, options: DelayLimitOptions = CANARY_LIMITS): Duration {
  const kept = ages.filter((age) => Number.isFinite(age) && age >= 0);
  const bound = delayLimit(kept, options);
  if (bound === undefined) return hand;
  return Math.min(Math.max(bound + (ageStep(kept, options) ?? 0), hand), CANARY_LIMIT_CEILING * hand);
}

/**
 * The share of its limit that a canary lets the time of an item be after the fetch. The time of an item comes from the
 * clock of the provider. A clock error hides a silent source for its length. Thus the error that a check lets go adds a
 * tenth of the limit to that time at most.
 */
export const CANARY_CLOCK_SHARE = 0.1;

/**
 * This function gives the newest record of a fetch for `ageCanary`: the last one at or before the fetch. Each record has
 * the date of its author, and one wrong date is no fault of the source. Thus a record after the fetch counts only when no
 * other record has a time. Then the function gives the first of them. A time that is not a finite number does not count.
 */
export function newestAt<T>(records: readonly T[], fetched: Instant, timeOf: (record: T) => Instant): T | undefined {
  let before: { readonly record: T; readonly time: Instant } | undefined;
  let after: { readonly record: T; readonly time: Instant } | undefined;
  for (const record of records) {
    const time = timeOf(record);
    if (!Number.isFinite(time)) continue;
    if (time > fetched) {
      if (after === undefined || time < after.time) after = { record, time };
    } else if (before === undefined || time > before.time) before = { record, time };
  }
  return (before ?? after)?.record;
}

/**
 * This function gives the time of the newest item in the observations of a fetch, with the time of its fetch. The function
 * `timeOf` gives the time of an observation, or `undefined` for an observation with no time. The choice is that of
 * `newestAt`: an item after its own fetch counts only when no other item has a time.
 */
export function newestObserved<T extends { readonly fetched: Instant }>(observations: readonly T[], timeOf: (observation: T) => Instant | undefined): { readonly time: Instant; readonly fetched: Instant } | undefined {
  const timed = observations.flatMap((observation) => {
    const time = timeOf(observation);
    return time === undefined ? [] : [{ time, fetched: observation.fetched }];
  });
  return newestAt(timed, 0, ({ time, fetched }) => time - fetched);
}

/** The newest item of a fetch, for `ageCanary`. */
export interface CanaryAge {
  /** The item and its time in words, as the start of the reason: "the newest file is of 2026-11-25T13:32:43.000Z". */
  readonly item: string;
  /** The time of the item. */
  readonly newest: Instant;
  /** The time of the fetch that gave the item. */
  readonly fetched: Instant;
  /** The largest age of the item that passes. */
  readonly limit: Duration;
}

/** The units of the ages in a reason, the longest first. A limit above one unit has its texts in that unit. */
const AGE_UNITS = [
  { name: "days", length: 86_400_000 },
  { name: "hours", length: 3_600_000 },
] as const;
const AGE_MINUTES = { name: "minutes", length: 60_000 } as const;

/**
 * This function is the age rule of each canary: a source with no new item for longer than its limit has a fault.
 *
 * - An age of at most the limit passes.
 * - An older item fails, and the result has `late`. Thus the source is silent.
 * - An item more than `CANARY_CLOCK_SHARE` of the limit after the fetch fails: a clock is wrong, and the age tells nothing.
 * - A time that is not a finite number fails.
 *
 * The last two results have no age. Thus `judgeCanary` does not pass them, and they do not go into the measured ages. A
 * time after the fetch in the share of the clock has the age 0.
 */
export function ageCanary({ item, newest, fetched, limit }: CanaryAge): CanaryResult {
  const age = fetched - newest;
  if (!Number.isFinite(age)) return { pass: false, reason: `${item}: its age is not a number` };
  const unit = AGE_UNITS.find(({ length }) => limit > length) ?? AGE_MINUTES;
  const length = `${(Math.abs(age) / unit.length).toFixed(1)} ${unit.name}`;
  if (age < -CANARY_CLOCK_SHARE * limit) return { pass: false, reason: `${item}, ${length} after the fetch: a clock is wrong` };
  if (age < 0) return { pass: true, reason: `${item}, ${length} after the fetch`, age: 0, limit };
  const reason = `${item}, ${length} before the fetch`;
  if (age <= limit) return { pass: true, reason, age, limit };
  return { pass: false, reason: `${reason}: the limit is ${String(Number((limit / unit.length).toFixed(1)))} ${unit.name}`, late: true, age, limit };
}

/**
 * This function examines the result of an age check again against a live limit (AL-207). A result with no age, or with no
 * limit, or with the same limit, stays the same. Else the check passes when the age is not more than the live limit. The
 * reason keeps the text of the check and adds the live limit.
 */
export function judgeCanary(result: CanaryResult, limit: Duration): CanaryResult {
  if (result.age === undefined || result.limit === undefined || limit === result.limit) return result;
  const pass = result.age <= limit;
  const reason = `${result.reason}. The live limit from the measured ages is ${durationText(limit)}: the check ${pass ? "passes" : "fails"}`;
  return { pass, reason, age: result.age, limit, ...(pass ? {} : { late: true as const }) };
}
