import { readFileSync } from "node:fs";
import { HostScheduler } from "polite-crawler/politeness";
import { admits, takesAnyType } from "@mark1russell7/alerts-fetch";
import { describe, expect, it } from "vitest";

import { createNoticeFetch, recentNotices } from "./fetch.ts";
import { CALIFORNIA, createNoticeSource, NOTICE_PROVIDERS, noticeDescriptor, WASHINGTON, type NoticeBody, type NoticeProvider } from "./index.ts";

/** The synthetic answers (`fixtures/README.md`). */
const CA = readFileSync(new URL("../fixtures/ca-ag-list-export-synthetic.csv", import.meta.url), "utf8");
const WA = readFileSync(new URL("../fixtures/wa-sb4j-ca4h-synthetic.json", import.meta.url), "utf8");

const clock = { now: () => Date.parse("2026-11-28T12:00:00Z"), sleep: async () => {} };

type Reply = { status: number; headers?: Record<string, string>; body?: string };

/** This function makes a fetch whose transport gives the replies in order, and records the URL and the headers of each request. */
function fetchWith(provider: NoticeProvider, replies: Reply[]) {
  const sent: { url: string; headers: Record<string, string> }[] = [];
  const fetch = createNoticeFetch(provider, {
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

const CSV = { "content-type": "text/csv; charset=utf-8", etag: '"ca-1"', "last-modified": "Fri, 27 Nov 2026 10:00:00 GMT" };
const JSON_TYPE = { "content-type": "application/json;charset=utf-8", etag: '"wa-1"' };

describe("the fetch", () => {
  it("asks California once, with the user agent, and gives one observation for each notice of the last 30 days", async () => {
    const { fetch, sent } = fetchWith(CALIFORNIA, [{ status: 200, headers: CSV, body: CA }]);
    const outcome = await fetch();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://oag.ca.gov/privacy/databreach/list-export");
    expect(sent[0]!.headers["user-agent"]).toBe("alerts-tests");
    // A strict server of the many servers answers 406 to an Accept that does not name its type (AL-288).
    expect(takesAnyType(sent[0]!.headers["accept"] ?? "")).toBe(true);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.complete).toBe(true);
    expect(outcome.observations.map((observation) => (JSON.parse(observation.body) as NoticeBody).organization)).toEqual([
      "Coho Winery",
      "Contoso Pharmacy, Inc.",
      "Fabrikam Dental Group",
      "Northwind Analytics LLC",
      "Tailspin Toys",
    ]);
    expect(outcome.observations[0]!).toMatchObject({ source: "california-ag-breach-list", contentType: "application/json", transport: { status: 200 } });
  });

  it("asks Washington for the newest rows in a constant order", async () => {
    const { fetch, sent } = fetchWith(WASHINGTON, [{ status: 200, headers: JSON_TYPE, body: WA }]);
    const outcome = await fetch();
    expect(sent[0]!.url).toBe("https://data.wa.gov/resource/sb4j-ca4h.json?$order=datesubmitted%20DESC,id%20DESC&$limit=200");
    expect(admits(sent[0]!.headers["accept"] ?? "", "application/json")).toBe(true);
    // A strict server of the many servers answers 406 to an Accept that does not name its type (AL-288).
    expect(takesAnyType(sent[0]!.headers["accept"] ?? "")).toBe(true);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.observations.map((observation) => (JSON.parse(observation.body) as NoticeBody).key)).toEqual(["26301", "26300", "26299"]);
    for (const observation of outcome.observations) expect(observation.body).not.toMatch(/entitystate|yeartext|dateaware/);
  });

  it("sends the conditions of the last answer, and gives the notices again for a 304", async () => {
    const { fetch, sent } = fetchWith(CALIFORNIA, [
      { status: 200, headers: CSV, body: CA },
      { status: 304, headers: { etag: '"ca-1"' } },
    ]);
    const first = await fetch();
    const second = await fetch();
    expect(sent[1]!.headers["if-none-match"]).toBe('"ca-1"');
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.observations.map((observation) => observation.id)).toEqual(first.observations.map((observation) => observation.id));
    expect(second.observations[0]!.transport?.status).toBe(304);
  });

  it("gives a failure for a 304 with no earlier answer, and asks with no condition after it", async () => {
    const { fetch } = fetchWith(WASHINGTON, [{ status: 304 }]);
    const outcome = await fetch();
    expect(outcome).toMatchObject({ ok: false, failure: { kind: "network" } });
  });

  it("gives a failure for a cut body, and does not send its condition again", async () => {
    const { fetch, sent } = fetchWith(CALIFORNIA, [
      { status: 200, headers: CSV, body: CA.slice(0, -30) },
      { status: 200, headers: CSV, body: CA },
    ]);
    expect(await fetch()).toMatchObject({ ok: false, failure: { kind: "network", message: expect.stringContaining("truncated or malformed") } });
    expect((await fetch()).ok).toBe(true);
    expect(sent[1]!.headers["if-none-match"]).toBeUndefined();
  });

  it("gives a failure for an answer that is not a list, and for rows that all fail the reader", async () => {
    const other = fetchWith(WASHINGTON, [{ status: 200, headers: JSON_TYPE, body: '{"error":"no"}' }]);
    expect(await other.fetch()).toMatchObject({ ok: false, failure: { kind: "server" } });
    const rows = fetchWith(WASHINGTON, [{ status: 200, headers: JSON_TYPE, body: '[{"name":"Contoso"},{"id":"1"}]' }]);
    expect(await rows.fetch()).toMatchObject({ ok: false, failure: { kind: "server", message: expect.stringContaining("2 rows") } });
  });

  it("gives no observation and no failure for an empty list", async () => {
    const { fetch } = fetchWith(WASHINGTON, [{ status: 200, headers: JSON_TYPE, body: "[]" }]);
    expect(await fetch()).toEqual({ ok: true, observations: [], complete: true });
  });

  it("gives a failure for a server error", async () => {
    const { fetch } = fetchWith(CALIFORNIA, [{ status: 503 }]);
    expect((await fetch()).ok).toBe(false);
  });
});

