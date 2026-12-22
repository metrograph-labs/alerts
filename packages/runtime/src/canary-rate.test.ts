import { existsSync, readFileSync } from "node:fs";
import { ADDED_TIMES } from "@mark1russell7/alerts-source-cisa-kev";
import { describe, expect, it } from "vitest";
import { CANARY_AGES_FORMAT } from "./canary-ages.ts";
import { CANARY_HAND_LIMITS } from "./canary-hand-limits.ts";
import { CANARY_RECORDS_FORMAT, canaryRecords, parseCanaryRecords, replayCanary, sampledAges, type CanaryRecord } from "./canary-rate.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// The dates of addition of the catalog of exploited flaws are a public record of five years. A fetch each 12 hours samples
// it. The script `canary-rates.ts` adds the measured ages of a copy to the file.
const FILE = new URL("../data/canary-records.json", import.meta.url);
const RECORDS: Readonly<Record<string, CanaryRecord>> = {
  "cisa-kev": { ages: sampledAges(ADDED_TIMES, 12 * HOUR), most: 0 },
  ...(existsSync(FILE) ? parseCanaryRecords(readFileSync(FILE, "utf8")) : {}),
};

/** This function gives the failures above the bound of the record. An empty list passes the gate. */
const gate = (source: string, record: CanaryRecord, limit: number): string[] => {
  const { live, checks } = replayCanary(record.ages, limit);
  return live > record.most ? [`${source}: ${String(live)} failures of ${String(checks)} checks, the bound is ${String(record.most)}`] : [];
};

describe("the gate of the canary failures", () => {
  it.each(Object.entries(RECORDS))("holds the failures of %s on its recorded ages", (source, record) => {
    const limit = CANARY_HAND_LIMITS[source];
    expect(limit, `the source ${source} has no hand limit in canary-hand-limits.ts`).toBeDefined();
    expect(gate(source, record, limit!)).toEqual([]);
  });

  it("fails for a hand limit that is too short for the record", () => {
    // Half of the limit fails, although the live limit then has room up to two times the hand limit.
    expect(gate("cisa-kev", RECORDS["cisa-kev"]!, CANARY_HAND_LIMITS["cisa-kev"]! / 2)).toEqual([expect.stringMatching(/^cisa-kev: [1-9]\d* failures of 3\d{3} checks, the bound is 0$/)]);
  });
});

describe("replayCanary", () => {
  it("judges each age with only the ages before it, as the runtime does", () => {
    // The first 368 ages have the hand limit. After them, the live limit holds the regular late ages.
    const ages = Array.from({ length: 500 }, () => 70 * MINUTE);
    expect(replayCanary(ages, HOUR)).toEqual({ checks: 500, hand: 500, live: 368, longest: 368 });
  });

  it("still finds a long silence of a source", () => {
    const silent = [...Array.from({ length: 400 }, () => 10 * MINUTE), 70 * MINUTE, 130 * MINUTE, 190 * MINUTE];
    expect(replayCanary(silent, HOUR)).toMatchObject({ hand: 3, live: 3, longest: 3 });
  });
});

describe("the records", () => {
  it("samples the age of the newest item at each fetch", () => {
    expect(sampledAges([0, 3 * DAY, 4 * DAY], DAY)).toEqual([0, DAY, 2 * DAY, 0, 0]);
    expect(sampledAges([], DAY)).toEqual([]);
    expect(() => sampledAges([0], 0)).toThrow(RangeError);
  });

  it("come from the file of the ages of a copy, with the failures of today as the bound", () => {
    const text = JSON.stringify({ format: CANARY_AGES_FORMAT, ages: { gdelt: [20 * MINUTE, 90 * MINUTE], other: [1], ndw: [] } });
    const { records, unknown } = canaryRecords(text, CANARY_HAND_LIMITS);
    expect(records).toEqual({ gdelt: { ages: [20 * MINUTE, 90 * MINUTE], most: 1 } });
    expect(unknown).toEqual(["other"]);
    expect(parseCanaryRecords(JSON.stringify({ format: CANARY_RECORDS_FORMAT, records }))).toEqual(records);
    expect(() => parseCanaryRecords(JSON.stringify({ format: "other/1", records }))).toThrow();
  });
});
