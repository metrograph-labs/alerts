import type { SourceId } from "@mark1russell7/alerts";
import type { Condition, Exchange, Reply } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { MAX_DETAIL, problemDetail } from "./failure.ts";
import { createRequester, type Request, type Requested } from "./request.ts";
import { secretsOfUrl } from "./url-secrets.ts";

/** A key with characters that a URL encodes. */
const KEY = "K9xw+Q2vb/Z7mj=R4tn";
/** The length of a part of the key that no result holds. */
const PART = 4;

/** Each part of `PART` characters of each form of the key. */
const PARTS = [KEY, encodeURIComponent(KEY), new URLSearchParams({ k: KEY }).toString().slice(2)].flatMap((form) =>
  Array.from({ length: form.length - PART + 1 }, (_, at) => form.slice(at, at + PART)),
);
/** This function gives the parts of the key in a value. */
const leaks = (value: unknown): readonly string[] => PARTS.filter((part) => JSON.stringify(value).includes(part));

/** This function sends one request with a key, and gives the result and what the transport got. */
const call = async (request: Partial<Request>, answer: (exchange: Exchange) => Reply): Promise<{ result: Requested; sent: Exchange[] }> => {
  let time = Date.parse("2026-11-15T00:00:00.000Z");
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  const sent: Exchange[] = [];
  const requester = createRequester({
    source: "test-api" as SourceId,
    pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
    transport: async (exchange) => {
      sent.push(exchange);
      return answer(exchange);
    },
    baseUrl: "https://api.test/v1",
    headers: { accept: "application/json" },
    minIntervalMs: 0,
    detail: problemDetail,
    secrets: [KEY],
  });
  return { result: await requester.send({ path: "/a", what: "the test", ...request } as Request), sent };
};

const reply = (status: number, part: Partial<Reply> = {}): Reply => ({ status, statusText: "Error", headers: {}, body: "", ...part });

/** Each position of the key in a text: before, on and after each cut of a message. */
const POSITIONS = Array.from({ length: MAX_DETAIL + KEY.length + 2 }, (_, at) => at);

describe("a result of the requester has no part of a key", () => {
  it.each<[string, (text: string) => Reply]>([
    ["the problem text", (text) => reply(400, { body: JSON.stringify({ detail: text }) })],
    ["the status text", (text) => reply(400, { statusText: text })],
    ["a header", (text) => reply(400, { headers: { location: text } })],
    ["the body of a success", (text) => reply(200, { body: text })],
  ])("for each position of the key in %s", async (_name, answer) => {
    const found: [number, readonly string[]][] = [];
    for (const at of POSITIONS) {
      const { result } = await call({}, () => answer(`${".".repeat(at)}${KEY} is not valid`));
      if (leaks(result).length > 0) found.push([at, leaks(result)]);
    }
    expect(found).toEqual([]);
  });

  it.each<[string, Partial<Request>]>([
    ["the path", { path: `/csv/${encodeURIComponent(KEY)}/all` }],
    ["the query", { path: `/a?api_key=${encodeURIComponent(KEY)}&page=1` }],
    ["the query in the form encoding", { path: `/a?${new URLSearchParams({ api_key: KEY, page: "1" }).toString()}` }],
    ["the body of a POST", { body: JSON.stringify({ api_key: KEY }) }],
  ])("for a key in %s, and the transport gets the key", async (_name, request) => {
    const echo = (status: number) => (exchange: Exchange) => reply(status, { body: `${exchange.url} ${exchange.body ?? ""}` });
    for (const answer of [echo(200), echo(304), echo(403), echo(503)]) {
      const { result, sent } = await call(request, answer);
      expect(leaks(result)).toEqual([]);
      expect(result.url).toMatch(/^https:\/\/api\.test\/v1\//);
      expect(sent.map(({ url, body }) => [url, body])).toEqual([[`https://api.test/v1${request.path ?? "/a"}`, request.body ?? null]]);
    }
    const thrown = await call(request, (exchange) => {
      throw new Error(`no route to ${exchange.url} ${exchange.body ?? ""}`);
    });
    expect(leaks(thrown.result)).toEqual([]);
    expect(thrown.result).toMatchObject({ ok: false, failure: { kind: "network" } });
  });

  it.each<[string, (json: string) => string]>([
    ["the slash", (json) => json.replaceAll("/", "\\/")],
    ["the equals sign and the plus sign", (json) => json.replaceAll("=", "\\u003d").replaceAll("+", "\\u002b")],
    ["each letter, which the mask of the parsed text finds", (json) => json.replace(/[K9xwQ]/g, (sign) => `\\u00${sign.charCodeAt(0).toString(16)}`)],
  ])("for a key in a JSON text that escapes %s", async (name, escape) => {
    for (const at of POSITIONS) {
      const { result } = await call({}, () => reply(400, { body: `{"detail":${escape(JSON.stringify(`${".".repeat(at)}${KEY}`))}}` }));
      expect(!result.ok && leaks(result.failure)).toEqual([]);
      if (!name.startsWith("each")) expect(leaks(result)).toEqual([]);
    }
  });

  it("keeps the validators at the URL of the result, so a source can remove them", async () => {
    const conditions = new Map<string, Condition>();
    const { result } = await call({ path: `/a?api_key=${encodeURIComponent(KEY)}`, conditions }, () => reply(200, { headers: { etag: '"v1"' } }));
    expect([...conditions.keys()]).toEqual([result.url]);
    expect(conditions.get(result.url)?.etag).toBe('"v1"');
  });
});

describe("secretsOfUrl", () => {
  it("gives the two forms of each value whose name is the name of a secret", () => {
    expect(secretsOfUrl(new URL("https://feeds.test/a.pb?agency=7&api_key=a%2bb&token=t1&token=t2&key="))).toEqual(["a+b", "a%2bb", "t1", "t2"]);
    for (const name of ["subscription-key", "appID", "app_key", "app_id", "X-Signature"]) expect(secretsOfUrl(new URL(`https://feeds.test/a.pb?${name}=s1`)), name).toEqual(["s1"]);
    expect(secretsOfUrl(new URL("https://feeds.test/a.pb?agency=7"))).toEqual([]);
    expect(secretsOfUrl(new URL("https://feeds.test/a.pb"))).toEqual([]);
  });
});
