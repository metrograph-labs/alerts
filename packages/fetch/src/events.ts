/**
 * The stream part of the fetch package: a bounded read of a stream of server-sent events. A source polls the stream. Each fetch
 * opens it at the last event of the fetch before, reads up to the present, and closes it. Thus the runtime needs no open connection
 * between two fetches, and the server keeps the events of that time.
 *
 * The transport is a `Transport` of polite-crawler, so `createRequester` keeps the pace of the host and gives the failures.
 */

import type { Clock } from "@mark1russell7/algebra/clock";
import { errorMessage } from "@mark1russell7/text";
import type { ServerSentEvent } from "@procedures/http";
import type { FetchLike, Transport } from "polite-crawler/api";

import { countOf, timerMs } from "./checks.ts";
import { MAX_REFUSAL_BYTES } from "./failure.ts";
import { timeLimit } from "./pace.ts";

export type { ServerSentEvent } from "@procedures/http";
export { MAX_REFUSAL_BYTES } from "./failure.ts";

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
  /** The server answered 204: it has no stream, and it asks the client not to open it again. */
  | "stopped"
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
  /**
   * The id of the last event that `take` has taken. The header `last-event-id` of the next read has it. It is absent when the server
   * cleared the id with an empty `id` field: the next read then starts with no header.
   */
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
  /**
   * The bytes of the body at which the read ends. The read takes the whole chunk that reaches this count, so `bytes` of the facts can
   * be larger by a part of one chunk. An exchange with a smaller `maxBytes` uses that count.
   */
  readonly maxBytes: number;
  /** The longest time of the read after the headers, in milliseconds. Give the requester a longer time limit. */
  readonly maxMs: number;
  /** The clock of `maxMs`. The default is the real timer. */
  readonly clock?: Clock | undefined;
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
 * request is a success, and the facts have the end `too-large`, or `read` throws the error. An answer 204 is a success with the end
 * `stopped`. Each other success that is not a stream of events throws.
 *
 * The transport sends the body of a POST. It reads each answer as a stream, so the field `read` of an exchange has no effect.
 *
 * The first request loads `@procedures/http`, before it opens the stream. Thus a runtime that reads no stream does not hold
 * the package in its memory, and an open stream does not wait for the load.
 *
 * @throws RangeError for a limit that is not a number above 0.
 */
export function createEventStream(options: EventStreamOptions): EventStream {
  const { open, take, clock } = options;
  const maxBytes = countOf("maxBytes", options.maxBytes);
  const maxMs = timerMs("maxMs", options.maxMs);
  const maxEventBytes = countOf("maxEventBytes", options.maxEventBytes ?? DEFAULT_EVENT_BYTES);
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
    // The parser gives the id in force at each event, also when the event has no `id` field. Thus no id is an id that the server cleared.
    const { lastId: _before, ...facts } = state;
    state = { ...facts, events: state.events + 1, ...(event.id === undefined ? {} : { lastId: event.id }) };
    if (!more) state = { ...state, end: "taken" };
    return more;
  }

  const transport: Transport = async (exchange, signal) => {
    const { sseEvents } = await import("@procedures/http");
    const response = await open(exchange.url, {
      method: exchange.method,
      headers: { ...exchange.headers },
      ...(exchange.body === null ? {} : { body: exchange.body }),
      redirect: "manual",
      signal: signal ?? new AbortController().signal,
    });
    const most = Math.min(maxBytes, exchange.maxBytes ?? maxBytes);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => (headers[name.toLowerCase()] = value));
    const reply = { status: response.status, statusText: response.statusText, headers };
    const reader = response.body?.getReader();
    if (response.status === 204) {
      state = { ...state, end: "stopped" };
      return { ...reply, body: "" };
    }
    const type = (headers["content-type"] ?? "").split(";", 1)[0]!.trim().toLowerCase();
    if (response.status >= 200 && response.status < 300 && (response.status !== 200 || reader === undefined || type !== "text/event-stream")) {
      await reader?.cancel();
      throw new Error("the answer is not a stream of events");
    }
    if (reader === undefined) return { ...reply, body: (await response.text()).slice(0, MAX_REFUSAL_BYTES) };

    // The cancel of the reader ends a read that waits for bytes. The loop then sees the end of the stream.
    const stop = (): void => void reader.cancel().catch(() => {});
    const late = timeLimit(clock, maxMs);
    late.signal.addEventListener("abort", stop, { once: true });
    signal?.addEventListener("abort", stop, { once: true });
    async function* chunks(from: BodyReader): AsyncGenerator<Uint8Array> {
      for (;;) {
        const { done, value } = await from.read();
        if (done) return;
        if (value === undefined) continue;
        state = { ...state, bytes: state.bytes + value.byteLength };
        yield value;
        if (state.bytes >= most) {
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
      for await (const event of sseEvents(chunks(reader), maxEventBytes)) if (!takes(event)) break;
    } catch (error) {
      const tooLarge = isTooLarge(error);
      // An error in the text of a refusal is no end of a stream.
      if (state.end !== "none") state = { ...state, end: tooLarge ? "too-large" : "cut", cause: errorMessage(signal?.aborted === true ? signal.reason : error) };
      signal?.throwIfAborted();
      if (!tooLarge && state.events === 0) throw error;
    } finally {
      late.stop();
      late.signal.removeEventListener("abort", stop);
      signal?.removeEventListener("abort", stop);
      stop();
    }
    if (signal?.aborted === true) {
      if (state.end === "closed") state = { ...state, end: "cut", cause: errorMessage(signal.reason) };
      throw signal.reason;
    }
    // A read that waits ends at the time limit as a stream that closed.
    if (late.signal.aborted && state.end === "closed") state = { ...state, end: "time" };
    return { ...reply, body: "" };
  };
  const read = (): StreamRead => {
    if (thrown !== undefined) throw thrown;
    return state;
  };
  return { transport, read };
}
