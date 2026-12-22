import { describe, expect, it } from "vitest";

import { changeAt, episodeOf, type MoveRule, type Point } from "./rule.ts";

const RULE: MoveRule = { back: 2, change: 0.1, moves: "both" };
const points = (...values: number[]): Point[] => values.map((value, index) => [`2026-12-${String(index + 1).padStart(2, "0")}`, value]);

describe("the change of a point", () => {
  it("compares with the point `back` places before", () => {
    expect(changeAt(points(100, 50, 110), 2, 2)).toBeCloseTo(0.1);
    expect(changeAt(points(100, 110), 1, 2)).toBeUndefined();
    // The price of crude oil was below 0 for one day in 2020. A change from it has no meaning.
    expect(changeAt(points(-37, 10, 20), 2, 2)).toBeUndefined();
  });
});

describe("the episode", () => {
  it("is none below the limit, and starts at the limit", () => {
    expect(episodeOf(points(100, 100, 100, 109), RULE)).toBe("none");
    expect(episodeOf(points(100, 100, 100, 111), RULE)).toMatchObject({ first: "2026-12-04", strong: false });
    expect(episodeOf([], RULE)).toBe("none");
  });

  it("keeps its first day while it goes on, and stays strong", () => {
    const start = points(100, 100, 100, 125);
    const next = points(100, 100, 100, 125, 115);
    expect(episodeOf(start, RULE)).toMatchObject({ first: "2026-12-04", strong: true });
    expect(episodeOf(next, RULE)).toMatchObject({ first: "2026-12-04", strong: true });
    expect(episodeOf(next, RULE)).toMatchObject({ change: expect.closeTo(0.15) as number });
  });

  it("does not join a fall to a rise", () => {
    expect(episodeOf(points(100, 100, 100, 120, 80), RULE)).toMatchObject({ first: "2026-12-05", change: expect.closeTo(-0.2) as number });
  });

  it("gives no start when the first point with a change passes", () => {
    expect(episodeOf(points(100, 100, 120), RULE)).toBe("no-start");
  });

  it("does not use a fall when the rule is a rise, and uses the level", () => {
    const rise: MoveRule = { back: 2, change: 0.5, moves: "rise", level: { sharp: 30, strong: 45 } };
    expect(episodeOf(points(29, 29, 29, 5), rise)).toBe("none");
    expect(episodeOf(points(29, 29, 29, 30), rise)).toMatchObject({ first: "2026-12-04", strong: false });
    expect(episodeOf(points(29, 29, 29, 30, 45), rise)).toMatchObject({ first: "2026-12-04", strong: true });
  });
});
