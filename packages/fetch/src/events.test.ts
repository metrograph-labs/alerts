import { HostScheduler } from "polite-crawler/politeness";
import type { FetchLike } from "polite-crawler/api";
import type { SourceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";

import { createEventStream, type EventStreamOptions } from "./events.ts";
import { createRequester } from "./index.ts";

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
  });
  const requested = await requester.get({ path: "/changes", what: "the changes" }, signal);
  return { requested, taken, requests, read: stream.read() };
}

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
});
