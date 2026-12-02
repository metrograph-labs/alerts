import { constants } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { GC_KINDS, GC_RECENT_COUNT, GC_TALLY_LONGEST, GC_TROUGH_SPAN, GC_TROUGHS_KEPT, gcKindOf, gcTally, watchGc, type GcPause } from "./gc-tally.ts";

const AT = Date.UTC(2026, 11, 1, 12);
const MIB = 1024 * 1024;

describe("the tally of the garbage collection (AL-274)", () => {
  it("keeps the least used heap after a major pause in each span, the oldest span first", () => {
    const tally = gcTally();
    expect(tally.troughs()).toEqual([]);
    // AT is the start of a span: 12:00 is a whole count of spans of 15 minutes.
    tally.trough(AT + 1_000, 300 * MIB);
    tally.trough(AT + 60_000, 250 * MIB);
    tally.trough(AT + 120_000, 280 * MIB);
    tally.trough(AT + GC_TROUGH_SPAN + 5_000, 260 * MIB);
    expect(tally.troughs()).toEqual([
      { at: AT, heapUsed: 250 * MIB },
      { at: AT + GC_TROUGH_SPAN, heapUsed: 260 * MIB },
    ]);
    // A trough of an older span comes after a step of the wall clock back. The tally ignores it.
    tally.trough(AT + 2_000, 1 * MIB);
    expect(tally.troughs()[0]).toEqual({ at: AT, heapUsed: 250 * MIB });
  });

  it("keeps only the last spans", () => {
    const tally = gcTally();
    for (let span = 0; span < GC_TROUGHS_KEPT + 5; span += 1) tally.trough(AT + span * GC_TROUGH_SPAN, (100 + span) * MIB);
    const troughs = tally.troughs();
    expect(troughs).toHaveLength(GC_TROUGHS_KEPT);
    expect(troughs[0]).toEqual({ at: AT + 5 * GC_TROUGH_SPAN, heapUsed: 105 * MIB });
    expect(troughs[troughs.length - 1]).toEqual({ at: AT + (GC_TROUGHS_KEPT + 4) * GC_TROUGH_SPAN, heapUsed: (100 + GC_TROUGHS_KEPT + 4) * MIB });
  });

  it("counts and sums the pauses of each kind", () => {
    const tally = gcTally();
    tally.add({ kind: "minor", ms: 2, at: AT });
    tally.add({ kind: "minor", ms: 3, at: AT + 10 });
    tally.add({ kind: "major", ms: 400, at: AT + 20 });
    expect(tally.totals()).toEqual({ minor: { count: 2, ms: 5 }, major: { count: 1, ms: 400 }, incremental: { count: 0, ms: 0 }, weak: { count: 0, ms: 0 } });
    expect(Object.keys(tally.totals())).toEqual([...GC_KINDS]);
  });

  it("keeps only the longest pauses, the longest first", () => {
    const tally = gcTally();
    for (let index = 0; index < 20; index += 1) tally.add({ kind: "major", ms: index, at: AT + index });
    expect(tally.longest().map((pause) => pause.ms)).toEqual([19, 18, 17]);
    expect(tally.longest()).toHaveLength(GC_TALLY_LONGEST);
  });

  it("gives the time of the pauses inside a block, also of a pause that starts before the block", () => {
    const tally = gcTally();
    tally.add({ kind: "minor", ms: 50, at: AT - 30 });
    tally.add({ kind: "major", ms: 2_000, at: AT + 1_000 });
    tally.add({ kind: "minor", ms: 10, at: AT + 9_000 });
    // The block is from AT to AT + 5 s: 20 ms of the first pause and the whole second pause are inside it.
    expect(tally.within(AT, AT + 5_000)).toBe(2_020);
    expect(tally.within(AT + 20_000, AT + 30_000)).toBe(0);
  });

  it("keeps only the newest recent pauses, thus its memory does not grow", () => {
    const tally = gcTally();
    tally.add({ kind: "major", ms: 100, at: AT });
    for (let index = 1; index <= GC_RECENT_COUNT; index += 1) tally.add({ kind: "minor", ms: 1, at: AT + 1_000 + index });
    // The first pause left the ring, but the totals and the longest pauses keep it.
    expect(tally.within(AT, AT + 1_000)).toBe(0);
    expect(tally.totals().major.count).toBe(1);
    expect(tally.longest()[0]!.ms).toBe(100);
    const many = gcTally();
    const pauses: GcPause[] = Array.from({ length: GC_RECENT_COUNT + 10 }, (_, index) => ({ kind: "minor", ms: 1, at: AT + index }));
    for (const pause of pauses) many.add(pause);
    expect(many.within(AT, AT + GC_RECENT_COUNT + 10)).toBe(GC_RECENT_COUNT);
  });

  it("names the kind of each code of node:perf_hooks", () => {
    expect(gcKindOf(constants.NODE_PERFORMANCE_GC_MINOR)).toBe("minor");
    expect(gcKindOf(constants.NODE_PERFORMANCE_GC_MAJOR)).toBe("major");
    expect(gcKindOf(constants.NODE_PERFORMANCE_GC_INCREMENTAL)).toBe("incremental");
    expect(gcKindOf(constants.NODE_PERFORMANCE_GC_WEAKCB)).toBe("weak");
    expect(gcKindOf(0)).toBe("minor");
  });

  it("observes the real pauses of this process, and stops", async () => {
    const pauses: GcPause[] = [];
    const stop = watchGc({ tally: { add: (pause) => pauses.push(pause) }, wall: () => Date.now() });
    // Garbage makes the young generation fill, thus V8 collects it.
    let keep = 0;
    for (let round = 0; round < 50 && pauses.length === 0; round += 1) {
      const junk: string[] = [];
      for (let index = 0; index < 20_000; index += 1) junk.push(`item ${String(index)} of round ${String(round)}`);
      keep += junk.length;
      await new Promise((resolve) => setImmediate(resolve));
    }
    stop();
    expect(keep).toBeGreaterThan(0);
    expect(pauses.length).toBeGreaterThan(0);
    for (const pause of pauses) {
      expect(GC_KINDS).toContain(pause.kind);
      expect(pause.ms).toBeGreaterThanOrEqual(0);
      expect(Math.abs(pause.at - Date.now())).toBeLessThan(60_000);
    }
  });
});
