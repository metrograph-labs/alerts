/**
 * The fetch function of the press releases of the Federal Reserve Board. Each fetch is one conditional GET of each feed through
 * polite-crawler. A request holds no place and no query.
 *
 * Two fetches of one release give one body, and thus one observation id. A failure of one feed does not lose the releases of
 * the other feed: the outcome is then not complete. The fetch fails when no feed answers.
 */

import { type FetchFailure, type FetchOutcome, type FetchSignal, type Observation } from "@mark1russell7/alerts";
import { acceptAny, createDocumentReader, createRequester, type DocumentAnswer, MALFORMED_BODY, type RequestLimits } from "@mark1russell7/alerts-fetch";
import { readFeed, type FeedEntry } from "@mark1russell7/alerts-format-cap";
import { plainText } from "@mark1russell7/text/plain-text";
import type { Pace, Transport } from "polite-crawler/api";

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

/** The releases of one feed. */
interface FeedReleases {
  readonly releases: readonly ReleaseBody[];
  /** True: each entry of the feed is a release. */
  readonly whole: boolean;
}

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
  const reader = createDocumentReader<FeedReleases>(requester, { keep: "value" });

  const readOne = (feed: FeedName, signal: FetchSignal | undefined): Promise<DocumentAnswer<FeedReleases>> =>
    reader.get(
      {
        path: feedPath(feed),
        what: `the feed ${feed}`,
        parse: ({ body }) => {
          const read = readFeed(body);
          if (!read.ok && read.malformed) return MALFORMED_BODY;
          if (!read.ok || read.entries.length === 0) return { ok: false, kind: "server", message: "the answer is not a feed with releases" };
          const releases = read.entries.flatMap((entry) => releaseBody(feed, entry) ?? []);
          return { ok: true, value: { releases, whole: releases.length === read.entries.length } };
        },
      },
      signal,
    );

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
      whole &&= read.value.whole;
      const live = read.value.releases.filter((release) => read.fetched - Date.parse(release.time) < RELEASE_LIFE_MS);
      observations.push(...live.map((release) => read.observation({ contentType: RELEASE_CONTENT_TYPE, body: JSON.stringify(release) })));
    }
    if (failure !== undefined && answered === 0) return { ok: false, failure };
    return { ok: true, observations, complete: failure === undefined && whole };
  };
}
