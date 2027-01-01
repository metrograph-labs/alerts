import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChannelId } from "@mark1russell7/alerts";
import { VM_PRODUCTS, type PastIncident } from "@mark1russell7/alerts-source-gcp";
import { AZURE_SOURCE, PLAN_PROVIDERS } from "@mark1russell7/market-sources";
import { openDatabase } from "@mark1russell7/sqlite";
import type { HistoryIncident, HistoryRead } from "@mark1russell7/alerts-source-statuspage";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import {
  AZURE_PAGE_LIMIT,
  awsHistory,
  azureHistory,
  codePlace,
  DAY_MS,
  DIGITALOCEAN_HOST_GROUPS,
  downShare,
  downSpans,
  downTime,
  estimated,
  estimatedBase,
  feedOf,
  FETCH_GAP_MS,
  fetchGapTime,
  googleHistory,
  groupPlace,
  historyWindow,
  inLogWindow,
  HISTORY_GAPS,
  HISTORY_SOURCES,
  HOUR_MS,
  isDown,
  locationPlace,
  measureBase,
  measureBaseCalls,
  measureChannel,
  measurePart,
  measureProvider,
  measureSite,
  oracleHistory,
  oraclePlace,
  oracleStopsHost,
  readChannelCalls,
  readFetchTimes,
  readLogEnd,
  readLogStart,
  readPageHistory,
  withMeasures,
  type CallRead,
  type ChanceMeasure,
  type HistorySource,
} from "./placement-chances.ts";
import { callsEvent } from "./events.ts";
import { siteFragment, type PartChance, type PlacementBase, type PlacementChances, type StatusRef } from "./placement.ts";

// Each incident is made up: neutral names, made-up places and times. No text of a real page.
const NOW = Date.parse("2026-03-01T00:00:00.000Z");
const at = (text: string): number => Date.parse(text);
const SOURCE: HistorySource = { provider: "provider-a", host: "status.provider-a.test", kind: "statuspage", placeOf: codePlace };

function incident(id: string, impact: string, start: string, end: string | undefined, components: readonly string[], scheduled = false): HistoryIncident {
  return { id, impact, start: at(start), end: end === undefined ? undefined : at(end), updated: end === undefined ? at(start) : at(end), scheduled, components };
}

const INCIDENTS: readonly HistoryIncident[] = [
  incident("p1", "major", "2026-01-10T00:00:00Z", "2026-01-10T03:00:00Z", ["Control API"]),
  incident("p2", "critical", "2026-01-10T02:00:00Z", "2026-01-10T04:30:00Z", []),
  incident("r1", "critical", "2026-02-01T00:00:00Z", "2026-02-01T02:00:00Z", ["XX-East (Town A)"]),
  incident("r2", "major", "2026-02-01T01:00:00Z", "2026-02-01T03:00:00Z", ["XX-East (Town A)", "XX-West (Town B)"]),
  incident("m1", "major", "2026-02-05T00:00:00Z", "2026-02-05T08:00:00Z", ["XX-East (Town A)"], true),
  incident("n1", "minor", "2026-02-06T00:00:00Z", "2026-02-06T10:00:00Z", ["XX-West (Town B)"]),
  incident("k1", "major", "2026-02-07T00:00:00Z", "2026-02-07T05:00:00Z", ["XX-East (Town A) Kubernetes"]),
  incident("o1", "major", "2026-02-28T22:00:00Z", undefined, ["XX-South (Town C)"]),
  incident("old", "critical", "2025-12-01T00:00:00Z", "2025-12-02T00:00:00Z", ["Control API"]),
];

const COMPONENTS = ["XX-East (Town A)", "XX-West (Town B)", "XX-South (Town C)", "XX-North (Town D)", "Control API", "XX-East (Town A) Kubernetes"];

const READ: HistoryRead = { incidents: INCIDENTS, listed: INCIDENTS.length, skipped: 0 };

/**
 * The ends of the 95% Wilson interval of k down hours of 1440 hours. The values come from the formula of Wilson (1927),
 * computed one time outside of this repository. Thus the gate does not trust the code that it checks.
 */
const WILSON_OF_1440: Readonly<Record<number, readonly [number, number]>> = {
  0: [0, 0.002660582155],
  2: [0.0003809660951, 0.005050003332],
  3: [0.0007087687276, 0.006107394336],
  5: [0.001484009914, 0.008102540421],
};

describe("codePlace", () => {
  it("reads a region, a product of a region and a component of no region", () => {
    expect(codePlace("XX-East (Town A)")).toEqual({ kind: "region", region: "xx-east" });
    expect(codePlace("XX-AAA-2 (Town B 2)")).toEqual({ kind: "region", region: "xx-aaa-2" });
    expect(codePlace("XX-East (Town A) Kubernetes")).toEqual({ kind: "product" });
    expect(codePlace("Control API")).toEqual({ kind: "global" });
  });
});

describe("the method of the down share", () => {
  it("counts only the major and critical impacts that are not scheduled", () => {
    expect(INCIDENTS.filter(isDown).map((each) => each.id)).toEqual(["p1", "p2", "r1", "r2", "k1", "o1", "old"]);
  });

  it("counts the overlap of two incidents one time, cuts each incident to the window, and runs an open incident to the end", () => {
    const window = { from: NOW - 60 * DAY_MS, to: NOW };
    expect(downTime(INCIDENTS.filter((each) => each.id === "p1" || each.id === "p2"), window)).toBe(4.5 * HOUR_MS);
    expect(downTime(INCIDENTS.filter((each) => each.id === "o1"), window)).toBe(2 * HOUR_MS);
    expect(downTime(INCIDENTS.filter((each) => each.id === "old"), window)).toBe(0);
    expect(downTime([], window)).toBe(0);
  });

  it("merges the down spans of incidents that overlap, and their sum is the down time", () => {
    const window = { from: NOW - 60 * DAY_MS, to: NOW };
    const both = INCIDENTS.filter((each) => each.id === "p1" || each.id === "p2");
    const spans = downSpans(both, window);
    expect(spans).toHaveLength(1);
    expect(spans.reduce((total, span) => total + span.to - span.from, 0)).toBe(downTime(both, window));
    expect(downSpans([], window)).toEqual([]);
  });

  it("counts a part of an hour as a whole hour, and refuses a window with no whole hour", () => {
    const window = { from: 0, to: 10 * HOUR_MS };
    expect(downShare(1, window)).toMatchObject({ hours: 10, downHours: 1, share: 0.1 });
    expect(() => downShare(0, { from: 0, to: HOUR_MS - 1 })).toThrow(RangeError);
  });
});

