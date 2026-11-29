import { readFileSync } from "node:fs";
import { incidents, normalize, observationId, type Observation, type Report, type SourceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";

import { recentClaims } from "./fetch.ts";
import { createRansomMap, headlineOf, subjectsOf } from "./map.ts";
import { RANSOMFEED, RANSOMLOOK, type RansomProvider } from "./providers.ts";
import type { ClaimBody } from "./claim.ts";

/** The synthetic answers (`fixtures/README.md`). */
const LOOK = readFileSync(new URL("../fixtures/ransomlook-recent-synthetic.json", import.meta.url), "utf8");
const FEED = readFileSync(new URL("../fixtures/ransomfeed-rss-complete-synthetic.xml", import.meta.url), "utf8");

const AT = Date.parse("2026-11-29T00:00:00Z");

/** This function gives the observation of a body, as the fetch gives it. */
function observationOf(provider: RansomProvider, body: string): Observation {
  const source = provider.id;
  const url = provider.feed;
  return { id: observationId({ source, contentType: "application/json", url, body }), source, fetched: AT, contentType: "application/json", body, transport: { url, status: 200, latency: 10 } };
}

/** This function maps each recent claim of one answer. */
function reportsOf(provider: RansomProvider, body: string): Report[] {
  const read = provider.read(body);
  if (!read.ok) throw new Error(read.reason);
  const map = createRansomMap(provider);
  return recentClaims(read.claims, AT).flatMap((claim) => map(observationOf(provider, JSON.stringify(claim))).reports);
}

describe("the map", () => {
  it("gives one minor report of unknown certainty for each claim, with the group in the headline", () => {
    const [report] = reportsOf(RANSOMLOOK, LOOK);
    expect(report).toMatchObject({
      source: "ransomlook-api",
      origin: "ransomware-groups",
      key: "00000000-0000-5000-8000-000000000001",
      status: "actual",
      op: "alert",
      kind: { code: "cyber.ransomware.victim" },
      severity: "minor",
      certainty: "unknown",
      response: ["monitor"],
      areas: [],
      about: [],
      sender: "RansomLook",
      headline: "Claimed by rhysida: a ransomware attack on Fabrikam Dental Group (Springfield)",
      web: "https://www.ransomlook.io/group/rhysida",
      parameters: { group: ["rhysida"], license: ["CC BY 4.0, RansomLook"] },
    });
    expect(report!.sent).toBe(Date.parse("2026-11-28T23:22:42Z"));
    expect(report!.expires).toBe(report!.sent + 7 * 86_400_000);
    expect(report!.correlation).toEqual([{ system: "ransomware-claim", id: "rhysida/fabrikam dental group springfield" }]);
  });

  it("gives the country in the headline and the parameters, and the page of the claim, for Ransomfeed", () => {
    const report = reportsOf(RANSOMFEED, FEED).find((item) => item.key === "00000000000000000000000000000003")!;
    expect(report.headline).toBe("Claimed by qilin: a ransomware attack on Tailspin Furniture (Canada)");
    expect(report.parameters).toMatchObject({ country: ["Canada"] });
    expect(report.web).toBe("https://ransomfeed.it/index.php?page=post_details&id_post=90003");
    expect(report.areas).toEqual([]);
    expect(report.about).toEqual([{ system: "domain", id: "tailspin-furniture.example", label: "Tailspin Furniture" }]);
  });

  it("gives the subject domain to a victim whose name is a domain, and none to a plain name", () => {
    const claim = (victim: string, website?: string): ClaimBody => ({ key: "k", victim, group: "g", time: "2026-11-28T00:00:00.000Z", ...(website === undefined ? {} : { website }) });
    expect(subjectsOf(claim("contoso-logistics.example"))).toEqual([{ system: "domain", id: "contoso-logistics.example", label: "contoso-logistics.example" }]);
    expect(subjectsOf(claim("Northwind Analytics"))).toEqual([]);
    expect(subjectsOf(claim("Northwind Analytics", "northwind.example"))[0]!.id).toBe("northwind.example");
    expect(headlineOf(claim("Northwind Analytics"))).toBe("Claimed by g: a ransomware attack on Northwind Analytics");
  });

  it("gives a fatal problem, not a throw, for a body that is not a claim", () => {
    const map = createRansomMap(RANSOMLOOK);
    for (const body of ["not json", "[]", '{"key":"a"}', '{"key":"a","victim":"b","group":"c","time":"never"}']) {
      const result = map(observationOf(RANSOMLOOK, body));
      expect(result.reports).toEqual([]);
      expect(result.problems[0]!.fatal).toBe(true);
    }
  });

  it("puts the claim of one victim from the two sources in one incident, with one origin", () => {
    const look = reportsOf(RANSOMLOOK, LOOK);
    const feed = reportsOf(RANSOMFEED, FEED);
    expect(look).toHaveLength(7);
    expect(feed).toHaveLength(7);
    const found = incidents(normalize({ reports: [...look, ...feed] }), AT);
    const sourcesOf = (ids: readonly string[]) => new Set(ids.map((id) => [...look, ...feed].find((report) => report.id === id)!.source as SourceId));
    const joint = found.filter((incident) => sourcesOf(incident.reports).size === 2);
    // Five victims are in the two answers: contoso-logistics, Northwind, Tailspin, Adatum and Litware.
    expect(joint).toHaveLength(5);
    expect(found).toHaveLength(14 - 5);
    for (const incident of joint) expect(incident.corroboration).toBe(1);
  });
});
