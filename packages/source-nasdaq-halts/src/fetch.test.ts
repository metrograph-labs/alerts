import { readFileSync } from "node:fs";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";

import { createHaltsFetch } from "./fetch.ts";
import { createNasdaqHaltsSource, HALTS_DESCRIPTOR } from "./index.ts";

/** The real feed (`fixtures/README.md`). */
const FEED = readFileSync(new URL("../fixtures/tradehalts-20261129T005142Z.xml", import.meta.url), "utf8");

const clock = { now: () => Date.parse("2026-11-29T00:51:59Z"), sleep: async () => {} };

type Reply = { status: number; headers?: Record<string, string>; body?: string };

/** This function makes a fetch whose transport gives the replies in order, and records the URL and the headers of each request. */
function fetchWith(replies: Reply[]) {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const fetch = createHaltsFetch({
    pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
    transport: async (request) => {
      sent.push({ url: request.url, headers: { ...request.headers } });
      const reply = replies.shift()!;
      return { status: reply.status, statusText: "", headers: reply.headers ?? {}, body: reply.body ?? "" };
    },
    userAgent: "alerts-tests",
    minIntervalMs: 0,
  });
  return { fetch, sent };
}

const XML = { "content-type": "text/xml" };

describe("the fetch", () => {
  it("asks for the feed once, with the user agent, and gives one observation for each item", async () => {
    const { fetch, sent } = fetchWith([{ status: 200, headers: XML, body: FEED }]);
    const outcome = await fetch();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts");
    expect(sent[0]!.headers["user-agent"]).toBe("alerts-tests");
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.observations).toHaveLength(27);
    expect(outcome.complete).toBe(true);
    expect(outcome.observations[0]!.source).toBe("nasdaq-halts");
    expect(outcome.observations[0]!.contentType).toBe("application/json");
  });

  it("gives a feed with fewer items than its count as not complete", async () => {
    const short = FEED.replace("<ndaq:numItems>27</ndaq:numItems>", "<ndaq:numItems>28</ndaq:numItems>");
    const outcome = await fetchWith([{ status: 200, headers: XML, body: short }]).fetch();
    expect(outcome.ok && outcome.complete).toBe(false);
  });

  it("gives a failure, not a throw, for a cut body and for a server error", async () => {
    const cut = await fetchWith([{ status: 200, headers: XML, body: FEED.slice(0, 2000) }]).fetch();
    expect(cut.ok).toBe(false);
    const down = await fetchWith([{ status: 503 }]).fetch();
    expect(down.ok).toBe(false);
  });
});

describe("the source", () => {
  it("describes a snapshot source with no key and the three kinds of halts", () => {
    expect(HALTS_DESCRIPTOR).toMatchObject({ id: "nasdaq-halts", listing: "snapshot", auth: "none", coverage: "global", interval: 120_000 });
    expect(HALTS_DESCRIPTOR.kinds).toEqual(["market.halt.marketwide", "market.halt.suspension", "market.halt.security"]);
    expect(HALTS_DESCRIPTOR.interval).toBeGreaterThanOrEqual(60_000);
  });

  it("fetches and maps through its procedures", async () => {
    const replies = [{ status: 200, statusText: "", headers: XML, body: FEED }];
    const source = createNasdaqHaltsSource({
      pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
      transport: async () => replies.shift()!,
      userAgent: "alerts-tests",
      minIntervalMs: 0,
    });
    expect(source.describe()).toBe(HALTS_DESCRIPTOR);
    const outcome = await source.fetch({ watch: { places: [] } });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const mapped = source.map({ observation: outcome.observations[0]! });
    expect(mapped.reports).toHaveLength(1);
  });
});
