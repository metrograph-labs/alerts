import { wilson, Z95 } from "@mark1russell7/rigor-statistics";
import { describe, expect, it } from "vitest";
import {
  CHANCES_READ_SCHEMA,
  chancesRead,
  chancesReadText,
  fetchTryOf,
  hourChance,
  joinedParts,
  localDate,
  MIN_SOURCE_FETCHES,
  measuredChance,
  programPart,
  providerPart,
  sourceCounts,
  sourcePart,
} from "./chances-read.ts";
import { HOUR_MS, measureSite, type TimeWindow } from "./placement-chances.ts";

const FROM = Date.parse("2026-11-01T00:00:00.000Z");
const window: TimeWindow = { from: FROM, to: FROM + 48 * HOUR_MS };

describe("measuredChance", () => {
  it("gives the low end of the 95% Wilson interval and the mean", () => {
    const chance = measuredChance({ part: "source:nws", successes: 95, trials: 100, unit: "fetch", window, method: "fetch-gaps", source: "test" });
    expect(chance.works).toBeCloseTo(wilson(95, 100, Z95).low, 12);
    expect(chance.mean).toBe(0.95);
    expect(chance.from).toBe("2026-11-01T00:00:00.000Z");
    expect(chance.to).toBe("2026-11-03T00:00:00.000Z");
  });

  it("refuses counts that are not whole, or out of range", () => {
    const base = { part: "p", unit: "fetch", window, method: "fetch-gaps", source: "test" } as const;
    expect(() => measuredChance({ ...base, successes: 0, trials: 0 })).toThrow(RangeError);
    expect(() => measuredChance({ ...base, successes: 3, trials: 2 })).toThrow(RangeError);
    expect(() => measuredChance({ ...base, successes: 1.5, trials: 2 })).toThrow(RangeError);
  });
});

describe("hourChance", () => {
  it("counts each hour of a site measure as one trial, and each hour that was not down as a success", () => {
    // A fetch each minute for 48 hours, with a gap of 30 minutes in the 10th hour.
    const times: number[] = [];
    for (let time = FROM; time <= window.to; time += 60_000) if (time < FROM + 9 * HOUR_MS || time > FROM + 9.5 * HOUR_MS) times.push(time);
    const site = measureSite("home", times, window.to, undefined, window);
    if (!site.ok) throw new Error(site.reason);
    const chance = hourChance(programPart("home"), "fetch-gaps", site.measure, "test");
    expect(chance).toMatchObject({ part: "program-home", successes: 47, trials: 48, unit: "hour", method: "fetch-gaps" });
    expect(chance.works).toBeCloseTo(wilson(47, 48, Z95).low, 12);
  });
});

describe("fetchTryOf and sourceCounts", () => {
  it("reads a fetch body, and gives undefined for a bad body", () => {
    expect(fetchTryOf(JSON.stringify({ type: "fetch", record: { source: "nws", at: "2026-11-01T00:00:00.000Z" } }))).toEqual({ source: "nws", at: FROM, failed: false });
    expect(fetchTryOf(JSON.stringify({ type: "fetch", record: { source: "nws", at: "2026-11-01T00:00:00.000Z", failure: { kind: "network" } } }))?.failed).toBe(true);
    expect(fetchTryOf("{")).toBeUndefined();
    expect(fetchTryOf(JSON.stringify({ record: { at: "2026-11-01T00:00:00.000Z" } }))).toBeUndefined();
  });

  it("counts only the fetches in the window, and drops a source with few fetches", () => {
    const fetches = [
      ...Array.from({ length: MIN_SOURCE_FETCHES }, (_, index) => ({ source: "usgs", at: FROM + index * HOUR_MS, failed: index === 0 })),
      ...Array.from({ length: MIN_SOURCE_FETCHES - 1 }, (_, index) => ({ source: "few", at: FROM + index * HOUR_MS, failed: false })),
      { source: "usgs", at: FROM - 1, failed: true },
    ];
    expect(sourceCounts(fetches, window)).toEqual([{ source: "usgs", successes: MIN_SOURCE_FETCHES - 1, trials: MIN_SOURCE_FETCHES }]);
  });
});

describe("chancesRead", () => {
  const record = (part: string, successes = 9) => measuredChance({ part, successes, trials: 10, unit: "fetch", window, method: "fetch-gaps", source: "test" });

  it("keeps the parts of the joined stack, one record each, in the order of the kinds of parts", () => {
    const parts = new Set([sourcePart("nws"), providerPart("twilio"), programPart("cloud"), "region:cloud", programPart("home")]);
    const { read, unknown } = chancesRead({
      date: "2026-11-03",
      reader: "alerts-runtime",
      parts,
      chances: [record("region:cloud"), record(sourcePart("nws")), record(sourcePart("gone")), record(providerPart("twilio")), record(programPart("home"), 8), record(programPart("home"), 1)],
    });
    expect(read.schema).toBe(CHANCES_READ_SCHEMA);
    expect(read.chances.map((chance) => chance.part)).toEqual(["program-home", "provider:twilio", "source:nws", "region:cloud"]);
    expect(read.chances[0]?.successes).toBe(8);
    expect(unknown).toEqual(["source:gone"]);
  });

  it("keeps each record when the input gives no parts", () => {
    const { read, unknown } = chancesRead({ date: "2026-11-03", reader: "alerts-runtime", chances: [record(sourcePart("gone")), record(programPart("home"))] });
    expect(read.chances.map((chance) => chance.part)).toEqual(["program-home", "source:gone"]);
    expect(unknown).toEqual([]);
    expect(chancesReadText(read).endsWith("}\n")).toBe(true);
    expect(JSON.parse(chancesReadText(read))).toEqual(read);
  });
});

describe("localDate", () => {
  it("gives the date of a time in the time zone of the process", () => {
    const time = new Date(2026, 11, 2, 23, 30).getTime();
    expect(localDate(time)).toBe("2026-12-02");
    expect(localDate(new Date(2026, 0, 5, 0, 1).getTime())).toBe("2026-01-05");
  });
});

describe("joinedParts", () => {
  it("gives the ids of the parts, and undefined for a text that is not a stack", () => {
    expect(joinedParts(JSON.stringify({ parts: [{ id: "program-home" }, { name: "no id" }, { id: "source:nws" }] }))).toEqual(new Set(["program-home", "source:nws"]));
    expect(joinedParts("[]")).toBeUndefined();
    expect(joinedParts("not json")).toBeUndefined();
  });
});