describe("the gate of the measured chances", () => {
  const measured = measureProvider(SOURCE, { read: READ, components: COMPONENTS }, NOW, 60);
  if (!measured.ok) throw new Error(measured.reason);
  const byId = new Map(measured.measures.map((measure) => [measure.input.id, measure]));

  it("gives one input for the provider and one for each region of the page", () => {
    expect([...byId.keys()]).toEqual([
      "provider:provider-a",
      "region:provider-a/xx-east",
      "region:provider-a/xx-north",
      "region:provider-a/xx-south",
      "region:provider-a/xx-west",
    ]);
  });

  it("gives the down hours of each fragment over the 1440 hours of the window", () => {
    const hours = Object.fromEntries([...byId].map(([id, measure]) => [id, [measure.down.downHours, measure.down.hours]]));
    expect(hours).toEqual({
      "provider:provider-a": [5, 1440],
      "region:provider-a/xx-east": [3, 1440],
      "region:provider-a/xx-north": [0, 1440],
      "region:provider-a/xx-south": [2, 1440],
      "region:provider-a/xx-west": [2, 1440],
    });
  });

  it("gives the 95% Wilson interval of each down share, and the low end of the chance that the part works", () => {
    for (const measure of byId.values()) {
      const [low, high] = WILSON_OF_1440[measure.down.downHours]!;
      expect(measure.down.share).toBe(measure.down.downHours / measure.down.hours);
      expect(measure.down.interval.low).toBeCloseTo(low, 11);
      expect(measure.down.interval.high).toBeCloseTo(high, 11);
      expect(measure.input.works).toBeCloseTo(1 - high, 11);
      expect(measure.input.kind).toBe("measured");
      expect(measure.input.source).toContain("status.provider-a.test/api/v2/incidents.json from 2025-12-31 to 2026-03-01 (60 days)");
    }
    expect(byId.get("region:provider-a/xx-north")!.input.works).toBeLessThan(1);
  });
});

describe("the window of a history", () => {
  it("starts at the oldest last change of a full list, and gives no value for a window of less than 30 days", () => {
    const recent = incident("x", "minor", "2026-02-10T00:00:00Z", "2026-02-10T01:00:00Z", []);
    const full: HistoryRead = { incidents: [recent], listed: 50, skipped: 49 };
    expect(historyWindow(full, NOW, 365)).toEqual({ from: at("2026-02-10T01:00:00Z"), to: NOW });
    expect(historyWindow({ ...full, listed: 49 }, NOW, 365)).toEqual({ from: NOW - 365 * DAY_MS, to: NOW });
    const short = measureProvider(SOURCE, { read: full, components: COMPONENTS }, NOW, 365);
    expect(short).toEqual({ ok: false, reason: "The list of status.provider-a.test covers only 19.0 days, less than 30." });
  });
});

describe("withMeasures", () => {
  it("adds each measured input, and keeps the assumed inputs for each other fragment", () => {
    const assumed: PlacementChances = {
      provider: { works: 0.99, kind: "assumed", source: "a" },
      region: { works: 0.98, kind: "assumed", source: "b" },
      host: { works: 0.97, kind: "assumed", source: "c" },
      overrides: [{ id: "provider:provider-a", works: 0.5, kind: "assumed", source: "d" }],
    };
    const measured = measureProvider(SOURCE, { read: READ, components: COMPONENTS }, NOW, 60);
    if (!measured.ok) throw new Error(measured.reason);
    const chances = withMeasures(assumed, measured.measures);
    expect(chances.provider).toBe(assumed.provider);
    expect(chances.overrides?.map((item) => [item.id, item.kind])).toEqual([
      ["provider:provider-a", "assumed"],
      ["region:provider-a/xx-east", "measured"],
      ["region:provider-a/xx-north", "measured"],
      ["region:provider-a/xx-south", "measured"],
      ["region:provider-a/xx-west", "measured"],
    ]);
  });
});

describe("the records of the providers", () => {
  it("gives each provider a source or a gap, not both", () => {
    const sources = HISTORY_SOURCES.map((source) => source.provider);
    const gaps = HISTORY_GAPS.map((gap) => gap.provider);
    expect(sources.filter((provider) => gaps.includes(provider))).toEqual([]);
  });

  // A provider that is in no list gets only the text that no history of it is known. The script reads the offers of the
  // plan providers and of Azure, thus a new one fails here until it has a history or a gap.
  it("names each provider of the offers", () => {
    const named = new Set([...HISTORY_SOURCES, ...HISTORY_GAPS].map((record) => record.provider));
    const offered = [...PLAN_PROVIDERS.map((provider) => provider.provider), AZURE_SOURCE];
    expect(offered.length).toBeGreaterThan(1);
    expect(offered.filter((provider) => !named.has(provider))).toEqual([]);
  });

  it("holds six providers with a history, and two gaps with the reason of each", () => {
    expect(HISTORY_SOURCES.map((source) => source.provider).sort()).toEqual(["aws", "azure", "digitalocean", "gcp", "linode", "oracle"]);
    const reasons = Object.fromEntries(HISTORY_GAPS.map((gap) => [gap.provider, gap.reason]));
    expect(Object.keys(reasons).sort()).toEqual(["hetzner", "vultr"]);
    expect(reasons["hetzner"]).toMatch(/no archive.*after 30 days of reads/);
    expect(reasons["vultr"]).toMatch(/only the open alerts.*the terms of service forbid/);
  });
});

