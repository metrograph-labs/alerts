/**
 * The stream part of the fetch package: a bounded read of a stream of server-sent events. A source polls the stream. Each fetch
 * opens it at the last event of the fetch before, reads up to the present, and closes it. Thus the runtime needs no open connection
 * between two fetches, and the server keeps the events of that time.
 *
 * The transport is a `Transport` of polite-crawler, so `createRequester` keeps the pace of the host and gives the failures.
 */

import type { ServerSentEvent } from "@procedures/http";
import type { FetchLike, Transport } from "polite-crawler/api";

export type { ServerSentEvent } from "@procedures/http";

/** The largest event that the reader takes when the source gives none, in bytes. */
export const DEFAULT_EVENT_BYTES = 1_000_000;

/** Why one read of a stream ended. The value `none` tells that no stream opened. */
export type StreamEnd =
  /** The source took the event that it looked for. */
  | "taken"
  /** The read reached its limit of bytes. */
  | "bytes"
  /** The read reached its limit of time. */
  | "time"
  /** The server closed the stream. */
  | "closed"
  /** The stream broke after one event or more. */
  | "cut"
  | "none";

/** The facts of one read of a stream. */
export interface StreamRead {
  readonly end: StreamEnd;
  /** The count of the events. */
  readonly events: number;
  /** The bytes of the body after the content coding. */
  readonly bytes: number;
  /** The id of the last event. The header `last-event-id` of the next read has it. */
  readonly lastId?: string;
}

/** The options of one read of a stream. */
export interface EventStreamOptions {
  /** The function that opens the stream. The `fetch` of Node.js has this form. */
  readonly open: FetchLike;
  /** This function takes one event. It gives `false` when the source has what it needs, and the read ends. */
  readonly take: (event: ServerSentEvent) => boolean;
  /** The most bytes of the body. */
  readonly maxBytes: number;
  /** The longest time of the read after the headers, in milliseconds. Give the requester a longer time limit. */
  readonly maxMs: number;
  /** The largest event, in bytes. The default is `DEFAULT_EVENT_BYTES`. */
  readonly maxEventBytes?: number;
}

/** One read of a stream: the transport for one request, and the facts of the read after it. */
export interface EventStream {
  readonly transport: Transport;
  /** This function gives the facts of the read. */
  readonly read: () => StreamRead;
}

/**
 * This function makes the transport of one read. A read that reaches a limit is a success. A stream that breaks after one event is
 * a success too, because the next read continues at the last id. A stream that breaks before its first event throws. The body of the
 * reply is empty for a stream. For an answer with a different status, it is the body of the answer.
 *
 * The first request loads `@procedures/http`, before it opens the stream. Thus a runtime that reads no stream does not hold
 * the package in its memory, and an open stream does not wait for the load.
 */
export function createEventStream(options: EventStreamOptions): EventStream {
  const { open, take, maxBytes, maxMs } = options;
  let state: StreamRead = { end: "none", events: 0, bytes: 0 };

  const transport: Transport = async (exchange, signal) => {
    const { sseEvents } = await import("@procedures/http");
    const response = await open(exchange.url, { method: exchange.method, headers: { ...exchange.headers }, redirect: "manual", signal: signal ?? new AbortController().signal });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => (headers[name.toLowerCase()] = value));
    const reply = { status: response.status, statusText: response.statusText, headers };
    if (response.status !== 200) return { ...reply, body: await response.text() };
    const body = response.body;
    if (body === undefined || body === null || !(headers["content-type"] ?? "").startsWith("text/event-stream")) {
      await body?.getReader().cancel();
      throw new Error("the answer is not a stream of events");
    }

    const reader = body.getReader();
    const late = AbortSignal.timeout(maxMs);
    // The cancel of the reader ends a read that waits for bytes. The loop then sees the end of the stream.
    const stop = (): void => void reader.cancel().catch(() => {});
    late.addEventListener("abort", stop, { once: true });
    signal?.addEventListener("abort", stop, { once: true });
    async function* chunks(): AsyncGenerator<Uint8Array> {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        if (value === undefined) continue;
        state = { ...state, bytes: state.bytes + value.byteLength };
        yield value;
        if (state.bytes >= maxBytes) {
          state = { ...state, end: "bytes" };
          return;
        }
      }
    }
    state = { ...state, end: "closed" };
    try {
      for await (const event of sseEvents(chunks(), options.maxEventBytes ?? DEFAULT_EVENT_BYTES)) {
        state = { ...state, events: state.events + 1, ...(event.id === undefined ? {} : { lastId: event.id }) };
        if (!take(event)) {
          state = { ...state, end: "taken" };
          break;
        }
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (!late.aborted && state.events === 0) throw error;
      state = { ...state, end: "cut" };
    } finally {
      late.removeEventListener("abort", stop);
      signal?.removeEventListener("abort", stop);
      stop();
    }
    signal?.throwIfAborted();
    if (late.aborted && state.end !== "taken" && state.end !== "bytes") state = { ...state, end: "time" };
    return { ...reply, body: "" };
  };
  return { transport, read: () => state };
}
