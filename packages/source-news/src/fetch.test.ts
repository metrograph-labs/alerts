import { describe, expect, it } from "vitest";

import type { Observation } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";

import { checkCanary } from "./check.ts";
import { memorySpendStore, type Ask } from "@mark1russell7/alerts-news-reader";
import { HostScheduler } from "polite-crawler/politeness";

import { createNewsFetch, cursorOf, LADDER_READ_BUDGET_MS, MAX_LADDER_READS, MAX_SEEN, NEWS_QUERY, NEWS_THEMES, readCursor, RULES_ONLY_LIMIT } from "./fetch.ts";
import { ANSWERS, ARTLIST, fakeAsk, fakeLadder, fetchWith, json, NOW } from "./fixtures.ts";
import { mapObservation } from "./map.ts";

interface KeptBody {
  readonly item: { readonly title: string };
  readonly reading: { readonly kind: string; readonly probability: number; readonly place?: string; readonly point?: readonly number[] };
  readonly trace: Readonly<Record<string, unknown>>;
}

const bodies = (observations: readonly Observation[]): unknown[] => observations.map((observation) => JSON.parse(observation.body) as unknown);
const articles = (observations: readonly Observation[]): KeptBody[] => bodies(observations).filter((body) => isRecord(body) && Object.hasOwn(body, "item")) as KeptBody[];

describe("the fetch with a ladder", () => {
  it("asks for hazard themes with no place, and keeps only the articles that the ladder keeps", async () => {
    const ask = fakeAsk(ANSWERS);
    const harness = fetchWith(() => json(ARTLIST), fakeLadder(ask));
    const outcome = await harness.fetch();
    if (!outcome.ok) throw new Error(outcome.failure.message);
    const url = new URL(harness.sent[0]!.url);
    expect(url.pathname).toBe("/api/v2/doc/doc");
    expect(Object.fromEntries(url.searchParams)).toEqual({ query: NEWS_QUERY, mode: "ArtList", format: "json", timespan: "30min", maxrecords: "250", sort: "DateDesc" });
    expect(NEWS_THEMES.every((theme) => NEWS_QUERY.includes(`theme:${theme}`))).toBe(true);
    // The rules drop the article of the chef, so the model reads only the three hazard articles.
    expect(ask.calls).toHaveLength(3);
    const kept = articles(outcome.observations);
    expect(kept.map((body) => [body.reading.kind, body.reading.probability])).toEqual([
      ["fire.wildfire", 0.7],
      ["met.flood.flash", 0.9],
    ]);
    expect(kept[1]!.reading.point).toEqual([20.25, 10.5]);
    expect(JSON.stringify(kept[0]!.trace)).not.toContain("inputTokens");
    // Each kept article gives one observation, and the head is the last observation.
    expect(outcome.observations).toHaveLength(3);
    expect(bodies(outcome.observations).at(-1)).toEqual({ head: "gdelt-doc", articles: 4, read: 4, kept: 2, newest: Date.UTC(2026, 11, 2, 11, 45, 0) });
    expect(checkCanary(outcome.observations)).toMatchObject({ pass: true });
  });

  it("does not take the wrong time of one article as the newest time", async () => {
    const outcome = await fetchWith(() => json(ARTLIST.replace("20261202T114500Z", "20261225T000000Z")), fakeLadder(fakeAsk(ANSWERS))).fetch();
    if (!outcome.ok) throw new Error(outcome.failure.message);
    expect(bodies(outcome.observations).at(-1)).toMatchObject({ head: "gdelt-doc", newest: Date.UTC(2026, 11, 2, 11, 30, 0) });
    expect(checkCanary(outcome.observations)).toMatchObject({ pass: true });
  });

  it("makes no second model call for a seen article, and keeps the spend in the store, not in the cursor", async () => {
    const ask = fakeAsk(ANSWERS);
    const harness = fetchWith(() => json(ARTLIST), fakeLadder(ask));
    await harness.fetch();
    const spent = harness.spend!.total(NOW);
    expect(spent).toBeGreaterThan(0);
    const again = await harness.fetch();
    if (!again.ok) throw new Error(again.failure.message);
    expect(ask.calls).toHaveLength(3);
    expect(again.observations).toHaveLength(1);
    expect(harness.spend!.total(NOW)).toBe(spent);
    expect(harness.cursor()?.["ledger"]).toBeUndefined();
    expect(readCursor(harness.cursor()).seen).toHaveLength(4);
  });
});

