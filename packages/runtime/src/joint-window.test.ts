import { rangeLength } from "@mark1russell7/collections";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { downSpanList, jointDownTime, type Flip } from "./joint.ts";
import { countedDown, countedTime, jointWindowRead, type CheckFlips } from "./joint-window.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// A made-up window of 3 days. No real check, key or time of a deploy.
const FROM = Date.UTC(2026, 3, 1, 2, 30);
const TO = FROM + 3 * DAY;

const flip = (at: number, up: boolean): Flip => ({ at, up });
const check = (name: string, flips: readonly Flip[], status = "up", lag = 0): CheckFlips => ({ name, flips, status, lag });
// A check that is down from `start` for `length`, with no lag.
const outage = (name: string, ...spans: readonly (readonly [number, number])[]): CheckFlips =>
  check(name, spans.flatMap(([start, length]) => [flip(start, false), flip(start + length, true)]));

describe("the counted time and the down spans of a fixed window", () => {
  it("cuts the excluded spans out of the window, in any order and with overlaps", () => {
    const exclude = [{ start: FROM + 2 * HOUR, end: FROM + 3 * HOUR }, { start: FROM - HOUR, end: FROM + HOUR }, { start: FROM + 150 * MINUTE, end: FROM + 4 * HOUR }];
    expect(countedTime({ from: FROM, to: TO, exclude })).toEqual([
      { start: FROM + HOUR, end: FROM + 2 * HOUR },
      { start: FROM + 4 * HOUR, end: TO },
    ]);
  });

  it("counts a down span only in the counted time, with the lag before the down flip", () => {
    const deploy = { start: FROM + DAY, end: FROM + DAY + 10 * MINUTE };
    const lagged = check("joint", [flip(FROM + DAY + 5 * MINUTE, false), flip(FROM + DAY + 30 * MINUTE, true)], "up", 10 * MINUTE);
    // The span starts at the flip less the lag (FROM + DAY - 5 min). The deploy cuts 10 minutes out of it.
    expect(countedDown(lagged, { from: FROM, to: TO, exclude: [deploy] })).toEqual([
      { start: FROM + DAY - 5 * MINUTE, end: deploy.start },
      { start: deploy.end, end: FROM + DAY + 30 * MINUTE },
    ]);
  });

  it("takes the state at the read only for a check with no flip, and counts a check with later flips as not down", () => {
    expect(countedDown(check("joint", [], "down"), { from: FROM, to: TO })).toEqual([{ start: FROM, end: TO }]);
    expect(countedDown(check("joint", [flip(TO + HOUR, false)], "down"), { from: FROM, to: TO })).toEqual([]);
    expect(countedDown(check("joint", [flip(FROM - HOUR, false)], "up"), { from: FROM, to: TO })).toEqual([{ start: FROM, end: TO }]);
  });

  it("gives the down time of jointDownTime: the span list in normal form keeps the sum", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ at: fc.integer({ min: FROM - DAY, max: TO + HOUR }), up: fc.boolean() }), { maxLength: 12 }),
        fc.constantFrom("up", "down", "new"),
        fc.integer({ min: 0, max: 2 * HOUR }),
        (flips, status, lag) => {
          const input = { flips, status, lag, at: TO, window: TO - FROM };
          const spans = downSpanList(input);
          expect(spans.reduce((total, span) => total + span.end - span.start, 0)).toBe(jointDownTime(input).down);
          expect(rangeLength(spans)).toBe(jointDownTime(input).down);
          if (flips.length > 0) expect(countedDown(check("joint", flips, status, lag), { from: FROM, to: TO })).toEqual(countedDown(check("joint", flips, "up", lag), { from: FROM, to: TO }));
        },
      ),
    );
  });
});

describe("the read of a fixed window", () => {
  it("gives the joint down share, the share of each copy, the product and the excess, with the excluded time cut out", () => {
    const exclude = [{ start: FROM + 2 * DAY, end: FROM + 2 * DAY + HOUR }];
    // Day 1: both copies down for the same hour. Day 2: each copy down alone. Day 3: the deploy hour, which does not count.
    const joint = outage("joint", [FROM + HOUR, HOUR], [FROM + 2 * DAY, HOUR]);
    const home = outage("home", [FROM + HOUR, HOUR], [FROM + DAY + 3 * HOUR, 2 * HOUR], [FROM + 2 * DAY, HOUR]);
    const cloud = outage("cloud", [FROM + HOUR, HOUR], [FROM + DAY + 9 * HOUR, HOUR]);
    const read = jointWindowRead(joint, [home, cloud], { from: FROM, to: TO, exclude }, { runs: 200, seed: 3 });
    const counted = 3 * DAY - HOUR;
    expect(read.counted).toBe(counted);
    expect(read.joint).toMatchObject({ name: "joint", down: HOUR, spans: 1, downShare: HOUR / counted });
    expect(read.copies).toEqual([
      { name: "home", down: 3 * HOUR, spans: 2, downShare: (3 * HOUR) / counted },
      { name: "cloud", down: 2 * HOUR, spans: 2, downShare: (2 * HOUR) / counted },
    ]);
    expect(read.blocks.map((block) => [block.counted, block.joint, ...block.copies])).toEqual([
      [DAY, HOUR, HOUR, HOUR],
      [DAY, 0, 2 * HOUR, HOUR],
      [DAY - HOUR, 0, 0, 0],
    ]);
    expect(read.product?.estimate).toBeCloseTo(((3 * HOUR) / counted) * ((2 * HOUR) / counted), 12);
    expect(read.excess?.estimate).toBeCloseTo(HOUR / counted - read.product!.estimate, 12);
    for (const interval of [read.joint.interval, read.product!, read.excess!]) {
      expect(interval.low).toBeLessThanOrEqual(interval.estimate);
      expect(interval.high).toBeGreaterThanOrEqual(interval.estimate);
      expect(interval.runs).toBe(200);
    }
  });

  it("gives the same intervals for the same seed, and no product with no copy", () => {
    const joint = outage("joint", [FROM + HOUR, HOUR]);
    const one = jointWindowRead(joint, [], { from: FROM, to: TO }, { runs: 100, seed: 9 });
    expect(one.product).toBeUndefined();
    expect(one.excess).toBeUndefined();
    expect(jointWindowRead(joint, [], { from: FROM, to: TO }, { runs: 100, seed: 9 }).joint.interval).toEqual(one.joint.interval);
  });

  it("refuses a window with no counted time, a window that is not valid, and a bad block", () => {
    const joint = check("joint", []);
    expect(() => jointWindowRead(joint, [], { from: FROM, to: TO, exclude: [{ start: FROM - 1, end: TO + 1 }] })).toThrow(/no time counts/);
    expect(() => countedTime({ from: TO, to: FROM })).toThrow(RangeError);
    expect(() => jointWindowRead(joint, [], { from: FROM, to: TO, block: 0 })).toThrow(/block/);
  });
});
