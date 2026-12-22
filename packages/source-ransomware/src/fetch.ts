/**
 * The fetch function of a source of ransomware claims. Each fetch is one conditional GET of the feed through
 * polite-crawler. The request holds no place and no query.
 *
 * The fetch gives one observation for each claim of the last `CLAIM_LIFE_MS`. An older claim gives no observation: its
 * report has ended. Two fetches of one claim give one body, and thus one observation id, so the runtime keeps one copy.
 */

import { observationId, type FetchOutcome, type FetchSignal, type Instant, type Observation } from "@mark1russell7/alerts";
import { acceptAny, createRequester, type RequestLimits } from "@mark1russell7/alerts-fetch";
import type { Condition, Pace, Transport } from "polite-crawler/api";

import { CLAIM_LIFE_MS, DAY_MS, type ClaimBody } from "./claim.ts";
import type { RansomProvider } from "./providers.ts";

/** The content type of each observation: the JSON of one `ClaimBody`. */
export const CLAIM_CONTENT_TYPE = "application/json";

/** The most claims that one fetch gives, the newest first. The feed of Ransomfeed had 600 items. */
export const CLAIMS_PER_FETCH = 1000;

/** The shortest time between two requests to the host, in milliseconds: one minute. The interval of each source is longer. */
export const MIN_INTERVAL_MS = 60_000;

/** The longest time of one request when the options give none, in milliseconds. The feed of Ransomfeed had 520 kB. */
export const FEED_TIMEOUT_MS = 30_000;

/** The options of the fetch function of a source of ransomware claims. */
export interface RansomFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The origin of the feed. The default is the origin of the feed of the source. A test gives a different origin. */
  readonly baseUrl?: string;
  /** The shortest time between two requests to the host, in milliseconds. The default is `MIN_INTERVAL_MS`. A test gives 0. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is `FEED_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/**
 * This function gives the claims that give an observation at a time. These are the claims of the last `CLAIM_LIFE_MS`,
 * the newest first, at most `CLAIMS_PER_FETCH`. A claim more than one day after the time is not valid, and it gives none.
 */
export function recentClaims(claims: readonly ClaimBody[], at: Instant): readonly ClaimBody[] {
  return claims
    .map((claim) => ({ claim, time: Date.parse(claim.time) }))
    .filter(({ time }) => at - time <= CLAIM_LIFE_MS && time - at <= DAY_MS)
    .sort((a, b) => b.time - a.time || (a.claim.key < b.claim.key ? -1 : a.claim.key > b.claim.key ? 1 : 0))
    .slice(0, CLAIMS_PER_FETCH)
    .map(({ claim }) => claim);
}

/**
 * This function makes the fetch function of one source. The fetch does not throw for a failure of the source: it gives
 * `{ ok: false }`. It throws only when the signal of the caller aborts.
 *
 * The GET is conditional. A 304 answer gives the claims of the last full answer of the process again, against the time
 * of this fetch. A 304 comes only after a full answer in the same process.
 */
export function createRansomFetch(provider: RansomProvider, options: RansomFetchOptions): (signal?: FetchSignal) => Promise<FetchOutcome> {
  const feedUrl = new URL(provider.feed);
  const source = provider.id;
  const requester = createRequester({
    source,
    pace: options.pace,
    transport: options.transport,
    baseUrl: new URL(options.baseUrl ?? feedUrl.origin).origin,
    headers: { accept: acceptAny(provider.accept), "user-agent": options.userAgent },
    minIntervalMs: options.minIntervalMs ?? MIN_INTERVAL_MS,
    timeoutMs: options.timeoutMs ?? FEED_TIMEOUT_MS,
    limits: options.limits,
  });
  const now = options.pace.now;
  const conditions = new Map<string, Condition>();
  let last: { readonly url: string; readonly claims: readonly ClaimBody[] } | undefined;

  return async (signal) => {
    const requested = await requester.get({ path: `${feedUrl.pathname}${feedUrl.search}`, what: `the claims of ${provider.short}`, conditions }, signal);
    if (!requested.ok) return { ok: false, failure: requested.failure };
    const { url, answer, latency } = requested;
    let claims: readonly ClaimBody[];
    if (answer.classified.outcome === "not-modified") {
      if (last === undefined || last.url !== url) {
        conditions.delete(url);
        return { ok: false, failure: { kind: "network", message: `a 304 answer with no earlier full answer: ${url}` } };
      }
      claims = last.claims;
    } else {
      const read = provider.read(answer.reply.body);
      if (!read.ok) {
        // A body that does not parse must not be the base of a later 304.
        conditions.delete(url);
        last = undefined;
        return { ok: false, failure: read.malformed ? { kind: "network", message: `truncated or malformed answer: ${url}` } : { kind: "server", message: `the answer is not a list of claims (${read.reason}): ${url}` } };
      }
      // An answer whose items all fail the reader tells of a change of the format, not of a quiet day.
      if (read.claims.length === 0 && read.invalid > 0) {
        conditions.delete(url);
        last = undefined;
        return { ok: false, failure: { kind: "server", message: `no item of the answer is a valid claim (${String(read.invalid)} items): ${url}` } };
      }
      claims = read.claims;
      last = { url, claims };
    }
    const fetched = now();
    const status = answer.reply?.status ?? 304;
    const observations = recentClaims(claims, fetched).map((claim): Observation => {
      const body = JSON.stringify(claim);
      return { id: observationId({ source, contentType: CLAIM_CONTENT_TYPE, url, body }), source, fetched, contentType: CLAIM_CONTENT_TYPE, body, transport: { url, status, latency } };
    });
    return { ok: true, observations, complete: true };
  };
}
