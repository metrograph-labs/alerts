import { quantileInterval, quantileSamples } from "@mark1russell7/rigor-statistics";
import { describe, expect, it } from "vitest";
import { ageCanary, CANARY_AGE_WINDOW, CANARY_CLOCK_SHARE, CANARY_LIMIT_CEILING, CANARY_LIMITS, canaryLimit, judgeCanary, liveCanaryLimit, newestAt, newestObserved, publishGaps } from "./canary-limit.ts";

const MINUTE = 60_000;

/** This function gives `count` publish times, one each `gap` from the time 0. */
function regular(count: number, gap: number): number[] {
  return Array.from({ length: count }, (_, index) => index * gap);
}

describe("publishGaps", () => {
  it("gives the gaps in the order of the times, with each time one time", () => {
    expect(publishGaps([30, 0, 10, 10, 30, 60])).toEqual([10, 20, 30]);
  });

  it("leaves out each time that is not a finite number", () => {
    expect(publishGaps([0, Number.NaN, 5, Number.POSITIVE_INFINITY])).toEqual([5]);
    expect(publishGaps([])).toEqual([]);
  });
});

describe("canaryLimit", () => {
  it("gives the upper bound of the 99th percentile of the gaps at the level 0.95, plus the margin", () => {
    expect(CANARY_LIMITS).toEqual({ quantile: 0.99, level: 0.95 });
    const needed = quantileSamples(CANARY_LIMITS.quantile, CANARY_LIMITS.level);
    expect(needed).toBe(368);
    // A record of 368 gaps of 10 minutes and one gap of 25 minutes: the bound is the largest gap.
    const times = [...regular(369, 10 * MINUTE), 368 * 10 * MINUTE + 25 * MINUTE];
    const gaps = publishGaps(times);
    expect(gaps).toHaveLength(369);
    expect(quantileInterval(gaps, 0.99, 0.95).high).toBe(25 * MINUTE);
    expect(canaryLimit(times, { margin: 5 * MINUTE })).toBe(30 * MINUTE);
  });

  it("gives no limit for a record with too few gaps for an upper bound", () => {
    expect(canaryLimit(regular(368, 10 * MINUTE), { margin: MINUTE })).toBeUndefined();
    expect(canaryLimit(regular(369, 10 * MINUTE), { margin: MINUTE })).toBe(11 * MINUTE);
    expect(canaryLimit([], { margin: MINUTE })).toBeUndefined();
  });

  it("takes a quantile and a level in place of the defaults", () => {
    // At the 90th percentile and the level 0.95, 36 gaps give a bound.
    expect(quantileSamples(0.9, 0.95)).toBe(36);
    const times = regular(37, 15 * MINUTE);
    expect(canaryLimit(times, { margin: 0 })).toBeUndefined();
    expect(canaryLimit(times, { margin: 0, quantile: 0.9, level: 0.95 })).toBe(15 * MINUTE);
    expect(canaryLimit(regular(36, 15 * MINUTE), { margin: 0, quantile: 0.9, level: 0.95 })).toBeUndefined();
  });

  it("gives the same limit for the same record in each order", () => {
    const times = [...regular(400, 7 * MINUTE), 400 * 7 * MINUTE + 3 * MINUTE];
    const reversed = [...times].reverse();
    expect(canaryLimit(reversed, { margin: MINUTE })).toBe(canaryLimit(times, { margin: MINUTE }));
  });
});

describe("newestObserved", () => {
  const pick = (...items: readonly (readonly [number | undefined, number])[]) => newestObserved(items.map(([time, fetched]) => ({ time, fetched })), ({ time }) => time);

  it("gives the newest time with the time of its fetch, and leaves out an observation with no time", () => {
    expect(pick([10, 100], [undefined, 100], [90, 101], [50, 102])).toEqual({ time: 90, fetched: 101 });
    expect(pick([undefined, 100])).toBeUndefined();
    expect(pick()).toBeUndefined();
  });

  it("leaves out an item after its own fetch when a second item has a time", () => {
    expect(pick([900, 100], [40, 100], [60, 100])).toEqual({ time: 60, fetched: 100 });
    expect(pick([900, 100])).toEqual({ time: 900, fetched: 100 });
  });
});

