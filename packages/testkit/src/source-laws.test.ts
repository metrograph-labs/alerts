import { readFileSync } from "node:fs";
import { createSource, observationId, type MapResult, type Observation, type SourceDescriptor, type SourceId, type SourceProcedures } from "@mark1russell7/alerts";
import { createGdeltSource, eventBody, eventOf, keepEvent } from "@mark1russell7/alerts-source-gdelt";
import { createGtfsSource } from "@mark1russell7/alerts-source-gtfs-alerts";
import { createIemSource, rowBody } from "@mark1russell7/alerts-source-iem";
import { createIpawsSource } from "@mark1russell7/alerts-source-ipaws";
import { createNwsSource } from "@mark1russell7/alerts-source-nws-api";
import { createNwwsSource } from "@mark1russell7/alerts-source-nwws";
import fc from "fast-check";
import { HostScheduler, realClock } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { caseBodies } from "./nws.ts";
import { brokenSourceLaws, SOURCE_LAWS, type SourceLaw } from "./source-laws.ts";

const T0 = Date.UTC(2026, 3, 1, 18, 0, 0);

/** The seed of the properties: each run draws the same bodies, thus a fault in CI comes back on each machine. */
const SEED = 20261230;

/** The options of a source that makes no request: a request is a fault of a law. */
const OPTIONS = {
  pace: { scheduler: new HostScheduler(realClock, 1), now: () => T0 },
  transport: () => Promise.reject(new Error("A law of a source makes no request.")),
  userAgent: "alerts-testkit/0 (source laws)",
};

const fixture = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const observe = (source: SourceId, contentType: string, body: string): Observation => ({
  id: observationId({ source, contentType, body }),
  source,
  fetched: T0,
  contentType,
  body,
  transport: { latency: 0 },
});

/** One real source with real bodies of its fixtures. The bodies of a source with no reports are only of the garbage of the property. */
interface RealSource {
  readonly source: SourceProcedures;
  readonly contentType: string;
  readonly bodies: readonly string[];
  readonly reports: boolean;
}

const nwsFeatures = (JSON.parse(new TextDecoder().decode(caseBodies().main)) as { features: unknown[] }).features;
const iemRows = (JSON.parse(fixture("source-iem/fixtures/county-zone-20261115T1320Z.json")) as { data: unknown[] }).data;
const gdeltEvents = fixture("source-gdelt/fixtures/events-20261123200000.tsv").split("\n").flatMap((line) => eventOf(line) ?? []).filter(keepEvent);

const REAL: Readonly<Record<string, RealSource>> = {
  "nws-api": { source: createNwsSource(OPTIONS), contentType: "application/geo+json", bodies: nwsFeatures.map((feature) => JSON.stringify(feature)), reports: true },
  iem: { source: createIemSource(OPTIONS), contentType: "application/json", bodies: iemRows.map((row) => rowBody(row)), reports: true },
  gdelt: { source: createGdeltSource(OPTIONS), contentType: "application/json", bodies: gdeltEvents.map(eventBody), reports: true },
  ipaws: { source: createIpawsSource(OPTIONS), contentType: "application/xml", bodies: [fixture("format-cap/fixtures/pairs/kewx-ff-w-0108-new.ipaws.xml")], reports: true },
  "gtfs-alerts": {
    source: createGtfsSource({ ...OPTIONS, feed: { id: "mdb-1", title: "A city", url: "https://feed.example/alerts", origin: "a-city", box: { south: 0, west: 0, north: 1, east: 1 } } }),
    contentType: "application/json",
    bodies: ["{}"],
    reports: false,
  },
  nwws: { source: createNwwsSource({ account: { username: "nobody", password: "none" } }), contentType: "application/xml", bodies: ["<x/>"], reports: false },
};

/** This function gives a body with one part cut out: a cut body of a reply. */
const cutBody = (bodies: readonly string[]): fc.Arbitrary<string> =>
  fc.tuple(fc.constantFrom(...bodies), fc.nat(), fc.nat({ max: 200 })).map(([body, at, length]) => {
    const from = at % (body.length + 1);
    return body.slice(0, from) + body.slice(from + length);
  });

