import type { ArmProcess } from "@mark1russell7/rigor-bench/fresh";
import { describe, expect, it } from "vitest";
import { armsOf, NATIVE_ARMS, nativeTable, placesOf } from "../scripts/native-memory.ts";

const MIB = 1_048_576;

/** This function gives the record of one child with its memory in MiB. */
function child(arm: string, round: number, native: number, ms: number): ArmProcess {
  const extra = { openRss: 300 * MIB, rss: 250 * MIB, native: native * MIB, nativeHigh: (native + 40) * MIB, heapTotal: 150 * MIB, brk: 30 * MIB, arenas: 40 * MIB, other: (native - 70) * MIB };
  return { arm, case: arm, round, position: 0, ms, fields: { extra } };
}

describe("the measure of the memory outside the heap", () => {
  it("gives the medians of each arm in MiB, and the CPU time of a pass", () => {
    const table = nativeTable([child("plain", 0, 80, 20), child("semi-8", 0, 50, 22), child("semi-8", 1, 60, 24), child("plain", 1, 100, 30), child("plain", 2, 90, 21)]);
    expect(table).toContain("| plain | 3 | 300 | 250 | 90 | 130 | 150 | 30 | 40 | 20 | 21.0 |");
    expect(table).toContain("| semi-8 | 2 | 300 | 250 | 55 | 95 | 150 | 30 | 40 | -15 | 23.0 |");
  });

  it("refuses a child with no number of a field", () => {
    expect(() => nativeTable([{ arm: "plain", case: "plain", round: 0, position: 0, ms: 1, fields: { extra: {} } }])).toThrow(/arm plain in round 0 has no number openRss/u);
  });

  it("gives the anonymous memory of each place: the main heap, the arenas on a limit of 64 MiB, and each other mapping", () => {
    const smaps = [
      "00400000-06b2f000 r-xp 00000000 08:01 1234                               /usr/bin/node",
      "Anonymous:             4 kB",
      "0a000000-0c000000 rw-p 00000000 00:00 0                                  [heap]",
      "Rss:               20480 kB",
      "Anonymous:         10240 kB",
      "7f3c04000000-7f3c05000000 rw-p 00000000 00:00 0 ",
      "Anonymous:          2048 kB",
      "7f3c04021000-7f3c08000000 rw-p 00000000 00:00 0 ",
      "Anonymous:             8 kB",
      "7f3c08000000-7f3c09000000 rw-p 00000000 00:00 0                          [anon: a name]",
      "Anonymous:            16 kB",
      "",
    ].join("\n");
    expect(placesOf(smaps)).toEqual({ brk: 10 * MIB, arenas: 2 * MIB, other: 28 * 1024 });
  });

  it("gives each lever and each export the settings of a small host", () => {
    const small = NATIVE_ARMS["small-host"]!;
    expect(small).toEqual({ flags: ["--max-semi-space-size=8"], env: ["MALLOC_ARENA_MAX=1"] });
    for (const arm of ["trim", "uv-2", "v8-pool-1", "otlp-logs", "otlp-all"]) {
      expect(NATIVE_ARMS[arm]?.flags, arm).toEqual(expect.arrayContaining([...small.flags]));
      expect(NATIVE_ARMS[arm]?.env, arm).toEqual(expect.arrayContaining([...small.env]));
    }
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