describe("newestAt", () => {
  const pick = (...times: readonly number[]) => newestAt(times, 100, (time) => time);

  it("gives the last record at or before the fetch, in each order of the records", () => {
    expect(pick(10, 90, 50)).toBe(90);
    expect(pick(100, 90)).toBe(100);
    expect(pick()).toBeUndefined();
  });

  it("leaves out a wrong date after the fetch when a second record has a time", () => {
    expect(pick(900, 40, Number.NaN, 60)).toBe(60);
  });

  it("gives the first record after the fetch when each record is after it, thus the age check finds the clock", () => {
    expect(pick(900, 300, Number.POSITIVE_INFINITY)).toBe(300);
    expect(pick(Number.NaN)).toBeUndefined();
  });
});

describe("ageCanary", () => {
  const LIMIT = 15 * MINUTE;
  const at = (age: number, limit: number = LIMIT) => ageCanary({ item: "the newest file is of noon", newest: 1_000, fetched: 1_000 + age, limit });

  it("passes an age of at most the limit", () => {
    expect(at(6_000)).toEqual({ pass: true, reason: "the newest file is of noon, 0.1 minutes before the fetch", age: 6_000, limit: LIMIT });
    expect(at(LIMIT).pass).toBe(true);
  });

  it("fails an older item as late, with its age and its limit", () => {
    expect(at(16 * MINUTE)).toEqual({ pass: false, reason: "the newest file is of noon, 16.0 minutes before the fetch: the limit is 15 minutes", late: true, age: 16 * MINUTE, limit: LIMIT });
    expect(at(LIMIT + 1)).toMatchObject({ pass: false, late: true });
  });

  it("writes the age and the limit in the unit of the limit", () => {
    expect(at(150 * MINUTE, 120 * MINUTE).reason).toMatch(/, 2\.5 hours before the fetch: the limit is 2 hours$/);
    expect(at(60 * 1440 * MINUTE, 27.5 * 1440 * MINUTE).reason).toMatch(/, 60\.0 days before the fetch: the limit is 27\.5 days$/);
    expect(at(90 * MINUTE, 60 * MINUTE).reason).toMatch(/, 90\.0 minutes before the fetch: the limit is 60 minutes$/);
  });

  it("passes a time after the fetch only in the share of the clock, with the age 0", () => {
    const share = CANARY_CLOCK_SHARE * LIMIT;
    expect(share).toBe(1.5 * MINUTE);
    expect(at(-share)).toEqual({ pass: true, reason: "the newest file is of noon, 1.5 minutes after the fetch", age: 0, limit: LIMIT });
    expect(at(-share - 1).pass).toBe(false);
  });

  it("fails a time after the fetch and a time that is not a number, and no live limit passes them", () => {
    const ahead = at(-120 * MINUTE);
    expect(ahead).toEqual({ pass: false, reason: "the newest file is of noon, 120.0 minutes after the fetch: a clock is wrong" });
    expect(at(Number.NaN)).toEqual({ pass: false, reason: "the newest file is of noon: its age is not a number" });
    expect(at(Number.NEGATIVE_INFINITY).pass).toBe(false);
    expect(judgeCanary(ahead, 2 * LIMIT)).toBe(ahead);
  });
});

