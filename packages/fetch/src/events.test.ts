import { fakeClock } from "@mark1russell7/algebra/clock";
import { HostScheduler } from "polite-crawler/politeness";
import type { FetchLike } from "polite-crawler/api";
import type { SourceId } from "@mark1russell7/alerts";
import { describe, expect, it, vi } from "vitest";

import { createEventStream, MAX_REFUSAL_BYTES, StreamTakeError, type EventStreamOptions } from "./events.ts";
import { createRequester, problemDetail } from "./index.ts";

const event = (id: number, data = `{"n":${String(id)}}`): string => `event: message\nid: ${String(id)}\ndata: ${data}\n\n`;
const TEXT = [1, 2, 3, 4].map((id) => event(id, `é ${String(id)}`)).join("");
const BYTES = new TextEncoder().encode(TEXT);

/** This function gives a stream of the chunks. After them, the stream ends, breaks or stays open. */
function streamOf(chunks: readonly Uint8Array[], after: "end" | "break" | "wait") {
  const left = [...chunks];
  const seen = { cancelled: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = left.shift();
      if (next !== undefined) controller.enqueue(next);
      else if (after === "end") controller.close();
      else if (after === "break") controller.error(new Error("the connection broke"));
      else return new Promise<void>(() => {});
      return undefined;
    },
    cancel: () => void (seen.cancelled += 1),
  });
  return { stream, seen };
}

function split(size: number): Uint8Array[] {
  return Array.from({ length: Math.ceil(BYTES.length / size) }, (_, index) => BYTES.slice(index * size, (index + 1) * size));
}

async function readOf(body: ReadableStream<Uint8Array> | string, options: Partial<EventStreamOptions> = {}, init: ResponseInit = {}, signal?: AbortSignal) {
  const taken: string[] = [];
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const open: FetchLike = async (url, { headers }) => {
    requests.push({ url, headers });
    return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" }, ...init });
  };
  const stream = createEventStream({ open, take: ({ data }) => taken.push(data) > 0, maxBytes: 1_000_000, maxMs: 5000, ...options });
  const clock = { now: () => 0, sleep: async () => {} };
  const requester = createRequester({
    source: "sample" as SourceId,
    pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
    transport: stream.transport,
    baseUrl: "https://stream.example.org",
    headers: { "last-event-id": "0" },
    minIntervalMs: 0,
    detail: problemDetail,
  });
  const requested = await requester.send({ path: "/changes", what: "the changes" }, signal);
  return { requested, taken, requests, read: stream.read() };
}

const bytesOf = (...texts: string[]): Uint8Array[] => texts.map((text) => new TextEncoder().encode(text));

