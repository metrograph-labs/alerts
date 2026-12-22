import { readFileSync } from "node:fs";

import type { FetchOutcome, Observation, SourceProcedures } from "@mark1russell7/alerts";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";

import { createFedSource, FED_DESCRIPTOR, mapObservation, releaseType } from "./index.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}.xml`, import.meta.url), "utf8");
const MONETARY = fixture("press_monetary");
const ENFORCEMENT = fixture("press_enforcement");

type Reply = { readonly status: number; readonly headers?: Record<string, string>; readonly body?: string };

/** This function makes a source whose transport gives the replies in order, and records the URL and the headers of each request. */
function sourceWith(...replies: Reply[]) {
  const sent: { readonly url: string; readonly headers: Readonly<Record<string, string>> }[] = [];
  const clock = { now: () => NOW, sleep: async () => {} };
  const source = createFedSource({
    pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
    transport: async (request) => {
      sent.push({ url: request.url, headers: { ...request.headers } });
      const reply = replies.shift();
      if (reply === undefined) throw new Error("no more replies");
      return { status: reply.status, statusText: "", headers: reply.headers ?? {}, body: reply.body ?? "" };
    },
    userAgent: "alerts-tests",
    minIntervalMs: 0,
  });
  return { source, sent };
}

const read = (source: SourceProcedures): Promise<FetchOutcome> => Promise.resolve(source.fetch({ watch: { places: [] } }));
const observations = (outcome: FetchOutcome): readonly Observation[] => (outcome.ok ? outcome.observations : []);

describe("the type of a release", () => {
  it.each([
    ["press_monetary", "Federal Reserve issues FOMC statement", "statement"],
    ["press_monetary", "Federal Reserve Board and Federal Open Market Committee release economic projections from the June 16-17 FOMC meeting", "projections"],
    ["press_monetary", "Minutes of the Federal Open Market Committee, October 27-28, 2026", "minutes"],
    ["press_monetary", "Federal Open Market Committee announces its tentative meeting schedule for 2028", "fomc"],
    ["press_monetary", "Minutes of the Board's discount rate meetings", undefined],
    ["press_enforcement", "Federal Reserve Board issues enforcement action with Sample Bank", "enforcement"],
    ["press_enforcement", "Federal Reserve Board announces termination of enforcement action with Sample Bank", "termination"],
  ] as const)("in %s of %s is %s", (feed, title, type) => {
    expect(releaseType(feed, title)).toBe(type);
  });
});

describe("the fetch", () => {
  it("reads the two feeds and gives the releases of the last 7 days", async () => {
    const { source, sent } = sourceWith({ status: 200, body: MONETARY }, { status: 200, body: ENFORCEMENT });
    const outcome = await read(source);
    expect(sent.map(({ url }) => url)).toEqual(["https://www.federalreserve.gov/feeds/press_monetary.xml", "https://www.federalreserve.gov/feeds/press_enforcement.xml"]);
    expect(outcome).toMatchObject({ ok: true, complete: true });
    expect(observations(outcome)).toHaveLength(5);
  });

  it("gives the releases again after a 304 answer, with the same ids", async () => {
    const headers = { etag: '"a"' };
    const { source, sent } = sourceWith({ status: 200, headers, body: MONETARY }, { status: 200, headers, body: ENFORCEMENT }, { status: 304 }, { status: 304 });
    const first = await read(source);
    const second = await read(source);
    expect(sent[2]?.headers["if-none-match"]).toBe('"a"');
    expect(observations(second).map(({ id }) => id)).toEqual(observations(first).map(({ id }) => id));
  });

  it("keeps the releases of one feed when the other feed fails, and is then not complete", async () => {
    const outcome = await read(sourceWith({ status: 503 }, { status: 200, body: ENFORCEMENT }).source);
    expect(outcome).toMatchObject({ ok: true, complete: false });
    expect(observations(outcome)).toHaveLength(2);
  });

  it("fails when no feed answers with releases", async () => {
    const empty = MONETARY.replace(/<item>[\s\S]*<\/item>/, "");
    expect(await read(sourceWith({ status: 200, body: empty }, { status: 503 }).source)).toMatchObject({ ok: false, failure: { kind: "server" } });
    expect(await read(sourceWith({ status: 200, body: MONETARY.slice(0, 700) }, { status: 503 }).source)).toMatchObject({ ok: false, failure: { kind: "network" } });
  });
});

describe("the map", () => {
  it("gives one report for each release of the FOMC and each enforcement action", async () => {
    const { source } = sourceWith({ status: 200, body: MONETARY }, { status: 200, body: ENFORCEMENT });
    const results = observations(await read(source)).map(mapObservation);
    expect(results.flatMap(({ reports }) => reports.map((report) => [report.kind.code, report.parameters["release"]?.[0], report.severity]))).toEqual([
      ["market.release.fomc", "projections", "minor"],
      ["market.release.fomc", "statement", "minor"],
      ["civic.economy.enforcement", "termination", "minor"],
      ["civic.economy.enforcement", "enforcement", "minor"],
    ]);
    expect(results[0]).toMatchObject({ reports: [], problems: [{ fatal: false, skipped: true }] });
    const kinds = new Set(results.flatMap(({ reports }) => reports.map((report) => report.kind.code)));
    expect([...kinds].sort()).toEqual([...FED_DESCRIPTOR.kinds].sort());
    expect(results[2]?.reports[0]).toMatchObject({
      key: "https://www.federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm",
      headline: "Federal Reserve issues FOMC statement",
      sent: Date.parse("2026-12-16T19:00:00Z"),
      urgency: "immediate",
    });
    expect(results[2]?.reports[0]).not.toHaveProperty("description");
    expect(results.at(-1)?.reports[0]?.description).toBe("The Board issues a consent prohibition & a fine.");
  });

  it("does not throw for a body that is not a release", async () => {
    const [first] = observations(await read(sourceWith({ status: 200, body: MONETARY }, { status: 503 }).source)) as readonly [Observation, ...Observation[]];
    for (const body of ["", "[]", "null", "{}", '{"feed":"other","key":"a","title":"b","time":"2026-12-16T19:00:00Z"}']) expect(mapObservation({ ...first, body }).problems[0]?.fatal).toBe(true);
  });
});
