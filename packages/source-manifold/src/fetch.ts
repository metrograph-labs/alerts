/**
 * The fetch function of the source of Manifold. Each fetch asks for the open markets with the most trade of the past day, and for the newest
 * results. The two requests name no topic of a person.
 *
 * A move needs an earlier probability. The cursor holds it, so a new start of the program does not lose it.
 */

import { observationId, type Cursor, type FetchFailure, type FetchOutcome, type FetchSignal, type Observation } from "@mark1russell7/alerts";
import { createRequester, type RequestLimits } from "@mark1russell7/alerts-fetch";
import type { Pace, Transport } from "polite-crawler/api";

import { SOURCE_ID, type SignalBody } from "./map.ts";
import { compareAll, MIN_TRADERS, NEW_MS, NEW_TRADERS, readMarket, RESOLUTION_MS, type Market } from "./market.ts";

/** The base URL of the API. */
export const MANIFOLD_BASE_URL = "https://api.manifold.markets";

/** The path of the open markets with the most trade of the past 24 hours. */
export const OPEN_PATH = "/v0/search-markets?term=&sort=24-hour-vol&filter=open&contractType=BINARY&limit=100";

/** The path of the newest results. */
export const RESOLVED_PATH = "/v0/search-markets?term=&sort=resolve-date&filter=resolved&contractType=BINARY&limit=100";

/** The content type of each observation: the JSON of one `SignalBody`. */
export const SIGNAL_CONTENT_TYPE = "application/json";

/** The options of the fetch function. */
export interface ManifoldFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The base URL. The default is `MANIFOLD_BASE_URL`. A test gives a different URL. */
  readonly baseUrl?: string;
  /** The shortest time between two requests to the host, in milliseconds. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/** The read of one list of markets. */
type ListRead = { readonly ok: true; readonly url: string; readonly status: number; readonly latency: number; readonly markets: readonly Market[]; readonly whole: boolean } | { readonly ok: false; readonly failure: FetchFailure };

/** This function gives the signals of the open markets and the results that do not need the cursor. */
export function signalsOf(markets: readonly Market[], now: number): SignalBody[] {
  return markets.flatMap((market): SignalBody[] => {
    const base = { id: market.id, question: market.question, url: market.url };
    if (market.resolved !== undefined && market.resolution !== undefined) {
      // A market with the result CANCEL gives the money back, so it tells nothing about its question.
      return market.traders < MIN_TRADERS || market.resolution === "CANCEL" || now - market.resolved >= RESOLUTION_MS ? [] : [{ signal: "resolution", ...base, at: market.resolved, resolution: market.resolution }];
    }
    return market.traders < NEW_TRADERS || now - market.created >= NEW_MS ? [] : [{ signal: "new", ...base, at: market.created }];
  });
}

/**
 * This function makes the fetch function. The fetch does not throw for a failure of the source: it gives `{ ok: false }`. It throws only when
 * the signal of the caller aborts. A failure of one list does not lose the signals of the other list. The outcome is then not complete.
 * When the list of the open markets fails, the cursor stays as it was.
 */
export function createManifoldFetch(options: ManifoldFetchOptions): (cursor?: Cursor, signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: SOURCE_ID,
    pace: options.pace,
    transport: options.transport,
    baseUrl: options.baseUrl ?? MANIFOLD_BASE_URL,
    headers: { accept: "application/json", "user-agent": options.userAgent },
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    limits: options.limits,
  });

  async function readList(path: string, what: string, signal: FetchSignal | undefined): Promise<ListRead> {
    const requested = await requester.get({ path, what }, signal);
    if (!requested.ok) return { ok: false, failure: requested.failure };
    const { url, answer, latency } = requested;
    let rows: unknown;
    try {
      rows = JSON.parse(answer.reply.body);
    } catch {
      return { ok: false, failure: { kind: "network", message: `truncated or malformed body: ${url}` } };
    }
    const markets = Array.isArray(rows) ? rows.flatMap((row) => readMarket(row) ?? []) : [];
    if (!Array.isArray(rows) || markets.length === 0) return { ok: false, failure: { kind: "server", message: `the answer is not a list of markets, so the format changed: ${url}` } };
    return { ok: true, url, status: answer.reply.status, latency, markets, whole: markets.length === rows.length };
  }

  return async (cursor, signal) => {
    const open = await readList(OPEN_PATH, "the open markets", signal);
    const resolved = await readList(RESOLVED_PATH, "the newest results", signal);
    if (!open.ok && !resolved.ok) return { ok: false, failure: open.failure };
    const fetched = options.pace.now();
    const observe = (read: Extract<ListRead, { ok: true }>, body: string): Observation => ({
      id: observationId({ source: SOURCE_ID, contentType: SIGNAL_CONTENT_TYPE, url: read.url, body }),
      source: SOURCE_ID,
      fetched,
      contentType: SIGNAL_CONTENT_TYPE,
      body,
      transport: { url: read.url, status: read.status, latency: read.latency },
    });
    const observations = [open, resolved].flatMap((read) => (read.ok ? signalsOf(read.markets, fetched).map((body) => observe(read, JSON.stringify(body))) : []));
    let next = cursor;
    if (open.ok) {
      const compared = compareAll(cursor, open.markets, fetched);
      next = compared.cursor;
      for (const { market, move } of compared.moves) {
        const body: SignalBody = { signal: "move", id: market.id, question: market.question, url: market.url, at: fetched, probability: market.probability, from: move.from.probability, since: move.from.at };
        observations.push(observe(open, JSON.stringify(body)));
      }
    }
    return { ok: true, observations, complete: open.ok && open.whole && resolved.ok && resolved.whole, ...(next === undefined ? {} : { cursor: next }) };
  };
}