describe("the laws of a source", () => {
  it.each(Object.entries(REAL))("holds for the real bodies of %s", (_name, { source, contentType, bodies, reports }) => {
    const observations = bodies.map((body) => observe(source.describe().id, contentType, body));
    expect(brokenSourceLaws(source, observations)).toEqual([]);
    // The laws of the reports have reports to read.
    if (reports) expect(observations.flatMap((observation) => source.map({ observation }).reports).length).toBeGreaterThan(0);
  });

  it.each(Object.entries(REAL))("holds for a cut body, a wrong type and garbage in %s", (_name, { source, contentType, bodies }) => {
    fc.assert(
      fc.property(fc.array(fc.oneof(cutBody(bodies), fc.json(), fc.string()), { maxLength: 3 }), (garbage) => {
        expect(brokenSourceLaws(source, garbage.map((body) => observe(source.describe().id, contentType, body)))).toEqual([]);
      }),
      { numRuns: 60, seed: SEED },
    );
  });
});

const DESCRIPTOR = REAL["iem"]!.source.describe() satisfies SourceDescriptor;
const EMPTY: MapResult = { reports: [], problems: [] };
const observations = [observe(DESCRIPTOR.id, "text/plain", "one"), observe(DESCRIPTOR.id, "text/plain", "two")];

/** The one factory with any map function: a map that throws any value still gives a source that keeps the laws. */
describe("the laws of the one factory", () => {
  it("holds for a map that throws any value", () => {
    fc.assert(
      fc.property(fc.anything({ withNullPrototype: true, withBigInt: true }), (thrown) => {
        const source = createSource({
          descriptor: DESCRIPTOR,
          fetch: () => Promise.reject(new Error("no request")),
          map: () => {
            throw thrown;
          },
        });
        expect(brokenSourceLaws(source, observations)).toEqual([]);
        const { reports, problems } = source.map({ observation: observations[0]! });
        expect([reports.length, problems.map((problem) => problem.fatal)]).toEqual([0, [true]]);
      }),
      { seed: SEED },
    );
  });

  // Each law finds its fault: a source that a hand wrote with no factory breaks it.
  const hand = (parts: Partial<SourceProcedures>): SourceProcedures => ({ describe: () => DESCRIPTOR, fetch: () => Promise.reject(new Error("no request")), map: () => EMPTY, ...parts });
  const report = REAL["iem"]!.source.map({ observation: observe(DESCRIPTOR.id, "application/json", REAL["iem"]!.bodies[0]!) }).reports[0]!;
  let count = 0;
  const FAULTS: Readonly<Record<SourceLaw, SourceProcedures>> = {
    "describe-constant": hand({ describe: () => ({ ...DESCRIPTOR, title: `${(count += 1)}` }) }),
    "map-total": hand({ map: ({ observation }) => JSON.parse(observation.body) as MapResult }),
    "map-repeats": hand({ map: () => ({ reports: [], problems: [{ path: "", message: `${(count += 1)}`, fatal: false }] }) }),
    "map-keeps-input": hand({
      map: ({ observation }) => {
        (observation as { body: string }).body = "";
        return EMPTY;
      },
    }),
    "report-names-source": hand({ map: () => ({ reports: [report], problems: [] }) }),
    "check-total": hand({
      check: ({ observations: seen }) => {
        if (seen.length === 0) throw new Error("the list is empty");
        return undefined;
      },
    }),
  };

  it("has a fault for each law", () => {
    expect(brokenSourceLaws(hand({}), observations)).toEqual([]);
    expect(Object.keys(FAULTS)).toEqual(Object.keys(SOURCE_LAWS));
  });

  it.each(Object.entries(FAULTS))("finds a source that breaks %s", (law, source) => {
    expect(brokenSourceLaws(source, observations).map((broken) => broken.law)).toEqual([law]);
  });
});