describe("createEventStream", () => {
  it("gives each event for each size of the chunks, also when a chunk cuts a character", async () => {
    for (let size = 1; size <= BYTES.length; size += 1) {
      const { taken, read, requested } = await readOf(streamOf(split(size), "end").stream);
      expect(taken, String(size)).toEqual(["é 1", "é 2", "é 3", "é 4"]);
      expect(read).toEqual({ end: "closed", events: 4, bytes: BYTES.length, lastId: "4" });
      expect(requested.ok).toBe(true);
    }
  });

  it("sends the headers of the requester, and closes the stream when the source has its event", async () => {
    const { stream, seen } = streamOf(split(10), "wait");
    const taken: string[] = [];
    const { read, requests } = await readOf(stream, { take: ({ data }) => (taken.push(data), taken.length < 2) });
    expect(taken).toEqual(["é 1", "é 2"]);
    expect(read).toMatchObject({ end: "taken", events: 2, lastId: "2" });
    expect(requests).toEqual([{ url: "https://stream.example.org/changes", headers: { "last-event-id": "0" } }]);
    expect(seen.cancelled).toBe(1);
  });

  it("stops at the limit of the bytes and at the limit of the time, with the events before the limit", async () => {
    const one = new TextEncoder().encode(event(1));
    const capped = await readOf(streamOf([one, one, one], "wait").stream, { maxBytes: one.length + 1 });
    expect(capped.read).toEqual({ end: "bytes", events: 2, bytes: 2 * one.length, lastId: "1" });
    const { stream, seen } = streamOf([one], "wait");
    const late = await readOf(stream, { maxMs: 30 });
    expect(late.read).toMatchObject({ end: "time", events: 1 });
    expect(late.requested.ok).toBe(true);
    expect(seen.cancelled).toBe(1);
  });

  it("keeps the events before a cut, and a cut before the first event is a failure", async () => {
    const cut = await readOf(streamOf([new TextEncoder().encode(event(7))], "break").stream);
    expect(cut.read).toMatchObject({ end: "cut", events: 1, lastId: "7" });
    expect(cut.requested.ok).toBe(true);
    const empty = await readOf(streamOf([], "break").stream);
    expect(empty.requested).toMatchObject({ ok: false, failure: { kind: "network" } });
    expect(empty.read).toEqual({ end: "cut", events: 0, bytes: 0, cause: "the connection broke" });
  });

  it("gives the failure of an answer that is not a stream", async () => {
    const page = await readOf("<html></html>", {}, { headers: { "content-type": "text/html" } });
    expect(page.requested).toMatchObject({ ok: false, failure: { kind: "network", message: expect.stringContaining("not a stream of events") } });
    const busy = await readOf("busy", {}, { status: 503 });
    expect(busy.requested).toMatchObject({ ok: false, failure: { kind: "server" } });
    expect(busy.read.end).toBe("none");
  });

  it("throws at the abort of the caller", async () => {
    const own = new AbortController();
    const { stream, seen } = streamOf([new TextEncoder().encode(event(1))], "wait");
    const read = readOf(stream, { take: () => (own.abort(new Error("the program stops")), true) }, {}, own.signal);
    await expect(read).rejects.toThrow("the program stops");
    expect(seen.cancelled).toBe(1);
  });

  it("gives the end and the cause of a read that the caller stops", async () => {
    for (const first of [[], [new TextEncoder().encode(event(1))]]) {
      const own = new AbortController();
      const stream = createEventStream({
        open: async () => new Response(streamOf(first, "wait").stream, { headers: { "content-type": "text/event-stream" } }),
        take: () => true,
        maxBytes: 1_000_000,
        maxMs: 5000,
      });
      setTimeout(() => own.abort(new Error("the program stops")), 20);
      await expect(stream.transport({ method: "GET", url: "https://stream.example.org/changes", headers: {}, body: null }, own.signal)).rejects.toThrow("the program stops");
      expect(stream.read()).toMatchObject({ end: "cut", events: first.length, cause: "the program stops" });
    }
  });

  it("gives an error of the user to the user, and keeps the position at the event before it", async () => {
    const broken = new TypeError("the user has a fault");
    const scheduler = new HostScheduler({ now: () => 0, sleep: async () => {} }, 1);
    for (const at of [1, 3]) {
      const { stream: body, seen } = streamOf(split(10), "wait");
      let count = 0;
      const stream = createEventStream({
        open: async () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
        take: () => {
          count += 1;
          if (count === at) throw broken;
          return true;
        },
        maxBytes: 1_000_000,
        maxMs: 5000,
      });
      const requester = createRequester({ source: "sample" as SourceId, pace: { scheduler, now: () => 0 }, transport: stream.transport, baseUrl: "https://stream.example.org", headers: {}, minIntervalMs: 0 });
      // The server has no fault, so the request is a success and the host does not rest.
      expect(await requester.send({ path: "/changes", what: "the changes" })).toMatchObject({ ok: true });
      let error: unknown;
      try {
        stream.read();
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toBeInstanceOf(StreamTakeError);
      const { cause, message, read } = error as StreamTakeError;
      expect(cause).toBe(broken);
      expect(message).toBe(`the function that takes the events threw at event ${String(at)}: the user has a fault`);
      expect(read).toEqual(at === 1 ? { events: 0, bytes: expect.any(Number) } : { events: 2, bytes: expect.any(Number), lastId: "2" });
      expect(count).toBe(at);
      expect(seen.cancelled).toBe(1);
    }
  });

  it("gives an event that is too large its own end, also as the first event", async () => {
    const large = event(2, "x".repeat(200));
    const second = await readOf(streamOf(bytesOf(event(1), large, event(3)), "end").stream, { maxEventBytes: 100 });
    expect(second.read).toMatchObject({ end: "too-large", events: 1, lastId: "1", cause: expect.stringContaining("more than 100 bytes") });
    const first = await readOf(streamOf(bytesOf(large, event(3)), "end").stream, { maxEventBytes: 100 });
    expect(first.requested.ok).toBe(true);
    expect(first.read).toMatchObject({ end: "too-large", events: 0, cause: expect.stringContaining("more than 100 bytes") });
    expect(first.read).not.toHaveProperty("lastId");
  });

  it("gives the error of a cut, and no cause for an end with no error", async () => {
    const cut = await readOf(streamOf(bytesOf(event(7)), "break").stream);
    expect(cut.read).toEqual({ end: "cut", events: 1, bytes: event(7).length, lastId: "7", cause: "the connection broke" });
    const closed = await readOf(streamOf(bytesOf(event(7)), "end").stream);
    expect(closed.read).not.toHaveProperty("cause");
  });

  it("keeps the start of the text of a refusal, and closes the rest of it", async () => {
    const detail = "the stream rests until noon";
    const small = await readOf(JSON.stringify({ detail }), {}, { status: 503 });
    expect(small.requested).toMatchObject({ ok: false, failure: { kind: "server", message: expect.stringContaining(detail) } });
    let sent = 0;
    const seen = { cancelled: 0 };
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 200) controller.error(new Error("the reader has no limit"));
        else controller.enqueue(new Uint8Array(10_000).fill(0x61));
      },
      cancel: () => void (seen.cancelled += 1),
    });
    const { requested } = await readOf(endless, {}, { status: 503 });
    const answer = requested.ok ? undefined : requested.answer;
    expect(answer?.reply.status).toBe(503);
    expect(answer?.reply.body).toBe("a".repeat(MAX_REFUSAL_BYTES));
    expect(sent).toBeLessThan(12);
    expect(seen.cancelled).toBe(1);
  });

  it("keeps the status of a refusal whose text breaks, waits or is not a stream", async () => {
    const broken = await readOf(streamOf(bytesOf("busy"), "break").stream, {}, { status: 503 });
    expect(broken.requested).toMatchObject({ ok: false, failure: { kind: "server" }, answer: { reply: { status: 503, body: "busy" } } });
    const letter = new TextEncoder().encode("é");
    const split = await readOf(streamOf([letter.subarray(0, 1), letter.subarray(1)], "end").stream, {}, { status: 503 });
    expect(split.requested).toMatchObject({ ok: false, answer: { reply: { body: "é" } } });
    const waits = streamOf(bytesOf("busy"), "wait");
    const late = await readOf(waits.stream, { maxMs: 30 }, { status: 503 });
    expect(late.requested).toMatchObject({ ok: false, failure: { kind: "server" }, answer: { reply: { body: "busy" } } });
    expect(waits.seen.cancelled).toBe(1);
    const plain = { status: 503, statusText: "", headers: new Headers(), text: async () => "b".repeat(MAX_REFUSAL_BYTES + 5) };
    const text = await readOf("", { open: async () => plain });
    expect(text.requested).toMatchObject({ ok: false, answer: { reply: { body: "b".repeat(MAX_REFUSAL_BYTES) } } });
  });

  it("throws at the abort of the caller during the text of a refusal", async () => {
    const own = new AbortController();
    const { stream } = streamOf(bytesOf("busy"), "wait");
    const read = readOf(stream, {}, { status: 503 }, own.signal);
    setTimeout(() => own.abort(new Error("the program stops")), 20);
    await expect(read).rejects.toThrow("the program stops");
  });

  it("closes the body of an answer with a different type, and refuses an answer with no body", async () => {
    const { stream, seen } = streamOf(bytesOf("<html>"), "wait");
    const page = await readOf(stream, {}, { headers: { "content-type": "text/html" } });
    expect(page.requested).toMatchObject({ ok: false, failure: { message: expect.stringContaining("not a stream of events") } });
    expect(seen.cancelled).toBe(1);
    const none = { status: 200, statusText: "", headers: new Headers({ "content-type": "text/event-stream" }), text: async () => "" };
    const empty = await readOf("", { open: async () => none });
    expect(empty.requested).toMatchObject({ ok: false, failure: { message: expect.stringContaining("not a stream of events") } });
  });

  it("does not follow a redirect, and leaves no listener on the signal", async () => {
    const own = new AbortController();
    const [added, removed] = [vi.spyOn(own.signal, "addEventListener"), vi.spyOn(own.signal, "removeEventListener")];
    const inits: Parameters<FetchLike>[1][] = [];
    for (const status of [200, 503]) {
      const stream = createEventStream({
        open: async (_url, init) => (inits.push(init), new Response(TEXT, { status, headers: { "content-type": "text/event-stream" } })),
        take: () => true,
        maxBytes: 1_000_000,
        maxMs: 5000,
      });
      await stream.transport({ method: "GET", url: "https://stream.example.org/changes", headers: {}, body: null }, own.signal);
    }
    expect(inits.map(({ redirect, method, signal }) => [redirect, method, signal])).toEqual([["manual", "GET", own.signal], ["manual", "GET", own.signal]]);
    expect(added).toHaveBeenCalledTimes(2);
    expect(removed.mock.calls.map(([type, listener]) => [type, listener])).toEqual(added.mock.calls.map(([type, listener]) => [type, listener]));
  });

  it("sends the body of a POST, and uses the smaller limit of bytes of the exchange", async () => {
    const inits: Parameters<FetchLike>[1][] = [];
    const open: FetchLike = async (_url, init) => (inits.push(init), new Response(streamOf(split(10), "wait").stream, { headers: { "content-type": "text/event-stream" } }));
    const post = createEventStream({ open, take: () => true, maxBytes: 1_000_000, maxMs: 5000 });
    await post.transport({ method: "POST", url: "https://stream.example.org/search", headers: {}, body: '{"q":1}', maxBytes: 20 }, undefined);
    expect(post.read()).toMatchObject({ end: "bytes", bytes: 20 });
    const get = createEventStream({ open, take: () => true, maxBytes: 20, maxMs: 5000 });
    await get.transport({ method: "GET", url: "https://stream.example.org/search", headers: {}, body: null, maxBytes: 1_000_000 }, undefined);
    expect(get.read()).toMatchObject({ end: "bytes", bytes: 20 });
    expect(inits.map((init) => init.body)).toEqual(['{"q":1}', undefined]);
  });

  it.each([
    ["Text/Event-Stream", true],
    [" text/event-stream ;charset=utf-8", true],
    ["text/event-stream2", false],
    ["text/event-stream-x; charset=utf-8", false],
  ])("compares the whole content type %j with no regard to its case", async (type, isStream) => {
    const response = { status: 200, statusText: "", headers: { forEach: (take: (value: string, name: string) => void) => take(type, "Content-Type") }, body: new Response(TEXT).body!, text: async () => TEXT };
    const { requested } = await readOf("", { open: async () => response });
    expect(requested.ok).toBe(isStream);
  });

  it("removes the last id when the server clears it with an empty field", async () => {
    const cleared = await readOf(streamOf(bytesOf(event(1), "id:\ndata: a\n\n"), "end").stream);
    expect(cleared.read).toEqual({ end: "closed", events: 2, bytes: event(1).length + 13 });
    // An event with no `id` field keeps the id in force.
    const kept = await readOf(streamOf(bytesOf(event(1), "data: a\n\n"), "end").stream);
    expect(kept.read).toMatchObject({ events: 2, lastId: "1" });
  });

  it("gives an answer 204 its own end, and refuses each other success that is not a stream", async () => {
    const stopped = await readOf("", { open: async () => new Response(null, { status: 204 }) });
    expect(stopped.requested).toMatchObject({ ok: true, answer: { reply: { status: 204, body: "" } } });
    expect(stopped.read).toEqual({ end: "stopped", events: 0, bytes: 0 });
    const { stream, seen } = streamOf(split(10), "wait");
    const part = await readOf(stream, {}, { status: 206 });
    expect(part.requested).toMatchObject({ ok: false, failure: { kind: "network", message: expect.stringContaining("not a stream of events") } });
    expect(seen.cancelled).toBe(1);
  });

  it.each([{ maxMs: 0 }, { maxMs: Number.NaN }, { maxMs: 2 ** 31 }, { maxBytes: 0 }, { maxBytes: Number.NaN }, { maxBytes: 1.5 }, { maxEventBytes: -1 }, { maxEventBytes: Number.NaN }])(
    "refuses %j at the start",
    (options) => {
      expect(() => createEventStream({ open: fetch, take: () => true, maxBytes: 1000, maxMs: 1000, ...options })).toThrow(RangeError);
    },
  );

  it("ends the read on its clock, and stops the timer of each read", async () => {
    const clock = fakeClock();
    await readOf(streamOf(split(10), "end").stream, { clock });
    expect(clock.pending).toBe(0);
    const late = readOf(streamOf(split(10), "wait").stream, { clock, maxMs: 60_000 });
    await vi.waitFor(() => expect(clock.pending).toBe(1));
    await clock.advance(60_000);
    expect((await late).read).toMatchObject({ end: "time" });
    expect(clock.pending).toBe(0);
  });
});
