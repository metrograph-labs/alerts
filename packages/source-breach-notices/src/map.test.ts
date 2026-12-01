import { readFileSync } from "node:fs";
import { assess, incidents, normalize, observationId, type InterestGraph, type Observation, type PersonId, type PersonWatch, type Report, type SourceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";

import { recentNotices } from "./fetch.ts";
import { createNoticeMap, headlineOf } from "./map.ts";
import type { NoticeBody } from "./notice.ts";
import { CALIFORNIA, WASHINGTON, type NoticeProvider } from "./providers.ts";

/** The synthetic answers (`fixtures/README.md`). */
const CA = readFileSync(new URL("../fixtures/ca-ag-list-export-synthetic.csv", import.meta.url), "utf8");
const WA = readFileSync(new URL("../fixtures/wa-sb4j-ca4h-synthetic.json", import.meta.url), "utf8");

const AT = Date.parse("2026-11-28T12:00:00Z");

/** This function gives the observation of a body, as the fetch gives it. */
function observationOf(provider: NoticeProvider, body: string): Observation {
  const source = provider.id;
  const url = provider.feed;
  return { id: observationId({ source, contentType: "application/json", url, body }), source, fetched: AT, contentType: "application/json", body, transport: { url, status: 200, latency: 10 } };
}

/** This function maps each recent notice of one answer. */
function reportsOf(provider: NoticeProvider, body: string): Report[] {
  const read = provider.read(body);
  if (!read.ok) throw new Error(read.reason);
  const map = createNoticeMap(provider);
  return recentNotices(read.notices, AT).notices.flatMap((notice) => map(observationOf(provider, JSON.stringify(notice))).reports);
}

describe("the map", () => {
  it("gives one likely minor report for each notice, with no area and no subject", () => {
    const reports = reportsOf(WASHINGTON, WA);
    expect(reports).toHaveLength(3);
    expect(reports[0]).toMatchObject({
      source: "washington-ag-breach-data",
      origin: "washington-ag",
      key: "26301",
      status: "actual",
      op: "alert",
      kind: { code: "cyber.data-breach" },
      severity: "minor",
      urgency: "unknown",
      certainty: "likely",
      response: ["monitor"],
      sent: Date.parse("2026-11-20T00:00:00Z"),
      effective: Date.parse("2026-11-20T00:00:00Z"),
      expires: Date.parse("2026-12-20T00:00:00Z"),
      areas: [],
      about: [],
      sender: "Washington attorney general",
      headline: "Contoso Pharmacy reported a data breach to the Washington attorney general: 1,250 Washington residents affected",
      web: "https://www.atg.wa.gov/data-breach-notifications",
      parameters: {
        state: ["Washington"],
        residents: ["1250"],
        breach: ["2026-11-10", "2026-11-12"],
        cause: ["Cyberattack"],
        attack: ["Ransomware"],
        industry: ["Health"],
        license: ["No license stated, Washington State Attorney General's Office Consumer Protection Division"],
      },
    });
  });

  it("gives the state and the license of California, with no count of residents", () => {
    const reports = reportsOf(CALIFORNIA, CA);
    expect(reports.map((report) => report.headline)).toEqual([
      "Coho Winery reported a data breach to the California attorney general",
      "Contoso Pharmacy, Inc. reported a data breach to the California attorney general",
      "Fabrikam Dental Group reported a data breach to the California attorney general",
      "Northwind Analytics LLC reported a data breach to the California attorney general",
      "Tailspin Toys reported a data breach to the California attorney general",
    ]);
    expect(reports[1]!.parameters).toEqual({
      state: ["California"],
      breach: ["2026-11-10", "2026-11-11"],
      license: ["Public domain (the conditions of use of oag.ca.gov), California attorney general"],
    });
    expect(reports[1]!.web).toBe("https://oag.ca.gov/privacy/databreach/list");
  });

  it("names one resident in the singular", () => {
    const notice: NoticeBody = { key: "1", organization: "Litware Learning", reported: "2026-11-05", residents: 1 };
    expect(headlineOf(WASHINGTON, notice)).toBe("Litware Learning reported a data breach to the Washington attorney general: 1 Washington resident affected");
  });

  it("gives a stable report id for one body, and a new id for a changed body", () => {
    const map = createNoticeMap(WASHINGTON);
    const notice: NoticeBody = { key: "26301", organization: "Contoso Pharmacy", reported: "2026-11-20" };
    const first = map(observationOf(WASHINGTON, JSON.stringify(notice))).reports[0]!;
    const again = map(observationOf(WASHINGTON, JSON.stringify(notice))).reports[0]!;
    const changed = map(observationOf(WASHINGTON, JSON.stringify({ ...notice, residents: 9 }))).reports[0]!;
    expect(again.id).toBe(first.id);
    expect(changed.id).not.toBe(first.id);
    expect(changed.key).toBe(first.key);
  });

  it("does not throw, and gives a fatal problem for a body that is not a notice", () => {
    const map = createNoticeMap(CALIFORNIA);
    for (const body of ["{", "[]", "null", '{"key":"k","organization":"Contoso"}', '{"key":"k","organization":"Contoso","reported":"2026-13-01"}']) {
      const result = map(observationOf(CALIFORNIA, body));
      expect(result.reports).toEqual([]);
      expect(result.problems[0]).toMatchObject({ fatal: true });
    }
  });
});

describe("the merge", () => {
  it("puts the notices of one breach to the two states in one incident with two origins, and keeps the others apart", () => {
    const ca = reportsOf(CALIFORNIA, CA);
    const wa = reportsOf(WASHINGTON, WA);
    const all = [...ca, ...wa];
    const found = incidents(normalize({ reports: all }), AT);
    // Seven organizations have a recent notice, and Contoso Pharmacy is in the two lists.
    expect(found).toHaveLength(7);
    const sourcesOf = (ids: readonly string[]) => new Set(ids.map((id) => all.find((report) => report.id === id)!.source as SourceId));
    const joint = found.filter((incident) => sourcesOf(incident.reports).size === 2);
    expect(joint).toHaveLength(1);
    expect(joint[0]!.corroboration).toBe(2);
    expect(joint[0]!.reports.map((id) => all.find((report) => report.id === id)!.key).sort()).toEqual(["2026-11-25/contoso pharmacy inc/2026-11-10,2026-11-11", "26301"]);
  });

  it("sends an incident with no subject to a person who watches the topic cyber.data-breach", () => {
    const found = incidents(normalize({ reports: reportsOf(WASHINGTON, WA) }), AT);
    const person = "person-1" as PersonId;
    const interests: InterestGraph = {
      format: "alerts-interest/1",
      person,
      edges: [{ id: "e1", from: "topic:cyber.data-breach", to: "person", kind: "interest", weight: { value: 1, low: 1, high: 1 }, origin: "places", on: true }],
      mutes: [],
    };
    const watcher: PersonWatch = { person, places: [], rules: [], interests };
    const stranger: PersonWatch = { person, places: [], rules: [] };
    for (const incident of found) {
      expect(incident.about).toEqual([]);
      const result = assess(incident, watcher, []);
      expect(result.level).not.toBe("none");
      expect(result.reasons).toContainEqual(expect.objectContaining({ kind: "reach", reached: ["topic:cyber.data-breach"] }));
      expect(assess(incident, stranger, []).level).toBe("none");
    }
  });
});