describe("the limit of the ladder reads", () => {
  it("reads at most the limit in one fetch, and the next fetch reads the rest", async () => {
    const many = { articles: Array.from({ length: MAX_LADDER_READS + 3 }, (_, index) => ({ url: `https://news.example/${index}`, title: `Flash flooding in a river valley town, part ${index}`, seendate: "20261202T114500Z" })) };
    const ask = fakeAsk(ANSWERS);
    const harness = fetchWith(() => json(JSON.stringify(many)), fakeLadder(ask));
    const first = await harness.fetch();
    expect(first).toMatchObject({ ok: true, complete: false });
    expect(ask.calls).toHaveLength(MAX_LADDER_READS);
    const second = await harness.fetch();
    expect(second).toMatchObject({ ok: true, complete: true });
    expect(ask.calls).toHaveLength(MAX_LADDER_READS + 3);
  });
});

describe("the time of the ladder reads", () => {
  it("stops after the read budget, keeps the cursor of its reads, and the next fetch reads the rest", async () => {
    // Each model call takes more than the budget. Thus one fetch reads one flagged article.
    const late = { advance: (_ms: number): void => undefined };
    const ask = fakeAsk((request) => {
      late.advance(LADDER_READ_BUDGET_MS);
      return ANSWERS(request);
    });
    const run = fetchWith(() => json(ARTLIST), fakeLadder(ask));
    late.advance = run.advance;
    const first = await run.fetch();
    expect(first).toMatchObject({ ok: true, complete: false });
    expect(ask.calls).toHaveLength(1);
    const titles = new Set(ask.calls.map((call) => call.user));
    for (let round = 0; round < 10; round += 1) {
      const next = await run.fetch();
      if (next.ok && next.complete) break;
    }
    for (const call of ask.calls) titles.add(call.user);
    // Each article costs one call, and no article costs two.
    expect(ask.calls.length).toBeGreaterThan(1);
    expect(titles.size).toBe(ask.calls.length);
  });
});

describe("the fetch with no ladder", () => {
  it("keeps each flagged article at most unsure and with no place, so the map gives no report", async () => {
    const outcome = await fetchWith(() => json(ARTLIST)).fetch();
    if (!outcome.ok) throw new Error(outcome.failure.message);
    const kept = articles(outcome.observations);
    expect(kept.map((body) => body.reading.kind).sort()).toEqual(["fire.wildfire", "geo.earthquake", "met.flood.flash"]);
    expect(kept.every((body) => body.reading.probability <= RULES_ONLY_LIMIT && body.reading.place === undefined)).toBe(true);
    const results = outcome.observations.slice(0, -1).map(mapObservation);
    expect(results.every((result) => result.reports.length === 0 && result.problems[0]?.message.startsWith("no place") === true && result.problems[0]?.fatal === false)).toBe(true);
  });
});

describe("the failures of the fetch", () => {
  it("gives rate-limited for the plain text of the interval, and server for another text", async () => {
    const limited = await fetchWith(() => json("Please limit requests to one every 5 seconds or contact the project.")).fetch();
    expect(limited).toMatchObject({ ok: false, failure: { kind: "rate-limited" } });
    const broken = await fetchWith(() => json("<html>error</html>")).fetch();
    expect(broken).toMatchObject({ ok: false, failure: { kind: "server" } });
  });

  it("fails the canary for an empty list and for an old list", async () => {
    const empty = await fetchWith(() => json("{}")).fetch();
    if (!empty.ok) throw new Error(empty.failure.message);
    expect(checkCanary(empty.observations)).toMatchObject({ pass: false, reason: "the list of the fetch has no article" });
    const old = { ...empty.observations[0]!, fetched: NOW + 3 * 3_600_000, body: JSON.stringify({ head: "gdelt-doc", articles: 1, read: 0, kept: 0, newest: NOW }) };
    expect(checkCanary([old])).toMatchObject({ pass: false, late: true });
  });
});

