import { readFileSync } from "node:fs";
import type { Observation } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { DNS_SOURCE } from "./feed.ts";
import { readRecords } from "./fetch.ts";
import { burstOf, HOUR, mapSeries, SERIES_SAMPLES, SERIES_STALE, seriesBody, type HourValue, type SeriesBody } from "./series.ts";

/** The synthetic answers (`fixtures/README.md`). */
const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
const ATTACKS = fixture("attacks-l7-synthetic.json");
const DNS = fixture("dns-synthetic.json");
const NOW = Date.parse("2026-12-22T10:20:00Z");
const RULE = { ratio: 3, rise: 0 };

const observationOf = (body: string, fetched = NOW): Observation => ({ id: "o1" as never, source: DNS_SOURCE, fetched, contentType: "application/json", body, transport: { latency: 0 } });
const hoursOf = (values: readonly number[]): HourValue[] => values.map((value, index) => ({ at: index * HOUR, value }));
const flat = (count: number, value = 1): number[] => Array.from({ length: count }, () => value);
const bodyOf = (list: "attacks-l7" | "dns", answer: string): string => readRecords(list, answer, NOW)!.bodies[0]!;
const change = (body: string, more: Partial<SeriesBody>): string => JSON.stringify({ ...(JSON.parse(body) as SeriesBody), ...more });

describe("burstOf", () => {
  it("gives the run of high hours that holds the last hour", () => {
    expect(burstOf(hoursOf([...flat(100), 3, 5, 4]), RULE)).toEqual({ kind: "burst", burst: { start: 100 * HOUR, normal: 1, peak: 5, hours: 3 } });
  });

  it("gives normal when the last hour is not high: an earlier burst is over", () => {
    expect(burstOf(hoursOf([...flat(100), 9, 9, 1]), RULE)).toEqual({ kind: "normal" });
  });

  it("does not join two runs across an absent hour", () => {
    const hours = hoursOf([...flat(100), 5, 5, 5]).filter((hour) => hour.at !== 101 * HOUR);
    expect(burstOf(hours, RULE)).toMatchObject({ burst: { start: 102 * HOUR, hours: 1 } });
  });

  it("gives no read for too few hours and for a normal level of 0", () => {
    expect(burstOf(hoursOf(flat(SERIES_SAMPLES - 1)), RULE)).toEqual({ kind: "no-read" });
    expect(burstOf(hoursOf([...flat(100, 0), 5]), RULE)).toEqual({ kind: "no-read" });
  });

  it("asks for the smallest rise as well as the ratio", () => {
    expect(burstOf(hoursOf([...flat(100, 0.1), 0.5]), { ratio: 2, rise: 2 })).toEqual({ kind: "normal" });
  });
});

describe("seriesBody", () => {
  it("keeps only the values that the map reads", () => {
    const body = JSON.parse(bodyOf("dns", DNS)) as SeriesBody;
    expect(Object.keys(body)).toEqual(["normalization", "end", "timestamps", "values"]);
    expect(body.values.at(-2)).toBe("16.000000");
    expect(bodyOf("dns", DNS)).not.toContain("NXDOMAIN");
  });

  it("gives undefined for an answer with no such series", () => {
    expect(seriesBody({}, "values")).toBeUndefined();
    expect(readRecords("dns", ATTACKS, NOW)).toBeUndefined();
  });
});

describe("mapSeries", () => {
  it("gives one report for the live burst of the attacks, and does not use the hour that is not whole", () => {
    const result = mapSeries("attacks-l7")(observationOf(bodyOf("attacks-l7", ATTACKS)));
    expect(result.problems).toEqual([]);
    expect(result.reports).toHaveLength(1);
    expect(result.reports[0]).toMatchObject({
      source: "cloudflare-radar-attacks-l7",
      key: "attacks-l7/2026-12-22T07:00:00.000Z",
      kind: { code: "cyber.ddos" },
      severity: "minor",
      certainty: "likely",
      sent: Date.parse("2026-12-22T07:00:00Z"),
      areas: [],
      about: [],
      correlation: [{ system: "cloudflare-radar-attacks-l7", id: "2026-12-22" }],
      parameters: { hours: ["3"], normalization: ["MIN0_MAX"] },
    });
    expect(Number(result.reports[0]!.parameters!["ratio"]![0])).toBeCloseTo(5.5, 0);
  });

  it("gives one moderate report for a large rise of the DNS failures", () => {
    const [report] = mapSeries("dns")(observationOf(bodyOf("dns", DNS))).reports;
    expect(report).toMatchObject({ kind: { code: "infra.internet.dns-cdn" }, severity: "moderate", key: "dns/2026-12-22T09:00:00.000Z" });
  });

  it("gives no report for a normal series", () => {
    const body = JSON.parse(bodyOf("dns", DNS)) as SeriesBody;
    expect(mapSeries("dns")(observationOf(change(bodyOf("dns", DNS), { values: body.values.map(() => "2") })))).toEqual({ reports: [], problems: [] });
  });

  it("gives a problem and no report for a normalization with no ratios, an old series and a different form", () => {
    const body = bodyOf("attacks-l7", ATTACKS);
    const scaled = mapSeries("attacks-l7")(observationOf(change(body, { normalization: "MIN_MAX" })));
    expect(scaled).toMatchObject({ reports: [], problems: [{ path: "normalization", fatal: true }] });
    const old = mapSeries("attacks-l7")(observationOf(body, NOW + SERIES_STALE + HOUR));
    expect(old).toMatchObject({ reports: [], problems: [{ path: "end" }] });
    for (const bad of ["{", "[]", "{}"]) expect(mapSeries("dns")(observationOf(bad)).problems[0]!.fatal, bad).toBe(true);
  });

  it("does not use an hour with a bad value, and tells of it", () => {
    const body = JSON.parse(bodyOf("dns", DNS)) as SeriesBody;
    const values = body.values.map((value, index) => (index === 5 ? "none" : value));
    const result = mapSeries("dns")(observationOf(change(bodyOf("dns", DNS), { values })));
    expect(result.reports).toHaveLength(1);
    expect(result.problems.map((problem) => problem.path)).toEqual(["values[5]"]);
  });
});
