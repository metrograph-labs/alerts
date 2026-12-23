import { COPY_STEADY_LIMIT, type CopyWatch } from "@mark1russell7/alerts";
import { random, seedsFrom } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import type { JointUptime } from "./joint.ts";
import { END_GROUP, endGroup, STEADY_RUN, steadyCopy } from "./repeated-ends.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = Date.UTC(2026, 10, 24, 12);
const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4]);

/** The watch of another copy. Its last read passed at `readAt`, and its run started at `startedAt` on its own clock. */
const watchOf = (readAt: number, startedAt: number, fields: Partial<CopyWatch> = {}, skew = 0): CopyWatch => ({
  copy: "home",
  skewLimit: 2_000,
  maxAge: MINUTE,
  since: T0 - 10 * HOUR,
  read: { at: readAt, skew, sameConfig: true, lastEnd: { startedAt, lastLineAt: null, block: null, lastLine: null } },
  ...fields,
});
const steady = (at: number): CopyWatch => watchOf(at, at - STEADY_RUN);

/** The first check of the copy. Its last read tells its state, or there is no read. */
const checkOf = (up?: boolean) => {
  const read: JointUptime | undefined = up === undefined ? undefined : { at: T0, limit: HOUR, flips: [], windows: [], readState: { at: T0, up } };
  return { uptime: () => read };
};

describe("a steady other copy", () => {
  it("has a last read that passed and a run of the steady time or longer", () => {
    expect(steadyCopy(steady(T0), T0)).toBe(true);
    expect(steadyCopy(watchOf(T0, T0 - STEADY_RUN + 1), T0)).toBe(false);
    // The start of the run is on the clock of the other copy. That clock is 1 minute ahead here.
    expect(steadyCopy(watchOf(T0, T0 + MINUTE - STEADY_RUN, {}, MINUTE), T0)).toBe(true);
    expect(steadyCopy(watchOf(T0, T0 + MINUTE - STEADY_RUN + 1, {}, MINUTE), T0)).toBe(false);
  });

  it("is not steady with no read, with an old read, with an unsteady run and with no own fetch", () => {
    const { read: _read, ...unread } = steady(T0);
    expect(steadyCopy(unread, T0)).toBe(false);
    expect(steadyCopy({ ...steady(T0), read: { at: T0, skew: 0, sameConfig: true } }, T0)).toBe(false);
    expect(steadyCopy(steady(T0), T0 + MINUTE - 1)).toBe(true);
    expect(steadyCopy(steady(T0), T0 + MINUTE)).toBe(false);
    expect(steadyCopy({ ...steady(T0), unsteadySince: T0 }, T0)).toBe(false);
    expect(steadyCopy({ ...steady(T0), unsteadySince: T0 - COPY_STEADY_LIMIT }, T0)).toBe(false);
    // The other copy answers, but its last own fetch round is old: the stage dark.
    expect(steadyCopy({ ...steady(T0), fetched: T0 - 5 * HOUR, period: MINUTE }, T0)).toBe(false);
  });

  it("keeps a skew, another configuration and low memory steady, because the copy still sends", () => {
    expect(steadyCopy(watchOf(T0, T0 - 5 * HOUR, {}, 5_000), T0)).toBe(true);
    expect(steadyCopy({ ...steady(T0), read: { ...steady(T0).read!, sameConfig: false } }, T0)).toBe(true);
    expect(steadyCopy({ ...steady(T0), memory: { available: 1, floor: 2 }, memoryLowSince: T0 - HOUR }, T0)).toBe(true);
  });
});

describe("the group of the repeated ends of a copy", () => {
  it("holds only when the first check is down at the start", () => {
    expect(endGroup({ check: checkOf(false), copies: () => [steady(T0)] })(T0, 0)).toBe(true);
    expect(endGroup({ check: checkOf(true), copies: () => [steady(T0)] })(T0, 0)).toBe(false);
    expect(endGroup({ check: checkOf(), copies: () => [steady(T0)] })(T0, 0)).toBe(false);
  });

  it("decides at the first pass: a down of the check in the run opens no group", () => {
    let up = true;
    const group = endGroup({ check: { uptime: () => checkOf(up).uptime() }, copies: () => [steady(T0)] });
    expect(group(T0, 0)).toBe(false);
    up = false;
    expect(group(T0 + 5_000, 5_000)).toBe(false);
  });

  it("ends after the run of the group with no end", () => {
    const group = endGroup({ check: checkOf(false), copies: () => [watchOf(T0 + END_GROUP, T0 - STEADY_RUN)] });
    expect(group(T0 + END_GROUP - 1, END_GROUP - 1)).toBe(true);
    expect(group(T0 + END_GROUP, END_GROUP)).toBe(false);
  });

  it("ends at the first pass with no steady copy, and does not open again in the same start", () => {
    let copies: readonly CopyWatch[] = [steady(T0)];
    const group = endGroup({ check: checkOf(false), copies: () => copies });
    expect(group(T0, 0)).toBe(true);
    // The steady copy stopped its answers one maximum age ago.
    expect(group(T0 + MINUTE, MINUTE)).toBe(false);
    copies = [steady(T0 + 2 * MINUTE)];
    expect(group(T0 + 2 * MINUTE, 2 * MINUTE)).toBe(false);
    expect(endGroup({ check: checkOf(false), copies: () => [] })(T0, 0)).toBe(false);
  });

  it.each(SEEDS)("never holds the first checks of two copies at the same time (seed %i)", (seed) => {
    const r = random(seed);
    let held = 0;
    for (let round = 0; round < 500; round += 1) {
      const at = T0 + r.int(0, 10 * HOUR);
      const starts = [at - r.int(0, 3 * HOUR), at - r.int(0, 3 * HOUR)] as const;
      const holds = [0, 1].map((own) => endGroup({ check: checkOf(false), copies: () => [watchOf(at, starts[1 - own]!)] })(at, at - starts[own]!));
      held += holds.filter(Boolean).length;
      expect(holds.filter(Boolean).length).toBeLessThanOrEqual(1);
    }
    // The draws reach the hold. Thus the check above is not empty.
    expect(held).toBeGreaterThan(20);
  });
});
