import { observationId, type SourceId } from "@mark1russell7/alerts";
import type { Exchange, Reply } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it, vi } from "vitest";
import { createChangeReader, createDocumentReader, createObserver, MALFORMED_BODY, parsedOr, readDocument, type DocumentReaderOptions, type DocumentRequest, type ParsedDocument, transportOf } from "./document.ts";
import { createRequester } from "./request.ts";

const SOURCE = "test-api" as SourceId;
const START = Date.parse("2026-11-15T00:00:00.000Z");
const URL_A = "https://api.test/a";

const answer = (status: number, body = "", headers: Record<string, string> = {}): Reply => ({ status, statusText: "", headers, body });
const full = (body: string, etag: string): Reply => answer(200, body, { etag });

/** This function makes a requester on a server that gives the replies in turn. The clock moves 10 ms in each request. */
const bench = (replies: readonly (Reply | Error)[], secrets: readonly string[] = []) => {
  const sent: Exchange[] = [];
  let time = START;
  const now = (): number => time;
  const requester = createRequester({
    source: SOURCE,
    pace: { scheduler: new HostScheduler({ now, sleep: async (ms: number) => void (time += ms) }, 4), now },
    transport: async (exchange) => {
      const next = replies[sent.length];
      sent.push(exchange);
      time += 10;
      if (next === undefined) throw new Error("the server has no more replies");
      if (next instanceof Error) throw next;
      return next;
    },
    baseUrl: "https://api.test",
    headers: {},
    minIntervalMs: 0,
    secrets,
  });
  return { requester, sent, tags: () => sent.map(({ headers }) => headers["if-none-match"]) };
};

/** A parser of a JSON number. A text that is not JSON is cut, and a different value is a fault of the server. */
const parseNumber = (reply: Reply): ParsedDocument<number> => {
  let value: unknown;
  try {
    value = JSON.parse(reply.body);
  } catch {
    return MALFORMED_BODY;
  }
  return typeof value === "number" ? { ok: true, value } : { ok: false, kind: "server", message: "the answer is not a number" };
};
const ask = (path = "/a", parse: DocumentRequest<number>["parse"] = parseNumber) => ({ path, what: "the number", parse });
const KEEPS: readonly DocumentReaderOptions["keep"][] = ["value", "reply"];

