/**
 * The fetch function of the press releases of the Federal Reserve Board. Each fetch is one conditional GET of each feed through
 * polite-crawler. A request holds no place and no query.
 *
 * Two fetches of one release give one body, and thus one observation id. A failure of one feed does not lose the releases of
 * the other feed: the outcome is then not complete. The fetch fails when no feed answers.
 */

import { observationId, type FetchFailure, type FetchOutcome, type FetchSignal, type Observation } from "@mark1russell7/alerts";
import { acceptAny, createRequester, type RequestLimits } from "@mark1russell7/alerts-fetch";
import { readFeed, type FeedEntry } from "@mark1russell7/alerts-format-cap";
import { plainText } from "@mark1russell7/text/plain-text";
import type { Condition, Pace, Transport } from "polite-crawler/api";

import { RELEASE_LIFE_MS, SOURCE_ID, type ReleaseBody } from "./map.ts";
import { FEEDS, type FeedName } from "./release.ts";

/** The base URL of the feeds. */
export const FED_BASE_URL = "https://www.federalreserve.gov";

/** The content type of each observation: the JSON of one `ReleaseBody`. */
export const RELEASE_CONTENT_TYPE = "application/json";

/** The options of the fetch function. */
export interface FedFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The base URL. The default is `FED_BASE_URL`. A test gives a different URL. */
  readonly baseUrl?: string;
  /** The shortest time between two requests to the host, in milliseconds. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/** This function gives the path of a feed. */
export function feedPath(feed: FeedName): string {
  return `/feeds/${feed}.xml`;
}

/** This function gives the body of one entry, or `undefined` for an entry with no id, no title or no valid time. */
export function releaseBody(feed: FeedName, entry: FeedEntry): ReleaseBody | undefined {
  const key = entry.link ?? entry.id;
  const title = plainText(entry.title);
  const time = entry.updated === undefined ? Number.NaN : Date.parse(entry.updated);
  if (key === undefined || title === undefined || !Number.isFinite(time)) return undefined;
  const summary = plainText(entry.summary);
  return { feed, key, title, time: new Date(time).toISOString(), ...(summary === undefined ? {} : { summary }) };
}

/** The read of one feed: its releases, or the failure. */
type FeedRead = { readonly ok: true; readonly url: string; readonly status: number; readonly latency: number; readonly releases: readonly ReleaseBody[]; readonly whole: boolean } | { readonly ok: false; readonly failure: FetchFailure };

/**
 * This function makes the fetch function. The fetch does not throw for a failure of the source: it gives `{ ok: false }`. It throws only
 * when the signal of the caller aborts. A 304 answer gives the releases of the last full answer again.
 */
export function createFedFetch(options: FedFetchOptions): (signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: SOURCE_ID,
    pace: options.pace,
    transport: options.transport,
    baseUrl: options.baseUrl ?? FED_BASE_URL,
    headers: { accept: acceptAny("application/rss+xml, application/xml;q=0.9, text/xml;q=0.8"), "user-agent": options.userAgent },
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    limits: options.limits,
  });
  const conditions = new Map<string, Condition>();
  const kept = new Map<FeedName, { readonly releases: readonly ReleaseBody[]; readonly whole: boolean }>();

  async function readOne(feed: FeedName, signal: FetchSignal | undefined): Promise<FeedRead> {
    const requested = await requester.get({ path: feedPath(feed), what: `the feed ${feed}`, conditions }, signal);
    if (!requested.ok) return { ok: false, failure: requested.failure };
    const { url, answer, latency } = requested;
    if (answer.classified.outcome === "not-modified") {
      const last = kept.get(feed);
      if (last !== undefined) return { ok: true, url, status: 304, latency, ...last };
      conditions.delete(url);
      return { ok: false, failure: { kind: "network", message: `a 304 answer with no earlier full answer: ${url}` } };
    }
    const read = readFeed(answer.reply.body);
    if (!read.ok || read.entries.length === 0) {
      // A body that is not the feed must not be the base of a later 304.
      conditions.delete(url);
      const failure: FetchFailure = !read.ok && read.malformed ? { kind: "network", message: `truncated or malformed feed: ${url}` } : { kind: "server", message: `the answer is not a feed with releases: ${url}` };
      return { ok: false, failure };
    }
    const releases = read.entries.flatMap((entry) => releaseBody(feed, entry) ?? []);
    const whole = releases.length === read.entries.length;
    kept.set(feed, { releases, whole });
    return { ok: true, url, status: answer.reply.status, latency, releases, whole };
  }

  return async (signal) => {
    const observations: Observation[] = [];
    let failure: FetchFailure | undefined;
    let answered = 0;
    let whole = true;
    for (const feed of FEEDS) {
      const read = await readOne(feed, signal);
      if (!read.ok) {
        failure ??= read.failure;
        continue;
      }
      answered += 1;
      whole &&= read.whole;
      const fetched = options.pace.now();
      for (const release of read.releases) {
        if (fetched - Date.parse(release.time) >= RELEASE_LIFE_MS) continue;
        const body = JSON.stringify(release);
        const id = observationId({ source: SOURCE_ID, contentType: RELEASE_CONTENT_TYPE, url: read.url, body });
        observations.push({ id, source: SOURCE_ID, fetched, contentType: RELEASE_CONTENT_TYPE, body, transport: { url: read.url, status: read.status, latency: read.latency } });
      }
    }
    if (failure !== undefined && answered === 0) return { ok: false, failure };
    return { ok: true, observations, complete: failure === undefined && whole };
  };
}