describe("liveCanaryLimit (AL-207)", () => {
  const HAND = 60 * MINUTE;

  it("keeps four times the count of ages that a bound needs", () => {
    expect(CANARY_AGE_WINDOW).toBe(4 * 368);
    expect(CANARY_LIMIT_CEILING).toBe(2);
  });

  it("gives the hand limit for too few ages", () => {
    expect(liveCanaryLimit([], HAND)).toBe(HAND);
    expect(liveCanaryLimit(Array.from({ length: 367 }, () => 70 * MINUTE), HAND)).toBe(HAND);
  });

  it("gives the upper bound of the ages between the hand limit and its ceiling", () => {
    // 368 ages: the bound is the largest age.
    const ages = [...Array.from({ length: 367 }, () => 20 * MINUTE), 65 * MINUTE];
    expect(liveCanaryLimit(ages, HAND)).toBe(65 * MINUTE);
    // A bound below the hand limit gives the hand limit: a live limit never adds a failure.
    expect(liveCanaryLimit(Array.from({ length: 400 }, () => 20 * MINUTE), HAND)).toBe(HAND);
    // A bound past the ceiling gives the ceiling.
    expect(liveCanaryLimit(Array.from({ length: 400 }, () => 300 * MINUTE), HAND)).toBe(2 * HAND);
  });

  it("does not take the largest age as the bound when the window is full", () => {
    const ages = [...Array.from({ length: CANARY_AGE_WINDOW - 1 }, () => 61 * MINUTE), 110 * MINUTE];
    expect(liveCanaryLimit(ages, HAND)).toBe(61 * MINUTE);
  });

  // On 2026-11-29 a keepalive canary failed four times at the age of a missed keepalive, with no fault (AL-250).
  it("passes the age of a missed keepalive at a fetch later in the gap than each measured fetch", () => {
    // A keepalive each 10 minutes, with each 4th one missed: a gap of 20 minutes. A fetch each minute, 5 s after the keepalive.
    // The gaps are common, thus the bound of the ages is the largest sampled age of a gap, as on the live canary.
    const hand = 15 * MINUTE;
    const sent: number[] = [];
    for (let at = 0, count = 0; sent.length < 200; at += 10 * MINUTE, count += 1) if (count % 4 !== 3) sent.push(at);
    const ages: number[] = [];
    for (let fetch = 5_000; fetch < sent.at(-1)!; fetch += MINUTE) ages.push(fetch - sent.findLast((time) => time <= fetch)!);
    const window = ages.slice(-CANARY_AGE_WINDOW);
    expect(Math.max(...window)).toBe(19 * MINUTE + 5_000);
    const limit = liveCanaryLimit(window, hand);
    // A fetch 55 s after the keepalive, at the end of the gap, sees an age of 19 min 55 s. Thus the live limit holds it.
    expect(limit).toBeGreaterThanOrEqual(19 * MINUTE + 55_000);
    expect(judgeCanary({ pass: false, reason: "late", late: true, age: 19 * MINUTE + 55_000, limit: hand }, limit).pass).toBe(true);
    // The limit holds one step past the gap, not a second missed keepalive.
    expect(limit).toBeLessThan(25 * MINUTE);
  });

  it("ignores each age that is not a finite number of 0 or more", () => {
    const ages = [...Array.from({ length: 368 }, () => 62 * MINUTE), Number.NaN, -1, Number.POSITIVE_INFINITY];
    expect(liveCanaryLimit(ages, HAND)).toBe(62 * MINUTE);
  });
});

describe("judgeCanary (AL-207)", () => {
  const late = { pass: false, reason: "the newest file is 65 minutes old: the limit is 60 minutes", late: true, age: 65 * MINUTE, limit: 60 * MINUTE } as const;

  it("passes a late check with an age within the live limit, and keeps the text of the check", () => {
    expect(judgeCanary(late, 70 * MINUTE)).toEqual({
      pass: true,
      reason: "the newest file is 65 minutes old: the limit is 60 minutes. The live limit from the measured ages is 70 minutes: the check passes",
      age: 65 * MINUTE,
      limit: 70 * MINUTE,
    });
  });

  it("fails a check with an age past the live limit, as late", () => {
    const judged = judgeCanary({ ...late, age: 80 * MINUTE }, 70 * MINUTE);
    expect(judged.pass).toBe(false);
    expect(judged.late).toBe(true);
    expect(judged.limit).toBe(70 * MINUTE);
  });

  it("keeps a result with no age, with no limit, or with the same limit", () => {
    const other = { pass: false, reason: "the fetch has no item" } as const;
    expect(judgeCanary(other, 70 * MINUTE)).toBe(other);
    expect(judgeCanary(late, 60 * MINUTE)).toBe(late);
    const noLimit = { pass: true, reason: "a pass", age: MINUTE } as const;
    expect(judgeCanary(noLimit, 70 * MINUTE)).toBe(noLimit);
  });
});