describe("a reader of documents", () => {
  it.each(KEEPS)("gives the kept document again after a 304 (%s)", async (keep) => {
    const { requester, tags } = bench([full("7", "a"), answer(304), answer(304), full("8", "b"), answer(304)]);
    const reader = createDocumentReader<number>(requester, { keep });
    const reads = [];
    for (let n = 0; n < 5; n += 1) reads.push(await reader.get(ask()));
    expect(reads.map((read) => (read.ok ? [read.value, read.status, read.reply?.body] : read))).toEqual([[7, 200, "7"], [7, 304, undefined], [7, 304, undefined], [8, 200, "8"], [8, 304, undefined]]);
    expect(tags()).toEqual([undefined, "a", "a", "a", "b"]);
  });

  it("sends no condition and refuses a 304 when it keeps nothing", async () => {
    const { requester, tags } = bench([full("7", "a"), answer(304)]);
    const reader = createDocumentReader<number>(requester, { keep: "nothing" });
    expect(await reader.get(ask())).toMatchObject({ ok: true, value: 7 });
    expect(await reader.get(ask())).toMatchObject({ ok: false, failure: { kind: "refused" } });
    expect(tags()).toEqual([undefined, undefined]);
  });

  it.each(KEEPS)("gives a failure for a 304 with no earlier document, and the next request has no condition (%s)", async (keep) => {
    const { requester, tags } = bench([answer(304), full("7", "a")]);
    const reader = createDocumentReader<number>(requester, { keep });
    expect(await reader.get(ask())).toEqual({ ok: false, failure: { kind: "network", message: `a 304 answer with no earlier full answer: ${URL_A}` } });
    expect(await reader.get(ask())).toMatchObject({ ok: true, value: 7 });
    expect(tags()).toEqual([undefined, undefined]);
  });

  it.each(KEEPS)("never makes a bad body the base of a later 304, and removes the earlier document (%s)", async (keep) => {
    const { requester, tags } = bench([full("7", "a"), full("8 and a cut", "b"), answer(304), full('"text"', "c"), full("9", "d")]);
    const reader = createDocumentReader<number>(requester, { keep });
    await reader.get(ask());
    expect(await reader.get(ask())).toEqual({ ok: false, failure: { kind: "network", message: `truncated or malformed body: ${URL_A}` } });
    expect(await reader.get(ask())).toMatchObject({ ok: false, failure: { message: expect.stringContaining("no earlier full answer") } });
    expect(await reader.get(ask())).toEqual({ ok: false, failure: { kind: "server", message: `the answer is not a number: ${URL_A}` } });
    expect(await reader.get(ask())).toMatchObject({ ok: true, value: 9 });
    expect(tags()).toEqual([undefined, "a", undefined, undefined, undefined]);
  });

  it.each(KEEPS)("keeps the document over a failed request (%s)", async (keep) => {
    const { requester, tags } = bench([full("7", "a"), new Error("no route"), answer(304)]);
    const reader = createDocumentReader<number>(requester, { keep });
    await reader.get(ask());
    expect(await reader.get(ask())).toEqual({ ok: false, failure: { kind: "network", message: expect.stringContaining("no route") } });
    expect(await reader.get(ask())).toMatchObject({ ok: true, value: 7, status: 304 });
    expect(tags()).toEqual([undefined, "a", "a"]);
  });

  it.each(KEEPS)("keeps one answer for each path, and only the last path of a name (%s)", async (keep) => {
    const { requester, tags } = bench([full("1", "a"), full("2", "b"), answer(304), full("3", "c"), full("4", "d"), full("5", "e")]);
    const reader = createDocumentReader<number>(requester, { keep });
    const read = async (path: string, name?: string): Promise<unknown> => {
      const got = await reader.get({ ...ask(path), ...(name === undefined ? {} : { name }) });
      return got.ok ? got.value : got.failure;
    };
    expect([await read("/a"), await read("/b"), await read("/a")]).toEqual([1, 2, 1]);
    expect([await read("/day?end=1", "day"), await read("/day?end=2", "day"), await read("/day?end=1", "day")]).toEqual([3, 4, 5]);
    expect(tags()).toEqual([undefined, undefined, "a", undefined, undefined, undefined]);
  });

  it("parses a kept reply again with the facts of its answer, and a kept value only one time", async () => {
    const parse = vi.fn<DocumentRequest<number>["parse"]>((reply) => parseNumber(reply));
    const facts = (): unknown[] => parse.mock.calls.map(([reply, { url, status, latency, fetched }]) => [reply.body, url, status, latency, fetched]);
    const first = ["7", URL_A, 200, 10, START + 10];
    const again = createDocumentReader<number>(bench([full("7", "a"), answer(304)]).requester, { keep: "reply" });
    await again.get(ask("/a", parse));
    expect(await again.get(ask("/a", parse))).toMatchObject({ ok: true, status: 304, fetched: START + 20 });
    expect(facts()).toEqual([first, first]);
    parse.mockClear();
    const once = createDocumentReader<number>(bench([full("7", "a"), answer(304)]).requester, { keep: "value" });
    await once.get(ask("/a", parse));
    await once.get(ask("/a", parse));
    expect(facts()).toEqual([first]);
  });

  it("refuses a kept reply that no longer parses, and then asks for the full answer", async () => {
    const { requester, tags } = bench([full("7", "a"), answer(304), full("7", "a")]);
    const reader = createDocumentReader<number>(requester, { keep: "reply" });
    await reader.get(ask());
    expect(await reader.get(ask("/a", () => MALFORMED_BODY))).toMatchObject({ ok: false, failure: { message: expect.stringContaining("no earlier full answer") } });
    expect(await reader.get(ask())).toMatchObject({ ok: true, value: 7, status: 200 });
    expect(tags()).toEqual([undefined, "a", undefined]);
  });

  it("makes an observation of the answer with no secret in its URL", async () => {
    const { requester } = bench([full("7", "a")], ["s3cret"]);
    const read = await createDocumentReader<number>(requester, { keep: "value" }).get(ask("/a?key=s3cret"));
    if (!read.ok) throw new Error(read.failure.message);
    const part = { contentType: "application/json", body: "7" };
    const own = read.observation(part);
    expect(JSON.stringify([own, read.url])).not.toContain("s3cret");
    expect(own).toEqual({
      id: observationId({ source: SOURCE, contentType: part.contentType, url: read.url, body: "7" }),
      source: SOURCE,
      fetched: START + 10,
      ...part,
      transport: { url: read.url, status: 200, latency: 10 },
    });
    const stable = read.observation({ ...part, idUrl: URL_A });
    expect(stable).toEqual({ ...own, id: observationId({ source: SOURCE, contentType: part.contentType, url: URL_A, body: "7" }) });
  });

  it("sends a body as a POST with no condition", async () => {
    const { requester, sent, tags } = bench([full("7", "a"), full("8", "b")]);
    const reader = createDocumentReader<number>(requester, { keep: "value" });
    for (const value of [7, 8]) expect(await reader.get({ ...ask(), body: "{}" })).toMatchObject({ ok: true, value });
    expect(sent.map(({ method, body }) => [method, body])).toEqual([["POST", "{}"], ["POST", "{}"]]);
    expect(tags()).toEqual([undefined, undefined]);
  });

  it("throws only at the abort of the caller", async () => {
    const own = new AbortController();
    own.abort(new Error("the program stops"));
    await expect(createDocumentReader<number>(bench([full("7", "a")]).requester, { keep: "value" }).get(ask(), own.signal)).rejects.toThrow("the program stops");
  });
});

