/**
 * The fetch function of the Nasdaq Trader source. It asks for the trade halts RSS feed of Nasdaq Trader through
 * polite-crawler. The request names no place and no security. The terms of the feed permit at most one query each
 * minute, so the shortest time between two requests to the host is 60 seconds.
 */

import { observationId, type FetchOutcome, type FetchSignal, type Instant, type Observation } from "@mark1russell7/alerts";
import { createDocumentReader, createRequester, type DocumentFacts, parsedOr, type RequestLimits } from "@mark1russell7/alerts-fetch";
import type { Pace, Reply, Transport } from "polite-crawler/api";

import { bodiesOf } from "./bodies.ts";
import { readHaltsFeed } from "./feed.ts";
import { SOURCE_ID } from "./map.ts";

/** The base URL of Nasdaq Trader. */
export const NASDAQ_TRADER_BASE_URL = "https://www.nasdaqtrader.com";

/** The path of the trade halts RSS feed. */
export const HALTS_PATH = "/rss.aspx?feed=tradehalts";

/** The content type of each observation: the JSON of one `HaltBody`. */
export const HALT_CONTENT_TYPE = "application/json";

/** The shortest time between two requests to the host: the terms of the feed permit at most one query each minute. */
export const MIN_INTERVAL_MS = 60_000;

/** The options of the fetch function of the Nasdaq Trader source. */
export interface HaltsFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The base URL. The default is `NASDAQ_TRADER_BASE_URL`. A test gives a different URL. */
  readonly baseUrl?: string;
  /** The shortest time between two requests to the host, in milliseconds. The default is `MIN_INTERVAL_MS`. A test gives 0. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is 15000. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/** The observations of one answer, and the value `complete`. */
export interface HaltsRead {
  readonly observations: readonly Observation[];
  /** True: the answer is a whole feed. A feed with fewer items than its count is not whole. */
  readonly complete: boolean;
}

/**
 * This function reads one answer. Each halt of a single security gives one observation, and each market-wide circuit
 * breaker gives one observation. A body that is not a feed gives `undefined`. A feed with zero items gives zero
 * observations, and it is complete.
 */
export function readAnswer(reply: Reply, url: string, fetched: Instant, latency: number): HaltsRead | undefined {
  const feed = readHaltsFeed(reply.body);
  if (!feed.ok) return undefined;
  const transport = { url, status: reply.status, latency };
  const observations = bodiesOf(feed.items).map((halt): Observation => {
    const body = JSON.stringify(halt);
    return { id: observationId({ source: SOURCE_ID, contentType: HALT_CONTENT_TYPE, url, body }), source: SOURCE_ID, fetched, contentType: HALT_CONTENT_TYPE, body, transport };
  });
  const complete = feed.declared === undefined || feed.declared === feed.items.length;
  return { observations, complete };
}

/** A min interval for the test only. The instance always gives the default. */
function minIntervalOf(options: HaltsFetchOptions): number {
  return options.minIntervalMs ?? MIN_INTERVAL_MS;
}

/**
 * This function makes the fetch function of the Nasdaq Trader source. The fetch does not throw for a failure of the
 * source: it gives `{ ok: false }`. It throws only when the signal of the caller aborts. Each fetch is one GET of the feed.
 */
export function createHaltsFetch(options: HaltsFetchOptions): (signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: SOURCE_ID,
    pace: options.pace,
    transport: options.transport,
    baseUrl: options.baseUrl ?? NASDAQ_TRADER_BASE_URL,
    headers: { accept: "application/rss+xml, text/xml", "user-agent": options.userAgent },
    minIntervalMs: minIntervalOf(options),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    limits: options.limits,
  });
  const reader = createDocumentReader<NonNullable<ReturnType<typeof readAnswer>>>(requester, { keep: "nothing" });

  return async (signal) => {
    const parse = (reply: Reply, { url, fetched, latency }: DocumentFacts) => parsedOr(readAnswer(reply, url, fetched, latency));
    const document = await reader.get({ path: HALTS_PATH, what: "the trade halts", parse }, signal);
    if (!document.ok) return document;
    return { ok: true, observations: document.value.observations, complete: document.value.complete };
  };
}
