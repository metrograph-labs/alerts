/**
 * The fetch of a static GTFS feed: one conditional GET of its ZIP file through polite-crawler (AL-83). The reader of the
 * places (`staticPlaces`) reads the lines of the files of the archive with `zipLines`. It does not inflate a whole file.
 */

import type { FetchFailure, FetchSignal, SourceId } from "@mark1russell7/alerts";
import { acceptAny, createRequester, type Requester } from "@mark1russell7/alerts-fetch";
import { streamZipEntry } from "@mark1russell7/files/archive";
import { textLines } from "@mark1russell7/text/lines";
import type { Condition, Pace, Transport } from "polite-crawler/api";
import type { StaticLines } from "./static.ts";

/** The id of the requests of the static feeds in each message of polite-crawler. */
export const STATIC_SOURCE = "gtfs-static" as SourceId;

/** The longest time of one request of a static feed, in milliseconds. A ZIP file of a large network has tens of megabytes. */
export const STATIC_TIMEOUT_MS = 180_000;

/**
 * The largest ZIP file of a static feed: 64 MiB. The transport of the static feeds gets this limit. A larger file gives a
 * failure, and the reports of its feed keep no area. Thus one read cannot fill the memory of a small host.
 */
export const STATIC_MAX_BYTES: number = 64 * 1_048_576;

/** The longest line of a file of a static feed, in UTF-16 code units. */
export const STATIC_MAX_LINE = 65_536;

/** The result of one fetch of a static feed. */
export type StaticFetched =
  | {
      readonly ok: true;
      /** The bytes of the ZIP file, or `undefined` for a 304 answer: the file did not change. */
      readonly bytes: Uint8Array | undefined;
      /** The validators of the answer. The next fetch sends them. */
      readonly condition?: Condition;
    }
  | { readonly ok: false; readonly failure: FetchFailure };

/** The fetch of a static feed. It takes the URL and the validators of the last fetch. */
export type StaticFetch = (url: string, last: Condition | undefined, signal?: FetchSignal) => Promise<StaticFetched>;

/** The options of the fetch of the static feeds. */
export interface StaticFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. Its limit of bytes is the limit of a ZIP file. */
  readonly transport: Transport;
  /** The `User-Agent` header. */
  readonly userAgent: string;
  /** The longest time of one request, in milliseconds. The default is `STATIC_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
}

/**
 * This function makes the fetch of the static feeds. It makes one requester for each host, so each host keeps its pace.
 * The fetch does not throw for a failure of the server. It throws only when the signal of the caller aborts.
 *
 * - A 304 answer with validators gives no bytes. A 304 answer with no validators is a failure.
 * - A URL that is not https or http is a failure.
 */
export function createStaticFetch(options: StaticFetchOptions): StaticFetch {
  const requesters = new Map<string, Requester>();
  const requesterOf = (origin: string): Requester => {
    let requester = requesters.get(origin);
    if (requester === undefined) {
      requester = createRequester({
        source: STATIC_SOURCE,
        pace: options.pace,
        transport: options.transport,
        baseUrl: origin,
        // A server that gives its own type refuses an Accept with no `*/*` by a 406 (AL-284).
        headers: { accept: acceptAny("application/zip, application/octet-stream;q=0.9"), "user-agent": options.userAgent },
        timeoutMs: options.timeoutMs ?? STATIC_TIMEOUT_MS,
      });
      requesters.set(origin, requester);
    }
    return requester;
  };
  return async (url, last, signal) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      return { ok: false, failure: { kind: "server", message: "the URL of the static feed is not a URL" } };
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") return { ok: false, failure: { kind: "server", message: "the URL of the static feed is not https or http" } };
    const requester = requesterOf(target.origin);
    const full = `${requester.baseUrl}${target.pathname}${target.search}`;
    const conditions = new Map<string, Condition>();
    if (last !== undefined) conditions.set(full, last);
    const requested = await requester.get({ path: `${target.pathname}${target.search}`, what: "the static feed of a transit network", conditions, read: "bytes" }, signal);
    if (!requested.ok) return { ok: false, failure: requested.failure };
    const condition = conditions.get(full);
    if (requested.answer.classified.outcome === "not-modified") {
      if (last === undefined) return { ok: false, failure: { kind: "server", message: `a 304 answer with no earlier copy: ${full}` } };
      return { ok: true, bytes: undefined, ...(condition === undefined ? {} : { condition }) };
    }
    const bytes = requested.answer.reply.bytes;
    if (bytes === undefined) return { ok: false, failure: { kind: "server", message: `the answer has no bytes: ${full}` } };
    return { ok: true, bytes, ...(condition === undefined ? {} : { condition }) };
  };
}

/**
 * This function gives the lines of each file of a ZIP archive, for `staticPlaces`. It inflates one file at a time, in
 * chunks. A missing file or a bad archive throws an error with the cause, and `staticPlaces` gives it as a problem.
 */
export function zipLines(bytes: Uint8Array): StaticLines {
  return (file) => {
    const opened = streamZipEntry(bytes, file);
    if (!opened.ok) {
      const message = opened.error.message;
      return (async function* (): AsyncGenerator<string> {
        throw new Error(`the archive cannot give ${file}: ${message}`);
      })();
    }
    return textLines(turns(opened.chunks), { maxLineLength: STATIC_MAX_LINE });
  };
}

/**
 * This generator gives each chunk, and then waits for one turn of the event loop. The chunks of a stored file come with no
 * wait. Without the turn, the parse of a large file blocks the timers and the checks of the service.
 */
async function* turns(chunks: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  for await (const chunk of chunks) {
    yield chunk;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