describe("a reader of changes", () => {
  it("gives no value after a 304, and gives a failure for a 304 with no earlier document", async () => {
    const { requester, tags } = bench([answer(304), full("7", "a"), answer(304), full("cut", "b"), full("8", "c")]);
    const reader = createChangeReader<number>(requester);
    const reads = [];
    for (let n = 0; n < 5; n += 1) reads.push(await reader.get(ask()));
    expect(reads.map((read) => (read.ok ? [read.value, read.status] : read.failure.kind))).toEqual(["network", [7, 200], [undefined, 304], "network", [8, 200]]);
    expect(tags()).toEqual([undefined, undefined, "a", "a", undefined]);
  });
});

describe("the name of a document in a failure", () => {
  it("replaces the URL in the text of a bad body and of a 304 with no document", async () => {
    const { requester } = bench([full("cut", "a"), answer(304)]);
    const reader = createDocumentReader<number>(requester, { keep: "value" });
    const messages = [];
    for (let n = 0; n < 2; n += 1) {
      const read = await reader.get({ ...ask(), shown: "the document of a network" });
      messages.push(read.ok ? undefined : read.failure.message);
    }
    expect(messages).toEqual(["truncated or malformed body: the document of a network", "a 304 answer with no earlier full answer: the document of a network"]);
  });
});

describe("one read of a document with the copy of a store", () => {
  it("sends the validators of the copy, and gives the document of the copy after a 304", async () => {
    const { requester, tags } = bench([full("7", "a"), answer(304), answer(304)]);
    const first = await readDocument(requester, ask());
    expect(first).toMatchObject({ ok: true, value: 7 });
    expect(first).not.toHaveProperty("condition");
    const copied = await readDocument(requester, ask(), { condition: { etag: "z", digest: "0" }, document: async () => ({ value: 5 }) });
    expect(copied).toMatchObject({ ok: true, value: 5, status: 304, condition: { etag: "z" } });
    expect(copied).not.toHaveProperty("reply");
    const lost = await readDocument(requester, ask(), { condition: { etag: "z", digest: "0" }, document: () => undefined });
    expect(lost).toEqual({ ok: false, failure: { kind: "network", message: expect.stringContaining("no earlier full answer") } });
    expect(tags()).toEqual([undefined, "z", "z"]);
  });

  it("gives the failed request, and no request for a bad body", async () => {
    const { requester } = bench([answer(404), full("cut", "a")]);
    expect(await readDocument(requester, ask())).toMatchObject({ ok: false, failure: { kind: "refused" }, requested: { answer: { reply: { status: 404 } } } });
    expect(await readDocument(requester, ask())).not.toHaveProperty("requested");
  });
});

describe("parsedOr", () => {
  it("gives the value, or the bad body for `undefined`", () => {
    expect([parsedOr(0), parsedOr(undefined), parsedOr(undefined, { ok: false, kind: "server", message: "no" })]).toEqual([{ ok: true, value: 0 }, MALFORMED_BODY, { ok: false, kind: "server", message: "no" }]);
  });
});

describe("the maker of observations", () => {
  const body = '{"n":7}';
  const contentType = "application/json";

  it("gives the same observation as the facts of a document", async () => {
    const { requester } = bench([full("7", "a")]);
    const read = await readDocument(requester, ask());
    if (!read.ok) throw new Error("no document");
    const part = { contentType, body, idUrl: "https://api.test/series" };
    const { url, status, latency, fetched } = read;
    expect(createObserver(SOURCE, fetched, { url, status, latency })(part)).toEqual(read.observation(part));
  });

  it("makes the id from the URL of the answer, from the URL with no time, or from no URL", () => {
    const observe = createObserver(SOURCE, START, { url: URL_A, status: 200, latency: 10 });
    expect(observe({ contentType, body })).toEqual({
      id: observationId({ source: SOURCE, contentType, url: URL_A, body }),
      source: SOURCE,
      fetched: START,
      contentType,
      body,
      transport: { url: URL_A, status: 200, latency: 10 },
    });
    expect(observe({ contentType, body, idUrl: "https://api.test/series" })).toMatchObject({ id: observationId({ source: SOURCE, contentType, url: "https://api.test/series", body }), transport: { url: URL_A } });
    expect(createObserver(SOURCE, START, { latency: 10 })({ contentType, body }).id).toBe(observationId({ source: SOURCE, contentType, body }));
  });

  it("keeps the validators of a reply in the transport, and adds no field for an absent one", () => {
    expect(transportOf(answer(200, "", { etag: "a", "last-modified": "b" }), URL_A, 5)).toStrictEqual({ url: URL_A, status: 200, latency: 5, etag: "a", lastModified: "b" });
    expect(transportOf(answer(200), URL_A, 5)).toStrictEqual({ url: URL_A, status: 200, latency: 5 });
  });
});