describe("the measured chance of a site from its log", () => {
  const MINUTE = 60_000;
  // A fetch each minute for 48 hours, with one gap of 3 hours after hour 10.
  const start = NOW - 48 * HOUR_MS;
  const times = Array.from({ length: 48 * 60 }, (_, index) => start + index * MINUTE).filter((time) => time < start + 10 * HOUR_MS || time >= start + 13 * HOUR_MS);

  it("counts each gap past the limit, and the gap to the end", () => {
    expect(fetchGapTime(times, NOW - MINUTE)).toBe(3 * HOUR_MS + MINUTE);
    expect(fetchGapTime([0, 4 * MINUTE, 10 * MINUTE], 10 * MINUTE)).toBe(6 * MINUTE);
    expect(fetchGapTime([0], 4 * MINUTE)).toBe(0);
    expect(fetchGapTime([0], 4 * MINUTE, 3 * MINUTE)).toBe(4 * MINUTE);
    expect(FETCH_GAP_MS).toBe(5 * MINUTE);
  });

  it("gives the low end of the Wilson interval as the input of the site fragment", () => {
    const measured = measureSite("site-a", times, NOW);
    expect(measured.ok).toBe(true);
    if (!measured.ok) return;
    expect(measured.measure.input.id).toBe(siteFragment("site-a"));
    expect(measured.measure.down.hours).toBe(48);
    expect(measured.measure.down.downHours).toBe(4);
    expect(measured.measure.input.works).toBeCloseTo(1 - measured.measure.down.interval.high, 12);
    expect(measured.measure.input.source).toContain("4 of 48 hours down");
    expect(measureSite("site-a", times.slice(-60), NOW).ok).toBe(false);
    expect(measureSite("site-a", [], NOW).ok).toBe(false);
  });

  it("counts only the fetches in the window of a log (AL-215)", () => {
    // A fetch each minute for 30 hours, with a fault of 3 hours in hour 2. The copy of the log ends 20 minutes before
    // the read time. With no window, the fault and the time after the copy are down times.
    const begin = NOW - 30 * HOUR_MS;
    const copyEnd = NOW - 20 * MINUTE;
    const fix = begin + 5 * HOUR_MS;
    const steady = Array.from({ length: 30 * 60 }, (_, index) => begin + index * MINUTE).filter((time) => time <= copyEnd);
    const open = measureSite("site-a", steady, NOW);
    expect(open.ok && open.measure.down.downHours).toBe(1);
    const copied = measureSite("site-a", steady, NOW, FETCH_GAP_MS, { to: copyEnd });
    expect(copied.ok && copied.measure.down.downHours).toBe(0);
    const log = steady.filter((time) => time < begin + 2 * HOUR_MS || time >= fix);
    const closed = measureSite("site-a", log, NOW, FETCH_GAP_MS, { from: fix, to: copyEnd });
    expect(closed.ok).toBe(true);
    if (!closed.ok) return;
    expect(closed.measure.down.downHours).toBe(0);
    expect(closed.measure.window).toEqual({ from: fix, to: copyEnd });
    expect(closed.measure.input.source).toContain("0 of");
    // The end alone leaves the fault in the window: 3 hours and 1 minute.
    const ended = measureSite("site-a", log, NOW, FETCH_GAP_MS, { to: copyEnd });
    expect(ended.ok && ended.measure.down.downHours).toBe(4);
  });

  it("counts the gap from the start of a window to its first fetch, and refuses a short window", () => {
    const begin = NOW - 30 * HOUR_MS;
    const log = Array.from({ length: 30 * 60 }, (_, index) => begin + index * MINUTE);
    const early = measureSite("site-a", log, NOW, FETCH_GAP_MS, { from: begin - 10 * MINUTE, to: NOW - MINUTE });
    expect(early.ok && early.measure.down.downHours).toBe(1);
    const short = measureSite("site-a", log, NOW, FETCH_GAP_MS, { from: NOW - 23 * HOUR_MS });
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.reason).toContain("in its window");
    expect(measureSite("site-a", log, NOW, FETCH_GAP_MS, { from: NOW + HOUR_MS }).ok).toBe(false);
  });

  it("tells if a time is in a log window, with an open end on each side", () => {
    expect(inLogWindow(5, {})).toBe(true);
    expect(inLogWindow(5, { from: 5, to: 5 })).toBe(true);
    expect(inLogWindow(4, { from: 5 })).toBe(false);
    expect(inLogWindow(6, { to: 5 })).toBe(false);
  });

  it("reads the times of the first and the last event of any type, and none for an empty log", () => {
    const folder = mkdtempSync(join(tmpdir(), "alerts-log-end-"));
    try {
      const path = join(folder, "runtime.sqlite");
      const db = openDatabase(path);
      db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL) STRICT");
      db.close();
      expect(readLogEnd(path)).toBeUndefined();
      expect(readLogStart(path)).toBeUndefined();
      const again = openDatabase(path);
      const add = again.prepare("INSERT INTO events (id, at, type, body) VALUES (?, ?, ?, '{}')");
      add.run("a", "2026-01-01T00:00:00.000Z", "fetch");
      add.run("b", "2026-01-01T00:07:00.000Z", "delivery");
      again.close();
      expect(readLogEnd(path)).toBe(at("2026-01-01T00:07:00.000Z"));
      expect(readLogStart(path)).toBe(at("2026-01-01T00:00:00.000Z"));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("reads the fetch times of a log file, and no other event", () => {
    const folder = mkdtempSync(join(tmpdir(), "alerts-site-log-"));
    try {
      const path = join(folder, "runtime.sqlite");
      const db = openDatabase(path);
      db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL) STRICT");
      const add = db.prepare("INSERT INTO events (id, at, type, body) VALUES (?, ?, ?, '{}')");
      add.run("a", "2026-01-01T00:00:00.000Z", "fetch");
      add.run("b", "2026-01-01T00:01:00.000Z", "delivery");
      add.run("c", "2026-01-01T00:02:00.000Z", "fetch");
      db.close();
      expect(readFetchTimes(path)).toEqual([at("2026-01-01T00:00:00.000Z"), at("2026-01-01T00:02:00.000Z")]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("the measure of a shared channel from its calls (AL-147)", () => {
  const START = at("2026-02-01T00:00:00.000Z");
  const CHANCE: PartChance = { part: "push-a", works: 0.99, kind: "assumed", source: "an assumed input", channel: "push" };
  // One answered call in each of 48 hours, from two copies.
  const answered: CallRead[] = Array.from({ length: 48 }, (_, hour) => ({ time: START + hour * HOUR_MS + 60_000, answered: true, network: true }));

  it("counts an hour as down only when a call failed with a working network and no call had an answer", () => {
    const calls: CallRead[] = [
      ...answered.filter((_, hour) => hour !== 3 && hour !== 7),
      // Hour 3: the service did not answer, and the network of the copy worked. A down hour.
      { time: START + 3 * HOUR_MS + 60_000, answered: false, network: true },
      // Hour 7: one copy failed, and the other copy got an answer. The path of one copy failed, not the service.
      { time: START + 7 * HOUR_MS + 60_000, answered: false, network: true },
      { time: START + 7 * HOUR_MS + 120_000, answered: true, network: true },
      // Hour 48: the call failed while the network of its copy did not work. It is no trial.
      { time: START + 48 * HOUR_MS + 60_000, answered: false, network: false },
    ];
    const measured = measureChannel(CHANCE, calls, NOW);
    expect(measured.ok).toBe(true);
    if (!measured.ok) return;
    expect(measured.measure.down.hours).toBe(48);
    expect(measured.measure.down.downHours).toBe(1);
    expect(measured.measure.input.id).toBe("push-a");
    expect(measured.chance.kind).toBe("measured");
    expect(measured.chance.works).toBeCloseTo(1 - measured.measure.down.interval.high, 12);
    expect(measured.chance.source).toContain("1 of 48 hours with calls down");
    expect(measured.measure.window).toEqual({ from: START, to: START + 48 * HOUR_MS });
  });

  it("keeps the input with fewer than 24 hours of calls, or with no channel", () => {
    expect(measureChannel(CHANCE, answered.slice(0, 23), NOW).ok).toBe(false);
    expect(measureChannel({ ...CHANCE, channel: undefined }, answered, NOW).ok).toBe(false);
  });

  it("measures each chance of a base that names a channel, and keeps the others", () => {
    const base: PlacementBase = { stack: { format: "system-stack/1", parts: [] } as unknown as PlacementBase["stack"], part: "send", chances: [CHANCE, { part: "feed-a", works: 0.9, kind: "assumed", source: "an assumed input" }] };
    const measured = measureBaseCalls(base, (channel) => (channel === "push" ? answered : []), NOW);
    expect(measured.base.chances?.map((chance) => chance.kind)).toEqual(["measured", "assumed"]);
    expect(measured.measures.map((measure) => measure.input.id)).toEqual(["push-a"]);
    expect(measured.lines).toHaveLength(1);
    const short = measureBaseCalls(base, () => [], NOW);
    expect(short.base.chances?.[0]).toEqual(CHANCE);
    expect(short.lines[0]).toContain("keeps its assumed input");
  });

  describe("the call measure of a path and the page measure of its provider (AL-216)", () => {
    const stack = {
      format: "system-stack/1",
      parts: [
        { id: "voice-api", kind: "service" },
        { id: "other-api", kind: "service" },
        { id: "call-path", kind: "service", needs: [{ all: ["voice-api"] }] },
      ],
    } as unknown as PlacementBase["stack"];
    const PATH: PartChance = { part: "call-path", works: 0.99, kind: "assumed", source: "an assumed input", channel: "call" };
    const status: StatusRef = { host: "status.example.com", read: "api" };
    const PROVIDER: PartChance = { part: "voice-api", works: 0.999, kind: "measured", source: "a page measure", status, channel: "call" };
    const page = (id: string, spans: readonly { from: number; to: number }[]): ChanceMeasure => {
      const window = { from: START - 30 * DAY_MS, to: NOW };
      return { input: { id, works: 0.999, kind: "measured", source: "a page measure" }, down: downShare(spans.reduce((total, span) => total + span.to - span.from, 0), window), window, spans };
    };
    // Hour 3: the calls failed with a working network. Hour 10: all calls had an answer.
    const calls: CallRead[] = [...answered.filter((_, hour) => hour !== 3), { time: START + 3 * HOUR_MS + 60_000, answered: false, network: true }];
    const base: PlacementBase = { stack, part: "call-path", chances: [PATH, PROVIDER] };

    it("leaves out the hours when the page of a provider of the path showed it down", () => {
      const pages = [page("voice-api", [{ from: START + 3 * HOUR_MS + 600_000, to: START + 3 * HOUR_MS + 1_200_000 }]), page("other-api", [{ from: START + 10 * HOUR_MS, to: START + 11 * HOUR_MS }])];
      const plain = measureBaseCalls(base, () => calls, NOW);
      expect(plain.measures[0]?.down).toMatchObject({ hours: 48, downHours: 1 });
      const measured = measureBaseCalls(base, () => calls, NOW, pages);
      // The provider hour 3 is not a trial of the path. The hour 10 of a part that the path does not need stays.
      expect(measured.measures[0]?.down).toMatchObject({ hours: 47, downHours: 0 });
      expect(measured.base.chances?.[0]?.source).toContain("less 1 hour when a status page showed a provider of the path down");
    });

    it("gives the call measure as it is when no call hour falls in a provider down hour", () => {
      const late = [page("voice-api", [{ from: START + 100 * HOUR_MS, to: START + 102 * HOUR_MS }])];
      expect(measureBaseCalls(base, () => calls, NOW, late)).toEqual(measureBaseCalls(base, () => calls, NOW));
    });

    it("keeps the page measure of a chance that names a page and a channel", () => {
      const measured = measureBaseCalls(base, () => calls, NOW);
      expect(measured.base.chances?.[1]).toEqual(PROVIDER);
      expect(measured.measures.map((measure) => measure.input.id)).toEqual(["call-path"]);
      expect(measured.lines[1]).toContain("keeps its measured input from its status page");
    });

    it("leaves out no hour for a path that is not in the stack", () => {
      const lost: PlacementBase = { ...base, chances: [{ ...PATH, part: "lost-path" }] };
      const pages = [page("voice-api", [{ from: START + 3 * HOUR_MS, to: START + 4 * HOUR_MS }])];
      expect(measureBaseCalls(lost, () => calls, NOW, pages).measures[0]?.down).toMatchObject({ hours: 48, downHours: 1 });
    });
  });

  describe("the estimate of a measured input (AL-147)", () => {
    const calls: CallRead[] = [...answered.slice(0, 35)];
    const measured = measureChannel(CHANCE, calls, NOW);
    if (!measured.ok) throw new Error(measured.reason);

    it("gives the low end as it is, and the Jeffreys mean with its text", () => {
      expect(estimated(measured.measure, "low")).toBe(measured.measure);
      const mean = estimated(measured.measure, "mean");
      expect(mean.input.works).toBeCloseTo(35.5 / 36, 12);
      expect(mean.input.works).toBeGreaterThan(measured.measure.input.works);
      expect(mean.input.source).toContain("the input is the Jeffreys posterior mean 0.986111");
      expect(mean.input.source).not.toContain("the input is the low end");
      expect(mean.down).toEqual(measured.measure.down);
    });

    it("sets the mean on each measured chance of a base, and keeps the other chances", () => {
      const other: PartChance = { part: "feed-a", works: 0.9, kind: "assumed", source: "an assumed input" };
      const base: PlacementBase = { stack: { format: "system-stack/1", parts: [] } as unknown as PlacementBase["stack"], part: "send", chances: [measured.chance, other] };
      expect(estimatedBase(base, [measured.measure], "low")).toBe(base);
      const mean = estimatedBase(base, [measured.measure], "mean");
      expect(mean.chances?.[0]?.works).toBeCloseTo(35.5 / 36, 12);
      expect(mean.chances?.[0]?.channel).toBe("push");
      expect(mean.chances?.[1]).toEqual(other);
    });
  });

  it("reads the calls of one channel from the calls events of a log file", () => {
    const folder = mkdtempSync(join(tmpdir(), "alerts-call-log-"));
    try {
      const path = join(folder, "runtime.sqlite");
      const db = openDatabase(path);
      db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL) STRICT");
      const add = db.prepare("INSERT INTO events (id, at, type, body) VALUES (?, ?, ?, ?)");
      const first = callsEvent("copy-a", [
        { channel: "push" as ChannelId, call: "probe", time: START },
        { channel: "voice" as ChannelId, call: "probe", time: START, kind: "network" },
        { channel: "push" as ChannelId, call: "send", time: START + 1000, kind: "timeout" },
      ], START + 2000, START - 60_000);
      // A refusal is an answer of the service. With no passed fetch, a failed call has no working network.
      const second = callsEvent("copy-a", [{ channel: "push" as ChannelId, call: "probe", time: START + HOUR_MS, kind: "refused" }, { channel: "push" as ChannelId, call: "probe", time: START + HOUR_MS + 1, kind: "server" }], START + HOUR_MS + 2);
      add.run(first.id, first.at, "calls", JSON.stringify(first));
      add.run("b", "2026-02-01T00:00:00.000Z", "delivery", "{}");
      add.run(second.id, second.at, "calls", JSON.stringify(second));
      add.run("c", "2026-02-01T02:00:00.000Z", "calls", "[");
      db.close();
      expect(readChannelCalls(path, "push")).toEqual([
        { time: START, answered: true, network: true },
        { time: START + 1000, answered: false, network: true },
        { time: START + HOUR_MS, answered: true, network: false },
        { time: START + HOUR_MS + 1, answered: false, network: false },
      ]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("the history of a dashboard of Google", () => {
  const GOOGLE: HistorySource = { provider: "provider-g", host: "status.provider-g.test", kind: "google", placeOf: locationPlace };
  const vm = VM_PRODUCTS[0]!.id;
  const past = (id: string, severity: string, impact: string, start: string, end: string | undefined, products: readonly string[], locations: readonly string[]): PastIncident => ({
    id,
    severity,
    impact,
    start: at(start),
    end: end === undefined ? undefined : at(end),
    products,
    locations,
  });
  const PAST: readonly PastIncident[] = [
    past("g1", "high", "SERVICE_OUTAGE", "2026-01-10T00:00:00Z", "2026-01-10T03:30:00Z", [vm], ["global", "europe-west1"]),
    past("g2", "medium", "SERVICE_DISRUPTION", "2026-01-20T00:00:00Z", "2026-01-20T05:00:00Z", [vm], ["europe-west2"]),
    past("g3", "medium", "SERVICE_OUTAGE", "2026-02-01T00:00:00Z", "2026-02-01T02:00:00Z", [vm], ["europe-west2"]),
    past("x1", "high", "SERVICE_OUTAGE", "2026-02-10T00:00:00Z", "2026-02-10T09:00:00Z", ["product-x"], ["europe-west3"]),
  ];
  const since = at("2025-12-01T00:00:00Z");

  it("keeps the incidents of a virtual machine, and marks an outage or a high severity as a down time", () => {
    const history = googleHistory(PAST, since);
    expect(history.read.incidents.map((each) => [each.id, each.impact])).toEqual([
      ["g1", "major"],
      ["g2", "minor"],
      ["g3", "major"],
    ]);
    expect(history.components).toEqual(["europe-west1", "europe-west2", "global"]);
    expect(locationPlace("global")).toEqual({ kind: "global" });
    expect(feedOf(GOOGLE)).toBe("status.provider-g.test/incidents.json");
  });

  it("starts the window at the oldest incident, and measures each region of the offers", () => {
    const measured = measureProvider(GOOGLE, googleHistory(PAST, since), NOW, 365, ["europe-west4"]);
    expect(measured.ok).toBe(true);
    if (!measured.ok) return;
    const byId = new Map(measured.measures.map((measure) => [measure.input.id, measure]));
    expect([...byId.keys()]).toEqual(["provider:provider-g", "region:provider-g/europe-west1", "region:provider-g/europe-west2", "region:provider-g/europe-west4"]);
    expect(byId.get("provider:provider-g")?.window).toEqual({ from: since, to: NOW });
    // g1 is 3.5 hours: 4 whole hours. g3 counts for its region. g2 is not a down time. A region with no incident has 0 hours.
    expect(byId.get("provider:provider-g")?.down.downHours).toBe(4);
    expect(byId.get("region:provider-g/europe-west1")?.down.downHours).toBe(4);
    expect(byId.get("region:provider-g/europe-west2")?.down.downHours).toBe(2);
    expect(byId.get("region:provider-g/europe-west4")?.down.downHours).toBe(0);
    expect(byId.get("region:provider-g/europe-west4")?.input.source).toContain("status.provider-g.test/incidents.json");
  });

  it("gives no value when the file starts less than 30 days before the read", () => {
    expect(measureProvider(GOOGLE, googleHistory(PAST, NOW - 10 * DAY_MS), NOW).ok).toBe(false);
  });

  it("reads the one incident file of the dashboard", async () => {
    const clock = { now: () => 0, sleep: async () => {} };
    const urls: string[] = [];
    const body = JSON.stringify([
      { id: "g1", begin: "2026-01-10T00:00:00+00:00", end: "2026-01-10T03:30:00+00:00", severity: "high", status_impact: "SERVICE_OUTAGE", affected_products: [{ id: vm, title: "x" }], previously_affected_locations: [{ id: "global", title: "Global" }] },
    ]);
    const outcome = await readPageHistory(GOOGLE, { scheduler: new HostScheduler(clock, 1), now: clock.now }, async (exchange) => {
      urls.push(exchange.url);
      return { status: 200, statusText: "OK", headers: {}, body };
    });
    expect(urls).toEqual(["https://status.provider-g.test/incidents.json"]);
    expect(outcome.ok && outcome.history.since).toBe(at("2026-01-10T00:00:00Z"));
    expect(outcome.ok && outcome.history.read.incidents.map((each) => each.impact)).toEqual(["major"]);
    const wrong = await readPageHistory(GOOGLE, { scheduler: new HostScheduler(clock, 1), now: clock.now }, async () => ({ status: 200, statusText: "OK", headers: {}, body: "{}" }));
    expect(wrong).toEqual({ ok: false, problem: "The incident file is not a list of incidents." });
  });
});

describe("the pages with groups (AL-271)", () => {
  const clock = { now: () => 0, sleep: async () => {} };
  const pace = () => ({ scheduler: new HostScheduler(clock, 1), now: clock.now });
  const placeOf = groupPlace(["Hosts", "Network"]);
  const GROUPED: HistorySource = { provider: "provider-g", host: "status.provider-g.test", kind: "statuspage", placeOf, groups: true };

  it("counts only the groups of a plain host: Global is the provider, and a code is its region", () => {
    expect(placeOf("Hosts / Global")).toEqual({ kind: "global" });
    expect(placeOf("Network / AAA1")).toEqual({ kind: "region", region: "aaa1" });
    for (const name of ["Databases / AAA1", "Databases / Global", "Hosts / Block Storage", "Control API", "AAA1", "Global"]) expect(placeOf(name), name).toEqual({ kind: "product" });
  });

  it("names DigitalOcean with groups, and only its host and network count", () => {
    const source = HISTORY_SOURCES.find((each) => each.provider === "digitalocean");
    expect(source?.groups).toBe(true);
    expect(DIGITALOCEAN_HOST_GROUPS).toEqual(["Droplets", "Networking"]);
    expect(source?.placeOf("Droplets / NYC1")).toEqual({ kind: "region", region: "nyc1" });
    expect(source?.placeOf("Kubernetes / Global")).toEqual({ kind: "product" });
  });

  it("reads the names of the groups, and an outage of another product with the same names does not count", async () => {
    // A made-up page: the region AAA1 and the component Global are in the group of each product.
    const components = [
      { id: "g1", name: "Hosts", group: true },
      { id: "g2", name: "Databases", group: true },
      { id: "c1", name: "Global", group_id: "g1" },
      { id: "c2", name: "AAA1", group_id: "g1" },
      { id: "c3", name: "Global", group_id: "g2" },
      { id: "c4", name: "AAA1", group_id: "g2" },
      { id: "c5", name: "Control API" },
    ];
    const down = (id: string, start: string, end: string, parts: readonly string[]) => ({ id, impact: "critical", started_at: start, resolved_at: end, updated_at: end, components: parts.map((part) => components.find((each) => each.id === part)) });
    const bodies: Record<string, string> = {
      "/api/v2/incidents.json": JSON.stringify({
        incidents: [
          down("db", "2026-02-20T00:00:00Z", "2026-02-20T10:00:00Z", ["c3", "c4"]),
          down("api", "2026-02-10T00:00:00Z", "2026-02-11T00:00:00Z", ["c5"]),
          down("host", "2026-02-01T00:00:00Z", "2026-02-01T02:00:00Z", ["c2"]),
          down("all", "2026-01-15T00:00:00Z", "2026-01-15T01:00:00Z", ["c1"]),
        ],
      }),
      "/api/v2/components.json": JSON.stringify({ components }),
    };
    const outcome = await readPageHistory(GROUPED, pace(), async (exchange) => ({ status: 200, statusText: "OK", headers: {}, body: bodies[new URL(exchange.url).pathname] ?? "" }));
    if (!outcome.ok) throw new Error(outcome.problem);
    expect(outcome.history.components).toEqual(["Hosts / Global", "Hosts / AAA1", "Databases / Global", "Databases / AAA1", "Control API"]);
    const measured = measureProvider(GROUPED, outcome.history, NOW, 60);
    if (!measured.ok) throw new Error(measured.reason);
    // The provider gets the one hour of the incident of Global of the hosts, and the region gets the two hours of its host.
    expect(measured.measures.map((measure) => [measure.input.id, measure.down.downHours])).toEqual([
      ["provider:provider-g", 1],
      ["region:provider-g/aaa1", 2],
    ]);
  });
});

describe("the history of Azure (AL-271)", () => {
  const clock = { now: () => NOW, sleep: async () => {} };
  const pace = () => ({ scheduler: new HostScheduler(clock, 1), now: clock.now });
  const AZURE = HISTORY_SOURCES.find((each) => each.provider === "azure")!;
  // A made-up page of reviews: the structure of a page of the history, not the text of a real review.
  const review = (date: string, title: string, id: string, text: string): string =>
    `<button class="row incident-history-header"><span class="hide-text">${date}</span><div class="col-md-8 incident-history-title"> Post Incident Review (PIR) – ${title} </div><div class="col-md-3 incident-history-tracking-id"> Tracking ID: ${id} </div></button><div class="card-body"><p><strong>What happened?</strong></p><p>${text}</p></div>`;
  const RECENT = review("02/20/2026", "Network Connectivity – Made-up loss in East US 2", "R1", "Between 10:00 and 13:00 UTC on 20 February 2026, made up.");
  const PAGES: Record<string, string> = {
    "1": [
      RECENT,
      review("02/18/2026", "Made-up AI service – Made-up errors in East US 2", "R2", "Between 00:00 and 05:00 UTC on 18 February 2026, made up."),
      review("02/10/2026", "Network Connectivity – Made-up loss in multiple regions", "R3", "Between 01:00 and 02:00 UTC on 10 February 2026, made up."),
    ].join(""),
    "2": [
      review("01/01/2026", "Multiple services – Made-up power event – West US 2", "R4", "Between 00:00 and 04:00 UTC on 1 January 2026, made up."),
      review("06/01/2025", "Network Connectivity – Made-up loss in East US 2", "R5", "Between 00:00 and 09:00 UTC on 1 June 2025, made up."),
    ].join(""),
  };

  it("reads the pages up to the start of the window, and only a review of the host counts", async () => {
    const asked: string[] = [];
    const outcome = await readPageHistory(
      AZURE,
      pace(),
      async (exchange) => {
        const url = new URL(exchange.url);
        asked.push(`${url.host} ${url.searchParams.get("page") ?? ""} ${String(exchange.headers?.["accept"])}`);
        return { status: 200, statusText: "OK", headers: {}, body: PAGES[url.searchParams.get("page") ?? ""] ?? "There is no status history information available" };
      },
      undefined,
      60,
    );
    if (!outcome.ok) throw new Error(outcome.problem);
    expect(asked).toEqual(["azure.status.microsoft 1 text/html", "azure.status.microsoft 2 text/html"]);
    expect(feedOf(AZURE)).toBe("azure.status.microsoft/en-us/statushistoryapi/");
    expect(outcome.history.since).toBe(0);
    expect(outcome.history.components).toEqual(["eastus2", "westus2"]);
    const measured = measureProvider(AZURE, outcome.history, NOW, 60, ["eastus2", "westeurope", "westus2"]);
    if (!measured.ok) throw new Error(measured.reason);
    // The review with no region is the provider. Each region of the offers gets a measure, also a region with no review.
    expect(measured.measures.map((measure) => [measure.input.id, measure.down.downHours])).toEqual([
      ["provider:azure", 1],
      ["region:azure/eastus2", 3],
      ["region:azure/westeurope", 0],
      ["region:azure/westus2", 4],
    ]);
  });

  it("stops at the page limit with the start of the oldest review, and gives the problem of a page of another kind", async () => {
    let asked = 0;
    const full = await readPageHistory(AZURE, pace(), async () => {
      asked += 1;
      return { status: 200, statusText: "OK", headers: {}, body: RECENT };
    });
    if (!full.ok) throw new Error(full.problem);
    expect(asked).toBe(AZURE_PAGE_LIMIT);
    expect(full.history.since).toBe(at("2026-02-20T10:00:00Z"));
    const wrong = await readPageHistory(AZURE, pace(), async () => ({ status: 200, statusText: "OK", headers: {}, body: "<html>An error</html>" }));
    expect(wrong).toEqual({ ok: false, problem: "Page 1 of the history is not a list of reviews." });
    const refused = await readPageHistory(AZURE, pace(), async () => ({ status: 503, statusText: "Service Unavailable", headers: {}, body: "" }));
    expect(refused.ok).toBe(false);
  });

  it("keeps a review of the host with the slugs of its regions, and leaves out each other review", () => {
    const reviews = [
      { id: "a", title: "Network Connectivity – Made-up loss", start: 1, end: 2, regions: ["East US 2", "North Central US"] },
      { id: "b", title: "Made-up AI service – Made-up errors", start: 3, end: 4, regions: ["West US"] },
    ];
    const history = azureHistory(reviews, 0, 1);
    expect(history.read).toEqual({ listed: 2, skipped: 1, incidents: [{ id: "a", impact: "major", start: 1, end: 2, updated: 2, scheduled: false, components: ["eastus2", "northcentralus"] }] });
    expect(history.components).toEqual(["eastus2", "northcentralus"]);
  });
});

describe("the history of AWS (AL-271)", () => {
  const clock = { now: () => NOW, sleep: async () => {} };
  const pace = () => ({ scheduler: new HostScheduler(clock, 1), now: clock.now });
  const AWS = HISTORY_SOURCES.find((each) => each.provider === "aws")!;
  const seconds = (text: string): number => at(text) / 1000;
  // A made-up event file: the structure of the event file of the dashboard, not the text of a real event.
  const event = (arn: string, log: readonly (readonly [string, number])[]): unknown => ({
    summary: "Made-up event",
    arn,
    status: "1",
    date: String(seconds(log[0]![0])),
    event_log: log.map(([time, status]) => ({ message: "Made up.", summary: "Made-up event", status: String(status), timestamp: seconds(time) })),
  });
  const FILE = JSON.stringify({
    "multipleservices-zz-north-1": [event("arn:made-up:1", [["2026-01-01T00:00:00Z", 1], ["2026-01-01T03:00:00Z", 0]])],
    "ec2-zz-north-1": [event("arn:made-up:2", [["2026-01-10T00:00:00Z", 1], ["2026-01-10T01:00:00Z", 2], ["2026-01-10T03:00:00Z", 1], ["2026-01-10T05:00:00Z", 0]])],
    "s3-zz-north-1": [event("arn:made-up:3", [["2026-01-20T00:00:00Z", 3], ["2026-01-20T05:00:00Z", 0]])],
    internetconnectivity: [event("arn:made-up:4", [["2026-02-01T00:00:00Z", 1], ["2026-02-01T01:00:00Z", 0]])],
    "multipleservices-zz-south-1": [event("arn:made-up:5", [["2026-02-28T22:00:00Z", 3]])],
  });

  it("reads the event file, and only a span of an event of the host counts", async () => {
    const asked: string[] = [];
    const outcome = await readPageHistory(AWS, pace(), async (exchange) => {
      asked.push(exchange.url);
      return { status: 200, statusText: "OK", headers: {}, body: FILE };
    });
    if (!outcome.ok) throw new Error(outcome.problem);
    expect(asked).toEqual(["https://history-events-us-east-1-prod.s3.amazonaws.com/historyevents.json"]);
    expect(feedOf(AWS)).toBe("history-events-us-east-1-prod.s3.amazonaws.com/historyevents.json");
    expect(outcome.history.since).toBe(at("2026-01-01T00:00:00Z"));
    expect(outcome.history.components).toEqual(["zz-north-1", "zz-south-1"]);
    const measured = measureProvider(AWS, outcome.history, NOW, 365, ["zz-east-1", "zz-north-1"]);
    if (!measured.ok) throw new Error(measured.reason);
    // The event of a global service is the provider. An event with no resolve lasts to the read.
    expect(measured.measures.map((measure) => [measure.input.id, measure.down.downHours])).toEqual([
      ["provider:aws", 1],
      ["region:aws/zz-east-1", 0],
      ["region:aws/zz-north-1", 5],
      ["region:aws/zz-south-1", 2],
    ]);
    expect(measured.measures[0]?.window.from).toBe(at("2026-01-01T00:00:00Z"));
  });

  it("gives the problem of a file of another kind, and an empty history for a file with no event", async () => {
    const wrong = await readPageHistory(AWS, pace(), async () => ({ status: 200, statusText: "OK", headers: {}, body: "<html>An error</html>" }));
    expect(wrong).toEqual({ ok: false, problem: "The event file is not a history of the AWS Health Dashboard." });
    const refused = await readPageHistory(AWS, pace(), async () => ({ status: 403, statusText: "Forbidden", headers: {}, body: "" }));
    expect(refused.ok).toBe(false);
    expect(awsHistory([], 0)).toEqual({ read: { listed: 0, incidents: [], skipped: 0 }, components: [], since: undefined });
  });
});

describe("the history of Oracle (AL-271)", () => {
  const clock = { now: () => NOW, sleep: async () => {} };
  const pace = () => ({ scheduler: new HostScheduler(clock, 1), now: clock.now });
  const ORACLE = HISTORY_SOURCES.find((each) => each.provider === "oracle")!;
  // A made-up feed: the markup of the incident feed of the page, not the text of a real incident.
  const escaped = (html: string): string => html.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const stamp = (time: string, status: string): string => {
    const date = new Date(time);
    const month = date.toUTCString().slice(8, 11);
    return `<p><small>${month}<var data-var='date'>${String(date.getUTCDate())}</var><var data-var='time'>${time.slice(11, 16)}</var> UTC</small><br><strong>${status}</strong> - Made up.</p>`;
  };
  const item = (id: string, title: string, start: string, end: string | undefined): string =>
    `<item><title>${title}</title><description>${escaped((end === undefined ? "" : stamp(end, "Resolved")) + stamp(start, "Investigating"))}</description><pubDate>${new Date(end ?? start).toUTCString()}</pubDate><guid>${id}</guid></item>`;
  const FEED = `<?xml version="1.0"?><rss version="2.0"><channel><title>Made up</title>${[
    item("made-up-1", "Networking | Zz East (Alpha Town) | 1", "2026-01-10T00:00:00Z", "2026-01-10T03:00:00Z"),
    item("made-up-2", "Made-up Compute | Multiple Regions | 2", "2026-01-20T00:00:00Z", "2026-01-20T02:00:00Z"),
    item("made-up-3", "Made-up Identity | Zz East (Alpha Town) | 3", "2026-01-25T00:00:00Z", "2026-01-25T05:00:00Z"),
    item("made-up-4", "Multiple Services | Zz West (Beta) | 4", "2026-02-28T22:00:00Z", undefined),
    item("made-up-5", "Made-up VMware Solution | Multiple Regions | 5", "2026-01-01T00:00:00Z", "2026-01-01T09:00:00Z"),
  ].join("")}</channel></rss>`;

  it("reads the incident feed, and only an incident of the network, the compute or many services counts", async () => {
    const asked: string[] = [];
    const outcome = await readPageHistory(ORACLE, pace(), async (exchange) => {
      asked.push(exchange.url);
      return { status: 200, statusText: "OK", headers: {}, body: FEED };
    });
    if (!outcome.ok) throw new Error(outcome.problem);
    expect(asked).toEqual(["https://ocistatus.oraclecloud.com/api/v2/incident-summary.rss"]);
    expect(feedOf(ORACLE)).toBe("ocistatus.oraclecloud.com/api/v2/incident-summary.rss");
    // The window starts at the oldest incident of the feed, also an incident that does not count.
    expect(outcome.history.since).toBe(at("2026-01-01T00:00:00Z"));
    expect(outcome.history.components).toEqual(["alphatown", "beta"]);
    const measured = measureProvider(ORACLE, outcome.history, NOW, 365, ["gamma"]);
    if (!measured.ok) throw new Error(measured.reason);
    // An incident of many regions is the provider. An incident with no resolve lasts to the read.
    expect(measured.measures.map((measure) => [measure.input.id, measure.down.downHours])).toEqual([
      ["provider:oracle", 2],
      ["region:oracle/alphatown", 3],
      ["region:oracle/beta", 2],
      ["region:oracle/gamma", 0],
    ]);
  });

  it("reads the region and the service of a title", () => {
    expect(oraclePlace("Networking | Zz North (Alpha Town) | 1")).toBe("alphatown");
    expect(oraclePlace("Networking | Multiple Regions | 1")).toBeUndefined();
    expect(oraclePlace("Networking | Zz North | 1")).toBeUndefined();
    expect(oraclePlace("No parts")).toBeUndefined();
    expect(["Networking", "Made-up Cloud Network Infrastructure", "Made-up Virtual Cloud Network (VCN)", "Made-up Compute", "Multiple Services"].map((service) => oracleStopsHost(`${service} | Zz | 1`))).toEqual([true, true, true, true, true]);
    expect(["Made-up VMware Solution", "Made-up Identity Cloud", "Made-up Object Storage"].map((service) => oracleStopsHost(`${service} | Zz | 1`))).toEqual([false, false, false]);
  });

  it("gives the problem of a body that is not a feed, and an empty history for a feed with no item", async () => {
    const wrong = await readPageHistory(ORACLE, pace(), async () => ({ status: 200, statusText: "OK", headers: {}, body: "<html><body>An error</body></html>" }));
    expect(wrong).toEqual({ ok: false, problem: "The incident feed is not an RSS feed." });
    expect(oracleHistory([], 0)).toEqual({ read: { listed: 0, incidents: [], skipped: 0 }, components: [], since: undefined });
  });
});

describe("readPageHistory", () => {
  const clock = { now: () => 0, sleep: async () => {} };
  const pace = () => ({ scheduler: new HostScheduler(clock, 1), now: clock.now });

  it("reads the list of incidents and the list of components, with two documented requests", async () => {
    const urls: string[] = [];
    const bodies: Record<string, string> = {
      "/api/v2/incidents.json": JSON.stringify({ incidents: [{ id: "i", impact: "major", created_at: "2026-01-01T00:00:00Z" }] }),
      "/api/v2/components.json": JSON.stringify({ components: [{ name: "Control API" }] }),
    };
    const outcome = await readPageHistory(SOURCE, pace(), async (exchange) => {
      urls.push(exchange.url);
      return { status: 200, statusText: "OK", headers: {}, body: bodies[new URL(exchange.url).pathname] ?? "" };
    });
    expect(urls).toEqual(["https://status.provider-a.test/api/v2/incidents.json", "https://status.provider-a.test/api/v2/components.json"]);
    expect(outcome.ok && outcome.history.components).toEqual(["Control API"]);
    expect(outcome.ok && outcome.history.read.incidents.map((each) => each.id)).toEqual(["i"]);
  });

  it("gives the problem of a refused or wrong answer, and does not throw", async () => {
    const refused = await readPageHistory(SOURCE, pace(), async () => ({ status: 404, statusText: "Not Found", headers: {}, body: "" }));
    expect(refused).toEqual({ ok: false, problem: "the list of incidents gave 404 Not Found." });
    const wrong = await readPageHistory(SOURCE, pace(), async () => ({ status: 200, statusText: "OK", headers: {}, body: "<html>" }));
    expect(wrong).toEqual({ ok: false, problem: "The list of incidents is not a list of Statuspage." });
  });
});

describe("the measured chances of the shared needs of a base", () => {
  const clock = { now: () => 0, sleep: async () => {} };
  const pace = () => ({ scheduler: new HostScheduler(clock, 1), now: clock.now });
  const status = (host: string, read: "api" | "history", components: readonly string[] = []): StatusRef => ({ host, read, components });
  const chance = (part: string, ref?: StatusRef): PartChance => ({ part, works: 0.99, kind: "assumed", source: "a test input", ...(ref === undefined ? {} : { status: ref }) });
  // This history file is made up. It has the structure of the history file of a page, with neutral names.
  const FILE = {
    page_status: { page: { name: "Service A" } },
    months: [
      {
        name: "February 2026",
        year: 2026,
        incidents: [
          { code: "h1", name: "Made-up outage", impact: "critical", timestamp: "Feb <var data-var='date'>2</var>, <var data-var='time'>10:00</var> - <var data-var='time'>12:30</var> UTC" },
          { code: "h2", name: "Made-up slow", impact: "minor", timestamp: "Feb 3, 10:00 - 20:00 UTC" },
          { code: "h3", name: "Made-up work", impact: "maintenance", timestamp: "Feb 4, 10:00 - 20:00 UTC" },
        ],
      },
    ],
    start_time: "2026-01-01T00:00:00Z",
    end_time: "2026-02-28T23:59:59Z",
  };
  const BASE: PlacementBase = {
    stack: { schema: "stack/1", parts: [{ id: "notify", kind: "function", needs: ["push-api"] }, { id: "push-api", kind: "provider" }] },
    part: "notify",
    chances: [
      chance("push-api", status("status.service-a.test", "api", ["XX-West (Town B)"])),
      chance("push-api-2", status("status.service-a.test", "api")),
      chance("call-api", status("status.service-b.test", "history")),
      chance("call-region", status("status.service-b.test", "history", ["Component one"])),
      chance("carrier"),
      chance("mail-api", status("status.service-c.test", "api")),
    ],
  };

  it("measures a part from the components that it names, with the method of the providers", () => {
    const measured = measurePart(chance("push-api", status("status.provider-a.test", "api", ["XX-West (Town B)"])), { read: READ, components: [] }, NOW, 60);
    if (!measured.ok) throw new Error(measured.reason);
    expect(measured.measure.down).toMatchObject({ hours: 1440, downHours: 2 });
    expect(measured.chance.kind).toBe("measured");
    expect(measured.chance.works).toBeCloseTo(1 - WILSON_OF_1440[2]![1], 9);
    expect(measured.chance.source).toContain("status.provider-a.test/api/v2/incidents.json from 2025-12-31 to 2026-03-01 (60 days): 2 of 1440 hours down (impact major or critical, of the components XX-West (Town B))");
    expect(measured.chance.status?.host).toBe("status.provider-a.test");
  });

  it("keeps the input of a part with no status page, with components on a history file, or with a short window", () => {
    expect(measurePart(chance("carrier"), { read: READ, components: [] }, NOW)).toEqual({ ok: false, reason: "The chance names no status page." });
    const named = measurePart(chance("x", status("status.service-b.test", "history", ["Component one"])), { read: READ, components: [] }, NOW);
    expect(named).toEqual({ ok: false, reason: "The history file of status.service-b.test names no component of an incident, thus it cannot give the down time of Component one." });
    const short = measurePart(chance("x", status("status.service-b.test", "history")), { read: READ, components: [], since: NOW - 10 * DAY_MS }, NOW);
    expect(short).toEqual({ ok: false, reason: "The list of status.service-b.test covers only 10.0 days, less than 30." });
  });

  it("reads each feed one time, measures each part with a status page, and gives one line for each input", async () => {
    const urls: string[] = [];
    const bodies: Record<string, { status: number; body: string }> = {
      "https://status.service-a.test/api/v2/incidents.json": { status: 200, body: JSON.stringify({ incidents: INCIDENTS.map((each) => ({ id: each.id, impact: each.impact, created_at: new Date(each.start).toISOString(), resolved_at: each.end === undefined ? null : new Date(each.end).toISOString(), scheduled_for: each.scheduled ? "2026-01-01T00:00:00Z" : null, components: each.components.map((name) => ({ name })) })) }) },
      "https://status.service-b.test/history.json": { status: 200, body: JSON.stringify(FILE) },
      "https://status.service-c.test/api/v2/incidents.json": { status: 403, body: "" },
    };
    const outcome = await measureBase(BASE, pace(), async (exchange) => {
      urls.push(exchange.url);
      const answer = bodies[exchange.url] ?? { status: 404, body: "" };
      return { status: answer.status, statusText: answer.status === 200 ? "OK" : "Forbidden", headers: {}, body: answer.body };
    }, NOW, 60);
    expect(urls).toEqual(["https://status.service-a.test/api/v2/incidents.json", "https://status.service-b.test/history.json", "https://status.service-c.test/api/v2/incidents.json"]);
    expect(outcome.base.chances?.map((each) => [each.part, each.kind])).toEqual([
      ["push-api", "measured"],
      ["push-api-2", "measured"],
      ["call-api", "measured"],
      ["call-region", "assumed"],
      ["carrier", "assumed"],
      ["mail-api", "assumed"],
    ]);
    expect(outcome.measures.map((each) => [each.input.id, each.down.downHours])).toEqual([
      ["push-api", 2],
      ["push-api-2", 15],
      ["call-api", 3],
    ]);
    expect(outcome.measures[2]?.window.from).toBe(at("2026-01-01T00:00:00Z"));
    expect(outcome.lines).toHaveLength(6);
    expect(outcome.lines[2]).toMatch(/^The base input call-api is measured: status\.service-b\.test\/history\.json from 2026-01-01 /u);
    expect(outcome.lines[3]).toBe("The base input call-region keeps its assumed input: The history file of status.service-b.test names no component of an incident, thus it cannot give the down time of Component one.");
    expect(outcome.lines[4]).toBe("The base input carrier keeps its assumed input: it names no status page.");
    expect(outcome.lines[5]).toBe("The base input mail-api keeps its assumed input: the list of incidents gave 403 Forbidden.");
  });
});
