/**
 * The fetch function of the feed of Azure Status. It reads the RSS feed through polite-crawler. The request holds no
 * place and no query.
 *
 * The source is a snapshot. The feed holds one item for each incident that has not ended. Each item gives one body. An
 * incident that ends leaves the feed, and thus the list.
 */

import { type FetchOutcome, type FetchSignal, type Watch } from "@mark1russell7/alerts";
import { createDocumentReader, createRequester, MALFORMED_BODY, type RequestLimits } from "@mark1russell7/alerts-fetch";
import { readFeed, type FeedEntry } from "@mark1russell7/alerts-news-reader/feed";
import type { Pace, Transport } from "polite-crawler/api";

import { AZURE_BASE, AZURE_SOURCE, FEED_PATH } from "./feed.ts";

/** The longest time of one request when the source gives none, in milliseconds. */
export const FEED_TIMEOUT_MS = 30_000;

/** The media type of each observation: the fetch gives each incident as JSON. */
export const INCIDENT_CONTENT_TYPE = "application/json";

/** The options of the fetch function of the feed. */
export interface AzureFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The shortest time between two requests to the host, in milliseconds. The default is 1000. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is `FEED_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/** The input of the fetch function, as the contract gives it. */
export interface AzureFetchInput {
  readonly watch: Watch;
}

/** The incidents of one feed. */
export interface Incidents {
  /** The body of each item, in the order of the feed. An item with no `guid` gives its own body, with no key. */
  readonly bodies: readonly string[];
  /** True: each item has a `guid`. */
  readonly complete: boolean;
}

/** This function gives the body of one item with a `guid`: its key, its title, its link, its time, its categories and its text. */
function incidentBody(key: string, entry: FeedEntry): string {
  return JSON.stringify({
    key,
    ...(entry.title === undefined ? {} : { title: entry.title }),
    ...(entry.link === undefined ? {} : { link: entry.link }),
    ...(entry.updated === undefined ? {} : { published: entry.updated }),
    categories: entry.categories ?? [],
    ...(entry.summary === undefined ? {} : { description: entry.summary }),
  });
}

/**
 * This function gives the bodies of the items of a feed: one body for each `guid`. Two equal `guid` values give one
 * body, the first. An item with no `guid` gives its own body with no key, and `complete` false. Then the map tells of the change.
 */
export function incidentBodies(entries: readonly FeedEntry[]): Incidents {
  const seen = new Set<string>();
  const bodies: string[] = [];
  let complete = true;
  for (const entry of entries) {
    if (entry.id === undefined) {
      bodies.push(JSON.stringify(entry));
      complete = false;
      continue;
    }
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    bodies.push(incidentBody(entry.id, entry));
  }
  return { bodies, complete };
}

/**
 * This function makes the fetch function of the feed. The fetch does not throw for a failure of the source: it gives
 * `{ ok: false }`. It throws only when the signal of the caller aborts.
 *
 * Each fetch is one GET. The feed host sends no `ETag` and no `Last-Modified` date, so each answer is a full answer. The
 * outcome has no time of the data: the `lastBuildDate` of the feed is the time of the build, not of the data.
 */
export function createAzureFetch(options: AzureFetchOptions): (input: AzureFetchInput, signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: AZURE_SOURCE,
    pace: options.pace,
    transport: options.transport,
    baseUrl: AZURE_BASE,
    headers: { accept: "application/rss+xml, text/xml;q=0.9, application/xml;q=0.8", "user-agent": options.userAgent },
    timeoutMs: options.timeoutMs ?? FEED_TIMEOUT_MS,
    limits: options.limits,
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
  });
  // The server gives no validators, so the reader keeps nothing.
  const reader = createDocumentReader<{ readonly bodies: readonly string[]; readonly complete: boolean }>(requester, { keep: "nothing" });

  return async (_input, signal) => {
    const document = await reader.get(
      {
        path: FEED_PATH,
        what: "the RSS feed of Azure Status",
        parse: ({ body }) => {
          const read = readFeed(body);
          if (!read.ok) return read.malformed ? MALFORMED_BODY : { ok: false, kind: "server", message: `the answer is not the RSS feed of Azure Status (${read.reason})` };
          const incidents = incidentBodies(read.entries);
          return { ok: true, value: { bodies: incidents.bodies, complete: incidents.complete && !read.problems.some((problem) => problem.lossy === true) } };
        },
      },
      signal,
    );
    if (!document.ok) return document;
    const { bodies, complete } = document.value;
    return { ok: true, observations: bodies.map((body) => document.observation({ contentType: INCIDENT_CONTENT_TYPE, body })), complete };
  };
}