describe("the cursor", () => {
  it("keeps the newest ids up to the limit, and leaves out a bad value", () => {
    const ids = Array.from({ length: MAX_SEEN + 5 }, (_, index) => index.toString(16).padStart(16, "0"));
    const state = readCursor(cursorOf({ seen: ids }));
    expect(state.seen).toHaveLength(MAX_SEEN);
    expect(state.seen[0]).toBe(ids[5]);
    expect(readCursor({ seen: "bad 0123456789abcdef" })).toEqual({ seen: ["0123456789abcdef"] });
  });

  it("reads a cursor from before AL-296 and drops its ledger", () => {
    const old = readCursor({ seen: "0123456789abcdef", ledger: JSON.stringify({ month: "2026-12", spent: 0.5 }) });
    expect(old).toEqual({ seen: ["0123456789abcdef"] });
    expect(cursorOf(old)["ledger"]).toBeUndefined();
  });
});

describe("the durable spend (AL-296)", () => {
  it("needs a spend store for a ladder with a model rung", () => {
    const clock = { now: () => NOW, sleep: async () => undefined };
    const base = { pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport: async () => json(ARTLIST), userAgent: "alerts-tests" };
    expect(() => createNewsFetch({ ...base, ladder: fakeLadder(fakeAsk(ANSWERS)) })).toThrow(/spend store/);
    expect(() => createNewsFetch({ ...base, ladder: fakeLadder(fakeAsk(ANSWERS)), spend: memorySpendStore() })).not.toThrow();
    expect(() => createNewsFetch(base)).not.toThrow();
  });

  it("keeps the spend after a lost cursor, and the cap reads it", async () => {
    const store = memorySpendStore();
    const first = fetchWith(() => json(ARTLIST), fakeLadder(fakeAsk(ANSWERS)), undefined, store);
    await first.fetch();
    const spent = store.total(NOW);
    expect(spent).toBeGreaterThan(0);
    // A new fetch with no cursor reads the same articles again. The cap is just above the spend, so no call can start.
    const ask = fakeAsk(ANSWERS);
    const lost = fetchWith(() => json(ARTLIST), fakeLadder(ask, spent + 0.001), undefined, store);
    const outcome = await lost.fetch();
    expect(outcome.ok).toBe(true);
    expect(ask.calls).toEqual([]);
    expect(store.total(NOW)).toBe(spent);
  });

  it("keeps the spend of a fetch that fails after a model call", async () => {
    const store = memorySpendStore();
    const control = new AbortController();
    const inner = fakeAsk(ANSWERS);
    const ask: Ask = async (request, signal) => {
      const response = await inner(request, signal);
      control.abort(new Error("the limit of the fetch"));
      return response;
    };
    const harness = fetchWith(() => json(ARTLIST), fakeLadder(ask), undefined, store);
    await expect(harness.fetch(control.signal)).rejects.toThrow("the limit of the fetch");
    // The runtime keeps no cursor of the failed fetch, but the store has the spend of its call.
    expect(harness.cursor()).toBeUndefined();
    expect(inner.calls).toHaveLength(1);
    expect(store.total(NOW)).toBeGreaterThan(0);
    const before = store.total(NOW);
    await harness.fetch();
    expect(store.total(NOW)).toBeGreaterThan(before);
  });

  it("keeps the worst cost of a call when the process stops before the settle", async () => {
    const store = memorySpendStore();
    let reached: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let during = 0;
    // The call never ends, as in a crash during the call.
    const hung: Ask = async () => {
      during = store.total(NOW);
      reached();
      return new Promise<never>(() => undefined);
    };
    void fetchWith(() => json(ARTLIST), fakeLadder(hung), undefined, store).fetch();
    await started;
    expect(during).toBeGreaterThan(0);
    expect(store.total(NOW)).toBe(during);
    // The next process starts with no cursor and the same store. The worst cost of the lost call stays.
    const ask = fakeAsk(ANSWERS);
    await fetchWith(() => json(ARTLIST), fakeLadder(ask), undefined, store).fetch();
    expect(ask.calls).toHaveLength(3);
    expect(store.total(NOW)).toBeGreaterThan(during);
  });
});
