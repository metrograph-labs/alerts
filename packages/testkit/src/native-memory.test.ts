import type { ArmProcess } from "@mark1russell7/rigor-bench/fresh";
import { describe, expect, it } from "vitest";
import { armsOf, NATIVE_ARMS, nativeTable } from "../scripts/native-memory.ts";

const MIB = 1_048_576;

/** This function gives the record of one child with its memory in MiB. */
function child(arm: string, round: number, native: number, ms: number): ArmProcess {
  const extra = { openRss: 300 * MIB, rss: 250 * MIB, native: native * MIB, nativeHigh: (native + 40) * MIB, heapTotal: 150 * MIB };
  return { arm, case: arm, round, position: 0, ms, fields: { extra } };
}

describe("the measure of the memory outside the heap", () => {
  it("gives the medians of each arm in MiB, and the CPU time of a pass", () => {
    const table = nativeTable([child("plain", 0, 80, 20), child("semi-8", 0, 50, 22), child("semi-8", 1, 60, 24), child("plain", 1, 100, 30), child("plain", 2, 90, 21)]);
    expect(table).toContain("| plain | 3 | 300 | 250 | 90 | 130 | 150 | 21.0 |");
    expect(table).toContain("| semi-8 | 2 | 300 | 250 | 55 | 95 | 150 | 23.0 |");
  });

  it("refuses a child with no number of a field", () => {
    expect(() => nativeTable([{ arm: "plain", case: "plain", round: 0, position: 0, ms: 1, fields: { extra: {} } }])).toThrow(/arm plain in round 0 has no number openRss/u);
  });

  it("has the arm with no setting as its base", () => {
    expect(NATIVE_ARMS["plain"]).toEqual({ flags: [], env: [] });
  });

  it("operates each arm with no names, and it refuses an unknown name before the seed", () => {
    expect(armsOf(undefined)).toEqual(Object.keys(NATIVE_ARMS));
    expect(armsOf("plain,otlp-logs")).toEqual(["plain", "otlp-logs"]);
    expect(() => armsOf("plain,semi-9")).toThrow(/^The arm semi-9 is not one of plain, /u);
  });
});
