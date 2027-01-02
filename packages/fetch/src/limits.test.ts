import { normalQuantile } from "@mark1russell7/rigor-statistics";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { liveRequestLimit, type MeasuredTime, REQUEST_LIMIT_CEILING, REQUEST_LIMITS, REQUEST_TIME_WINDOW, REQUEST_TIMES_NEEDED } from "./limits.ts";

const SECOND = 1000;
const HAND = 30 * SECOND;

/** This function gives `count` equal times. */
const same = (count: number, time: MeasuredTime): MeasuredTime[] => Array.from({ length: count }, () => time);

describe("liveRequestLimit", () => {
  it("needs 368 times for the upper bound of the 99th percentile at the level 0.95, and a store keeps four times that count", () => {
    expect(REQUEST_LIMITS).toEqual({ quantile: 0.99, level: 0.95 });
    expect(REQUEST_TIMES_NEEDED).toBe(368);
    expect(REQUEST_TIME_WINDOW).toBe(1472);
  });

  it("gives the hand limit with too few times, also when no request had an answer", () => {
    expect(liveRequestLimit([], HAND)).toBe(HAND);
    expect(liveRequestLimit(same(367, 45 * SECOND), HAND)).toBe(HAND);
    expect(liveRequestLimit(same(367, null), HAND)).toBe(HAND);
    expect(liveRequestLimit(same(368, 45 * SECOND), HAND)).toBe(45 * SECOND);
  });

  it("holds the limit between the hand limit and two times the hand limit", () => {
    expect(REQUEST_LIMIT_CEILING).toBe(2);
    expect(liveRequestLimit(same(368, SECOND), HAND)).toBe(HAND);
    expect(liveRequestLimit(same(368, 100 * SECOND), HAND)).toBe(60 * SECOND);
  });

  it("gives the ceiling when the bound falls on a request with no answer, because the limit cut the true time", () => {
    // The longest answer is below the hand limit. The answers alone do not show that the limit cuts the tail.
    const cut = [...same(1100, 16 * SECOND), ...same(300, null)];
    expect(liveRequestLimit(cut, HAND)).toBe(60 * SECOND);
    expect(liveRequestLimit(cut.filter((time) => time !== null), HAND)).toBe(HAND);
  });

  it("keeps the hand limit when a full window has a small count of requests with no answer", () => {
    const rare = [...same(REQUEST_TIME_WINDOW - 5, 2 * SECOND), ...same(5, null)];
    expect(liveRequestLimit(rare, HAND)).toBe(HAND);
  });

  it("does not go above the longest limit of the caller, and does not go below the hand limit for it", () => {
    const slow = same(368, null);
    expect(liveRequestLimit(slow, HAND, { most: 55 * SECOND })).toBe(55 * SECOND);
    expect(liveRequestLimit(slow, 10 * SECOND, { most: 55 * SECOND })).toBe(20 * SECOND);
    expect(liveRequestLimit(slow, 60 * SECOND, { most: 55 * SECOND })).toBe(60 * SECOND);
  });

  it("gives a whole count of milliseconds", () => {
    expect(liveRequestLimit(same(368, 40_000.2), HAND)).toBe(40_001);
  });

  it("gives a whole count of milliseconds for each hand limit, each time and each longest limit", () => {
    const ms = fc.double({ min: 0.001, max: 100_000, noNaN: true });
    fc.assert(
      fc.property(fc.array(fc.option(ms), { maxLength: 60 }), ms, fc.option(ms, { nil: undefined }), (times, hand, most) => {
        const limit = liveRequestLimit(times, hand, { quantile: 0.9, most });
        expect(Number.isInteger(limit)).toBe(true);
        expect(limit).toBeGreaterThanOrEqual(hand);
        expect(limit).toBeLessThanOrEqual(Math.max(Math.ceil(hand), Math.min(2 * hand, most ?? Number.POSITIVE_INFINITY)));
      }),
    );
  });

  it("uses the default for an option that is undefined, and refuses a limit that is not a time", () => {
    const slow = same(368, 45 * SECOND);
    expect(liveRequestLimit(slow, HAND, { quantile: undefined, level: undefined, most: undefined })).toBe(45 * SECOND);
    for (const hand of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) expect(() => liveRequestLimit(slow, hand), String(hand)).toThrow(RangeError);
    for (const most of [Number.NaN, -1]) expect(() => liveRequestLimit([], HAND, { most }), String(most)).toThrow(RangeError);
  });

  it("stays between the floor and the ceiling, and does not go down when a time becomes longer", () => {
    const time = fc.oneof(fc.constant(null), fc.integer({ min: 0, max: 200_000 }));
    fc.assert(
      fc.property(fc.array(time, { maxLength: 80 }), fc.integer({ min: 1, max: 60_000 }), fc.nat(), (times, hand, at) => {
        const options = { quantile: 0.9, level: 0.95 };
        const limit = liveRequestLimit(times, hand, options);
        expect(limit).toBeGreaterThanOrEqual(hand);
        expect(limit).toBeLessThanOrEqual(REQUEST_LIMIT_CEILING * hand);
        if (times.length === 0) return;
        const longer = times.map((one, index) => (index === at % times.length ? null : one));
        expect(liveRequestLimit(longer, hand, options)).toBeGreaterThanOrEqual(limit);
      }),
    );
  });
});

describe("a source with a long tail of answer times", () => {
  /**
   * This function gives one true answer time of each quarter of an hour. The times have a log-normal law with the median
   * 15.8 s and the share 0.26 above 30 s. These are the measured values of a slow day of one API (2026-12-01).
   */
  function trueTimes(count: number): number[] {
    // The golden ratio gives an even spread of the probabilities in a mixed order, with no random source.
    const golden = (Math.sqrt(5) - 1) / 2;
    const sigma = Math.log(30 / 15.8) / 0.643;
    return Array.from({ length: count }, (_, index) => {
      const share = (0.5 + index * golden) % 1;
      return 15.8 * SECOND * Math.exp(sigma * normalQuantile(Math.min(Math.max(share, 1e-6), 1 - 1e-6)));
    });
  }
  /** This function replays the times. It counts the timeouts and the pairs of timeouts in sequence: the failing notices. */
  function replay(times: readonly number[], limitOf: (measured: readonly MeasuredTime[]) => number): { timeouts: number; notices: number } {
    const measured: MeasuredTime[] = [];
    let timeouts = 0;
    let notices = 0;
    let run = 0;
    for (const time of times) {
      const answered = time <= limitOf(measured.slice(-REQUEST_TIME_WINDOW));
      measured.push(answered ? time : null);
      run = answered ? 0 : run + 1;
      if (!answered) timeouts += 1;
      if (run === 2) notices += 1;
    }
    return { timeouts, notices };
  }

  it("gets fewer timeouts and fewer failing notices than with the hand limit", () => {
    const days = trueTimes(REQUEST_TIMES_NEEDED + 10 * 96);
    const hand = replay(days.slice(REQUEST_TIMES_NEEDED), () => HAND);
    const live = replay(days, (measured) => (measured.length < REQUEST_TIMES_NEEDED ? HAND : liveRequestLimit(measured, HAND, { most: 55 * SECOND })));
    const before = replay(days.slice(0, REQUEST_TIMES_NEEDED), () => HAND);
    expect(hand.timeouts / 960).toBeCloseTo(0.26, 1);
    expect(live.timeouts - before.timeouts).toBeLessThan(hand.timeouts / 2);
    expect(live.notices - before.notices).toBeLessThanOrEqual(hand.notices / 2);
  });
});