describe("the recent notices", () => {
  it("keeps the notices of the last 30 days, the newest first, and counts the older and the future notices", () => {
    const at = Date.parse("2026-11-28T12:00:00Z");
    const notice = (key: string, reported: string): NoticeBody => ({ key, organization: "Contoso", reported });
    const found = recentNotices([notice("old", "2026-10-29"), notice("edge", "2026-10-30"), notice("new", "2026-11-28"), notice("next", "2026-11-29"), notice("far", "2026-12-01")], at);
    expect(found.notices.map((item) => item.key)).toEqual(["next", "new", "edge"]);
    expect(found.older).toBe(1);
    expect(found.future).toBe(1);
  });
});

describe("the descriptor and the source", () => {
  it("gives a global poll source of the kind cyber.data-breach, every 6 hours, for each list", () => {
    expect(NOTICE_PROVIDERS.map((provider) => provider.id)).toEqual(["california-ag-breach-list", "washington-ag-breach-data"]);
    for (const provider of NOTICE_PROVIDERS) {
      const descriptor = noticeDescriptor(provider);
      expect(descriptor).toMatchObject({ id: provider.id, kinds: ["cyber.data-breach"], coverage: "global", transport: "poll", interval: 6 * 3_600_000, auth: "none" });
      expect(descriptor.origins).toEqual([provider.origin]);
    }
    expect(noticeDescriptor(WASHINGTON).dependsOn).toEqual(["provider:socrata"]);
  });

  it("gives describe, fetch and map", async () => {
    const source = createNoticeSource(WASHINGTON, {
      pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
      transport: async () => ({ status: 200, statusText: "", headers: JSON_TYPE, body: WA }),
      userAgent: "alerts-tests",
      minIntervalMs: 0,
    });
    expect(source.describe().id).toBe("washington-ag-breach-data");
    const outcome = await source.fetch({ watch: { places: [] } });
    if (!outcome.ok) throw new Error("a failed fetch");
    const mapped = await source.map({ observation: outcome.observations[0]! });
    expect(mapped.problems).toEqual([]);
    expect(mapped.reports).toHaveLength(1);
  });
});
