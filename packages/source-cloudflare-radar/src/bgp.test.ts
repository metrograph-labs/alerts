import { readFileSync } from "node:fs";
import type { Observation, SourceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { hijackIsLive, leakIsLive, mapHijack, mapLeak, PREFIX_LIMIT, routeBody, utcOf } from "./bgp.ts";
import { HIJACKS_SOURCE, LEAKS_SOURCE } from "./feed.ts";
import { readRecords } from "./fetch.ts";

/** The synthetic answers (`fixtures/README.md`). */
const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
const HIJACKS = fixture("bgp-hijacks-synthetic.json");
const LEAKS = fixture("bgp-leaks-synthetic.json");
const NOW = Date.parse("2026-12-22T10:05:00Z");

const observationOf = (source: SourceId, body: string): Observation => ({ id: "o1" as never, source, fetched: NOW, contentType: "application/json", body, transport: { latency: 0 } });

describe("utcOf", () => {
  it("reads a time with no time zone in UTC, and keeps the zone of a time that has one", () => {
    expect(utcOf({ t: "2026-12-22T09:01:55.952" }, "t")).toBe(Date.parse("2026-12-22T09:01:55.952Z"));
    expect(utcOf({ t: "2026-12-22T09:01:55" }, "t")).toBe(Date.parse("2026-12-22T09:01:55Z"));
    expect(utcOf({ t: "2026-12-22T09:01:55+02:00" }, "t")).toBe(Date.parse("2026-12-22T07:01:55Z"));
    expect(utcOf({ t: "yesterday" }, "t")).toBeUndefined();
    expect(utcOf({}, "t")).toBeUndefined();
  });
});

describe("the live events", () => {
  it("keep a hijack that goes on or that had a message in the last hour, and drop a stale hijack", () => {
    expect(hijackIsLive({ on_going_count: 1, max_hijack_ts: "2026-12-20T00:00:00" }, NOW)).toBe(true);
    expect(hijackIsLive({ on_going_count: 0, max_hijack_ts: "2026-12-22T09:30:00" }, NOW)).toBe(true);
    expect(hijackIsLive({ on_going_count: 0, max_hijack_ts: "2026-12-22T08:00:00" }, NOW)).toBe(false);
    expect(hijackIsLive({ on_going_count: 1, is_stale: true }, NOW)).toBe(false);
  });

  it("keep a leak that is not finished or that had a message in the last hour", () => {
    expect(leakIsLive({ finished: false, max_ts: "2026-12-20T00:00:00" }, NOW)).toBe(true);
    expect(leakIsLive({ finished: true, max_ts: "2026-12-22T09:30:00" }, NOW)).toBe(true);
    expect(leakIsLive({ finished: true, max_ts: "2026-12-22T08:00:00" }, NOW)).toBe(false);
  });
});

describe("the bodies of the route events", () => {
  it("hold the names of only the networks of the event", () => {
    const body = JSON.parse(routeBody({ id: 1, hijacker_asn: 64512, victim_asns: [64513] }, { asn_info: [{ asn: 64512, org_name: "A" }, { asn: 64513, org_name: "B" }, { asn: 64999, org_name: "C" }] })) as { asn_info: { asn: number }[] };
    expect(body.asn_info.map((each) => each.asn)).toEqual([64512, 64513]);
  });

  it("are one body for each live event of the answer", () => {
    const hijacks = readRecords("hijacks", HIJACKS, NOW)!;
    expect(hijacks.complete).toBe(true);
    expect(hijacks.bodies.map((body) => (JSON.parse(body) as { id: number }).id)).toEqual([9001]);
    const leaks = readRecords("leaks", LEAKS, NOW)!;
    expect(leaks.bodies.map((body) => (JSON.parse(body) as { id: number }).id)).toEqual([7001, 7003]);
  });
});

describe("mapHijack", () => {
  it("gives one report of the kind of a route event, with the victim first and no area", () => {
    const body = readRecords("hijacks", HIJACKS, NOW)!.bodies[0]!;
    const result = mapHijack(observationOf(HIJACKS_SOURCE, body));
    expect(result.problems).toEqual([]);
    expect(result.reports).toHaveLength(1);
    expect(result.reports[0]).toMatchObject({
      source: "cloudflare-radar-hijacks",
      key: "9001",
      kind: { code: "infra.internet.bgp" },
      severity: "moderate",
      certainty: "likely",
      sent: Date.parse("2026-12-22T09:01:55.952Z"),
      areas: [],
      about: [
        { system: "asn", id: "64513", label: "Example Bank (AS64513)" },
        { system: "asn", id: "64512", label: "Example Transit (AS64512)" },
      ],
      headline: "Cloudflare Radar: a possible route hijack: Example Transit (AS64512) announces addresses of Example Bank (AS64513)",
      parameters: { confidence: ["9"], prefix: ["192.0.2.0/24"], prefixes: ["1"], tag: ["irr_new_origin_invalid", "rpki_new_origin_invalid"] },
    });
  });

  it("limits the prefixes of a report and keeps their count", () => {
    const prefixes = Array.from({ length: 50 }, (_, index) => `198.51.100.${index}/32`);
    const [report] = mapHijack(observationOf(HIJACKS_SOURCE, JSON.stringify({ id: 1, hijacker_asn: 64512, min_hijack_ts: "2026-12-22T09:00:00", prefixes }))).reports;
    expect(report!.parameters!["prefix"]).toHaveLength(PREFIX_LIMIT);
    expect(report!.parameters!["prefixes"]).toEqual(["50"]);
  });

  it("gives a fatal problem and no report for a hijack with no start, no network or a different form", () => {
    for (const body of ['{"id":1,"hijacker_asn":64512}', '{"id":1,"min_hijack_ts":"2026-12-22T09:00:00"}', "{", "[]"]) {
      const result = mapHijack(observationOf(HIJACKS_SOURCE, body));
      expect(result.reports, body).toEqual([]);
      expect(result.problems.some((problem) => problem.fatal), body).toBe(true);
    }
  });
});

describe("mapLeak", () => {
  it("gives a minor report for a small leak and a moderate report for a large leak", () => {
    const reports = readRecords("leaks", LEAKS, NOW)!.bodies.flatMap((body) => mapLeak(observationOf(LEAKS_SOURCE, body)).reports);
    expect(reports.map((report) => [report.key, report.severity, report.certainty])).toEqual([["7001", "minor", "possible"], ["7003", "moderate", "possible"]]);
    expect(reports[0]!.about!.map((subject) => subject.id)).toEqual(["64512", "64514", "64515"]);
    expect(reports[0]!.headline).toBe("Cloudflare Radar: a possible route leak: Example Transit (AS64512), 4 prefixes");
    expect(reports[0]!.parameters).toMatchObject({ path: ["64514", "64512", "64515"], origins: ["2"] });
  });

  it("gives a fatal problem for a leak with no network", () => {
    const result = mapLeak(observationOf(LEAKS_SOURCE, '{"id":1,"min_ts":"2026-12-22T09:00:00"}'));
    expect(result.reports).toEqual([]);
    expect(result.problems[0]).toMatchObject({ path: "leak_asn", fatal: true });
  });
});
