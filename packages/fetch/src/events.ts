/**
 * The stream part of the fetch package: a bounded read of a stream of server-sent events. A source polls the stream. Each fetch
 * opens it at the last event of the fetch before, reads up to the present, and closes it. Thus the runtime needs no open connection
 * between two fetches, and the server keeps the events of that time.
 *
 * The transport is a `Transport` of polite-crawler, so `createRequester` keeps the pace of the host and gives the failures.
 */

import { errorMessage } from "@mark1russell7/text";
import type { ServerSentEvent } from "@procedures/http";
import type { FetchLike, Transport } from "polite-crawler/api";

export type { ServerSentEvent } from "@procedures/http";

/** The largest event that the reader takes when the source gives none, in bytes. */
export const DEFAULT_EVENT_BYTES = 1_000_000;

/** The most bytes of the body of a refusal that the reader keeps. The status and a problem text need less. */
export const MAX_REFUSAL_BYTES = 65_536;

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
  /** The stream broke after one event or more. The field `cause` has the error. */
  | "cut"
  /** An event was larger than `maxEventBytes`. The same read from `lastId` meets it again, so start the next read after it. */
  | "too-large"
  | "none";

/** The facts of one read of a stream. */
export interface StreamRead {
  readonly end: StreamEnd;
  /** The count of the events that `take` has taken. */
  readonly events: number;
  /** The bytes of the body after the content coding. */
  readonly bytes: number;
  /** The id of the last event that `take` has taken. The header `last-event-id` of the next read has it. */
  readonly lastId?: string;
  /** The text of the error that ended the read, for the ends `cut` and `too-large`. */
  readonly cause?: string;
}

/**
 * The error of a read whose function `take` threw. The field `cause` has the error of `take`. The position in `read` is the last
 * event before the error, so a new read gives the same event again.
 */
export class StreamTakeError extends Error {
  override readonly name = "StreamTakeError";
  /** The facts of the read up to the error. */
  readonly read: Omit<StreamRead, "end" | "cause">;

  constructor(error: unknown, { events, bytes, lastId }: StreamRead) {
    super(`the function that takes the events threw at event ${String(events + 1)}: ${errorMessage(error)}`, { cause: error });
    this.read = { events, bytes, ...(lastId === undefined ? {} : { lastId }) };
  }
}

/** The options of one read of a stream. */
export interface EventStreamOptions {
  /** The function that opens the stream. The `fetch` of Node.js has this form. */
  readonly open: FetchLike;
  /**
   * This function takes one event. It gives `false` when the source has what it needs, and the read ends. An error of this function
   * ends the read, and `read` throws it.
   */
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
  /**
   * This function gives the facts of the read.
   *
   * @throws StreamTakeError when `take` threw. The request itself is a success, because the server has no fault.
   */
  readonly read: () => StreamRead;
}

/** The reader of the body of an answer. */
type BodyReader = ReturnType<NonNullable<Awaited<ReturnType<FetchLike>>["body"]>["getReader"]>;

/** This function tells if the parser refused an event because of its size. */
const isTooLarge = (error: unknown): boolean => error instanceof Error && "code" in error && error.code === "EVENT_TOO_LARGE";

/**
 * This function reads the text of a refusal, up to `MAX_REFUSAL_BYTES`. A body that breaks gives its text before the break, because
 * the status tells the failure.
 */
async function refusalText(reader: BodyReader): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  let left = MAX_REFUSAL_BYTES;
  try {
    while (left > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      const part = value.subarray(0, left);
      left -= part.byteLength;
      text += decoder.decode(part, { stream: true });
    }
  } catch {
    // The status of the answer tells the failure, and the text before the break can still tell its problem.
  }
  return text;
}

/**
 * This function makes the transport of one read. A read that reaches a limit is a success. A stream that breaks after one event is
 * a success too, because the next read continues at the last id. A stream that breaks before its first event throws. The body of the
 * reply is empty for a stream. For an answer with a different status, it is the start of the body of the answer.
 *
 * The facts of the read tell why it ended. An event that is too large and an error of `take` are no fault of the host. Thus the
 * request is a success, and the facts have the end `too-large`, or `read` throws the error.
 *
 * The first request loads `@procedures/http`, before it opens the stream. Thus a runtime that reads no stream does not hold
 * the package in its memory, and an open stream does not wait for the load.
 */
export function createEventStream(options: EventStreamOptions): EventStream {
  const { open, take, maxBytes, maxMs } = options;
  let state: StreamRead = { end: "none", events: 0, bytes: 0 };
  let thrown: StreamTakeError | undefined;

  /** This function gives one event to `take`. The position moves only after `take` has the event. */
  function takes(event: ServerSentEvent): boolean {
    let more: boolean;
    try {
      more = take(event);
    } catch (error) {
      thrown = new StreamTakeError(error, state);
      return false;
    }
    state = { ...state, events: state.events + 1, ...(event.id === undefined ? {} : { lastId: event.id }) };
    if (!more) state = { ...state, end: "taken" };
    return more;
  }

  const transport: Transport = async (exchange, signal) => {
    const { sseEvents } = await import("@procedures/http");
    const response = await open(exchange.url, { method: exchange.method, headers: { ...exchange.headers }, redirect: "manual", signal: signal ?? new AbortController().signal });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => (headers[name.toLowerCase()] = value));
    const reply = { status: response.status, statusText: response.statusText, headers };
    const reader = response.body?.getReader();
    const isStream = (headers["content-type"] ?? "").startsWith("text/event-stream");
    if (response.status === 200 && (reader === undefined || !isStream)) {
      await reader?.cancel();
      throw new Error("the answer is not a stream of events");
    }
    if (reader === undefined) return { ...reply, body: (await response.text()).slice(0, MAX_REFUSAL_BYTES) };

    const late = AbortSignal.timeout(maxMs);
    // The cancel of the reader ends a read that waits for bytes. The loop then sees the end of the stream.
    const stop = (): void => void reader.cancel().catch(() => {});
    late.addEventListener("abort", stop, { once: true });
    signal?.addEventListener("abort", stop, { once: true });
    async function* chunks(from: BodyReader): AsyncGenerator<Uint8Array> {
      for (;;) {
        const { done, value } = await from.read();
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
    try {
      if (response.status !== 200) {
        const body = await refusalText(reader);
        signal?.throwIfAborted();
        return { ...reply, body };
      }
      state = { ...state, end: "closed" };
      for await (const event of sseEvents(chunks(reader), options.maxEventBytes ?? DEFAULT_EVENT_BYTES)) if (!takes(event)) break;
    } catch (error) {
      const tooLarge = isTooLarge(error);
      // An error in the text of a refusal is no end of a stream.
      if (state.end !== "none") state = { ...state, end: tooLarge ? "too-large" : "cut", cause: errorMessage(signal?.aborted === true ? signal.reason : error) };
      signal?.throwIfAborted();
      if (!tooLarge && state.events === 0) throw error;
    } finally {
      late.removeEventListener("abort", stop);
      signal?.removeEventListener("abort", stop);
      stop();
    }
    if (signal?.aborted === true) {
      if (state.end === "closed") state = { ...state, end: "cut", cause: errorMessage(signal.reason) };
      throw signal.reason;
    }
    // A read that waits ends at the time limit as a stream that closed.
    if (late.aborted && state.end === "closed") state = { ...state, end: "time" };
    return { ...reply, body: "" };
  };
  const read = (): StreamRead => {
    if (thrown !== undefined) throw thrown;
    return state;
  };
  return { transport, read };
}
