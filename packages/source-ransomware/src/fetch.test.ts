import { readFileSync } from "node:fs";
import { HostScheduler } from "polite-crawler/politeness";
import { takesAnyType } from "@mark1russell7/alerts-fetch";
import { describe, expect, it } from "vitest";

import { createRansomFetch, recentClaims } from "./fetch.ts";
import { createRansomSource, RANSOM_PROVIDERS, ransomDescriptor, RANSOMFEED, RANSOMLOOK, type RansomProvider } from "./index.ts";

/** The synthetic answers (`fixtures/README.md`). */
const LOOK = readFileSync(new URL("../fixtures/ransomlook-recent-synthetic.json", import.meta.url), "utf8");
const FEED = readFileSync(new URL("../fixtures/ransomfeed-rss-complete-synthetic.xml", import.meta.url), "utf8");

const clock = { now: () => Date.parse("2026-11-29T00:00:00Z"), sleep: async () => {} };

type Reply = { status: number; headers?: Record<string, string>; body?: string };

/** This function makes a fetch whose transport gives the replies in order, and records the URL and the headers of each request. */
function fetchWith(provider: RansomProvider, replies: Reply[]) {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const fetch = createRansomFetch(provider, {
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

const JSON_TYPE = { "content-type": "application/json" };
const XML = { "content-type": "text/xml;charset=iso-8859-1" };

describe("the fetch", () => {
  it("asks RansomLook once, with the user agent, and gives one observation for each claim of the last 7 days", async () => {
    const { fetch, sent } = fetchWith(RANSOMLOOK, [{ status: 200, headers: JSON_TYPE, body: LOOK }]);
    const outcome = await fetch();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://www.ransomlook.io/api/recent");
    expect(sent[0]!.headers["user-agent"]).toBe("alerts-tests");
    // A strict server of the many servers answers 406 to an Accept that does not name its type (AL-288).
    expect(takesAnyType(sent[0]!.headers["accept"] ?? "")).toBe(true);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.observations).toHaveLength(7);
    expect(outcome.complete).toBe(true);
    expect(outcome.observations[0]!).toMatchObject({ source: "ransomlook-api", contentType: "application/json" });
    expect(JSON.parse(outcome.observations[0]!.body)).toMatchObject({ victim: "Fabrikam Dental Group (Springfield)", group: "rhysida" });
    for (const observation of outcome.observations) expect(observation.body).not.toMatch(/SYNTHETIC|magnet|screenshots/);
  });

  it("asks Ransomfeed for the complete feed and keeps the country", async () => {
    const { fetch, sent } = fetchWith(RANSOMFEED, [{ status: 200, headers: XML, body: FEED }]);
    const outcome = await fetch();
    expect(sent[0]!.url).toBe("https://feeds.ransomfeed.it/rss-complete.php");
    // A strict server of the many servers answers 406 to an Accept that does not name its type (AL-288).
    expect(takesAnyType(sent[0]!.headers["accept"] ?? "")).toBe(true);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.observations).toHaveLength(7);
    expect(outcome.observations.map((observation) => JSON.parse(observation.body).country)).toContain("Spain");
    for (const observation of outcome.observations) expect(observation.body).not.toMatch(/hash code|claims attack/);
  });

  it("gives the same observation ids for the same claims in a later fetch", async () => {
    const { fetch } = fetchWith(RANSOMLOOK, [
      { status: 200, headers: JSON_TYPE, body: LOOK },
      { status: 200, headers: JSON_TYPE, body: LOOK },
    ]);
    const first = await fetch();
    const second = await fetch();
    if (!first.ok || !second.ok) throw new Error("a failed fetch");
    expect(second.observations.map((observation) => observation.id)).toEqual(first.observations.map((observation) => observation.id));
  });

  it("gives the claims of the last answer again for a 304", async () => {
    const { fetch, sent } = fetchWith(RANSOMLOOK, [
      { status: 200, headers: { ...JSON_TYPE, etag: '"v1"' }, body: LOOK },
      { status: 304, headers: { etag: '"v1"' } },
    ]);
    const first = await fetch();
    const second = await fetch();
    expect(sent[1]!.headers["if-none-match"]).toBe('"v1"');
    if (!first.ok || !second.ok) throw new Error("a failed fetch");
    expect(second.observations.map((observation) => observation.id)).toEqual(first.observations.map((observation) => observation.id));
  });

  it("gives a failure, not a throw, for a cut body, a server error, a wrong body and a body with no valid claim", async () => {
    const cut = await fetchWith(RANSOMLOOK, [{ status: 200, headers: JSON_TYPE, body: LOOK.slice(0, 400) }]).fetch();
    expect(cut).toMatchObject({ ok: false, failure: { kind: "network" } });
    const down = await fetchWith(RANSOMFEED, [{ status: 503 }]).fetch();
    expect(down.ok).toBe(false);
    const wrong = await fetchWith(RANSOMLOOK, [{ status: 200, headers: JSON_TYPE, body: '{"error":"no"}' }]).fetch();
    expect(wrong).toMatchObject({ ok: false, failure: { kind: "server" } });
    const empty = await fetchWith(RANSOMLOOK, [{ status: 200, headers: JSON_TYPE, body: '[{"post_title":"x"}]' }]).fetch();
    expect(empty).toMatchObject({ ok: false, failure: { kind: "server" } });
  });

  it("gives no failure for an empty list: a quiet day", async () => {
    const outcome = await fetchWith(RANSOMLOOK, [{ status: 200, headers: JSON_TYPE, body: "[]" }]).fetch();
    expect(outcome).toMatchObject({ ok: true, observations: [] });
  });

  it("drops an old claim and a claim far in the future", () => {
    const at = clock.now();
    const claim = (time: string) => ({ key: time, victim: "v", group: "g", time });
    const kept = recentClaims([claim("2026-11-21T00:00:00.000Z"), claim("2026-11-22T00:00:00.000Z"), claim("2026-11-29T12:00:00.000Z"), claim("2026-12-01T00:00:00.000Z")], at);
    expect(kept.map((item) => item.time)).toEqual(["2026-11-29T12:00:00.000Z", "2026-11-22T00:00:00.000Z"]);
  });
});

describe("the source", () => {
  it("describes two global stream sources of one origin, each no more often than each 15 minutes", () => {
    expect(RANSOM_PROVIDERS.map((provider) => provider.id)).toEqual(["ransomlook-api", "ransomfeed-rss"]);
    for (const provider of RANSOM_PROVIDERS) {
      const descriptor = ransomDescriptor(provider);
      expect(descriptor).toMatchObject({ id: provider.id, auth: "none", coverage: "global", transport: "poll", origins: ["ransomware-groups"], kinds: ["cyber.ransomware.victim"] });
      expect(descriptor.listing).toBeUndefined();
      expect(descriptor.interval).toBeGreaterThanOrEqual(900_000);
    }
    expect(ransomDescriptor(RANSOMFEED).dependsOn).toContain("cdn:hostinger");
  });

  it("fetches and maps through its procedures", async () => {
    const replies = [{ status: 200, statusText: "", headers: JSON_TYPE, body: LOOK }];
    const source = createRansomSource(RANSOMLOOK, {
      pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
      transport: async () => replies.shift()!,
      userAgent: "alerts-tests",
      minIntervalMs: 0,
    });
    expect(source.describe().id).toBe("ransomlook-api");
    const outcome = await source.fetch({ watch: { places: [] } });
    if (!outcome.ok) throw new Error("a failed fetch");
    const mapped = await source.map({ observation: outcome.observations[0]! });
    expect(mapped.problems).toEqual([]);
    expect(mapped.reports[0]!.headline).toBe("Claimed by rhysida: a ransomware attack on Fabrikam Dental Group (Springfield)");
  });
});
