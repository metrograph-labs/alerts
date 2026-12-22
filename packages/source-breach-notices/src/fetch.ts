/**
 * The fetch function of a list of data breach notices. Each fetch is one conditional GET of the list through
 * polite-crawler. The request holds no place.
 *
 * The fetch gives one observation for each notice of the last `NOTICE_LIFE_MS`. An older notice gives no observation: its
 * report has ended. Two fetches of one notice give one body, and thus one observation id, so the runtime keeps one copy.
 */

import { observationId, type FetchOutcome, type FetchSignal, type Instant, type Observation } from "@mark1russell7/alerts";
import { acceptAny, createRequester, type RequestLimits } from "@mark1russell7/alerts-fetch";
import type { Condition, Pace, Transport } from "polite-crawler/api";

import { DAY_MS, NOTICE_LIFE_MS, type NoticeBody } from "./notice.ts";
import type { NoticeProvider } from "./providers.ts";

/** The content type of each observation: the JSON of one `NoticeBody`. */
export const NOTICE_CONTENT_TYPE = "application/json";

/** The most notices that one fetch gives, the newest first. California had 67 notices in 30 days. */
export const NOTICES_PER_FETCH = 500;

/**
 * The shortest time between two requests to the host, in milliseconds: one minute. The robots file of California asks
 * for 10 seconds. The interval of each source is longer.
 */
export const MIN_INTERVAL_MS = 60_000;

/** The longest time of one request when the options give none, in milliseconds. The CSV text of California had 350 kB. */
export const LIST_TIMEOUT_MS = 30_000;

/** The options of the fetch function of a list of notices. */
export interface NoticeFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The origin of the list. The default is the origin of the list of the source. A test gives a different origin. */
  readonly baseUrl?: string;
  /** The shortest time between two requests to the host, in milliseconds. The default is `MIN_INTERVAL_MS`. A test gives 0. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is `LIST_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/** The notices of a list at a time: the recent notices, and the count of the older notices. */
export interface RecentNotices {
  /** The notices of the last `NOTICE_LIFE_MS`, the newest first, at most `NOTICES_PER_FETCH`. */
  readonly notices: readonly NoticeBody[];
  /** The count of the notices that are older than `NOTICE_LIFE_MS`. They give no observation. */
  readonly older: number;
  /** The count of the notices more than one day after the time. Such a date is not valid, and it gives no observation. */
  readonly future: number;
}

/**
 * This function gives the notices that give an observation at a time, and counts the others. The reported date is a
 * day. A notice is recent while the time is less than `NOTICE_LIFE_MS` after the start of that day.
 */
export function recentNotices(notices: readonly NoticeBody[], at: Instant): RecentNotices {
  const dated = notices.map((notice) => ({ notice, time: Date.parse(`${notice.reported}T00:00:00Z`) }));
  const recent = dated
    .filter(({ time }) => at - time <= NOTICE_LIFE_MS && time - at <= DAY_MS)
    .sort((a, b) => b.time - a.time || (a.notice.key < b.notice.key ? -1 : a.notice.key > b.notice.key ? 1 : 0));
  return {
    notices: recent.slice(0, NOTICES_PER_FETCH).map(({ notice }) => notice),
    older: dated.filter(({ time }) => at - time > NOTICE_LIFE_MS).length,
    future: dated.filter(({ time }) => time - at > DAY_MS).length,
  };
}

/**
 * This function makes the fetch function of one source. The fetch does not throw for a failure of the source: it gives
 * `{ ok: false }`. It throws only when the signal of the caller aborts.
 *
 * The GET is conditional. A 304 answer gives the notices of the last full answer of the process again, against the
 * time of this fetch. A 304 comes only after a full answer in the same process.
 */
export function createNoticeFetch(provider: NoticeProvider, options: NoticeFetchOptions): (signal?: FetchSignal) => Promise<FetchOutcome> {
  const listUrl = new URL(provider.feed);
  const source = provider.id;
  const requester = createRequester({
    source,
    pace: options.pace,
    transport: options.transport,
    baseUrl: new URL(options.baseUrl ?? listUrl.origin).origin,
    headers: { accept: acceptAny(provider.accept), "user-agent": options.userAgent },
    minIntervalMs: options.minIntervalMs ?? MIN_INTERVAL_MS,
    timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS,
    limits: options.limits,
  });
  const now = options.pace.now;
  const conditions = new Map<string, Condition>();
  let last: { readonly url: string; readonly notices: readonly NoticeBody[] } | undefined;

  return async (signal) => {
    const requested = await requester.get({ path: `${listUrl.pathname}${listUrl.search}`, what: `the notices of the ${provider.short}`, conditions }, signal);
    if (!requested.ok) return { ok: false, failure: requested.failure };
    const { url, answer, latency } = requested;
    let notices: readonly NoticeBody[];
    if (answer.classified.outcome === "not-modified") {
      if (last === undefined || last.url !== url) {
        conditions.delete(url);
        return { ok: false, failure: { kind: "network", message: `a 304 answer with no earlier full answer: ${url}` } };
      }
      notices = last.notices;
    } else {
      const read = provider.read(answer.reply.body);
      if (!read.ok) {
        // A body that does not parse must not be the base of a later 304.
        conditions.delete(url);
        last = undefined;
        return { ok: false, failure: read.malformed ? { kind: "network", message: `truncated or malformed answer: ${url}` } : { kind: "server", message: `the answer is not a list of notices (${read.reason}): ${url}` } };
      }
      // An answer whose rows all fail the reader tells of a change of the format, not of a quiet day.
      if (read.notices.length === 0 && read.invalid > 0) {
        conditions.delete(url);
        last = undefined;
        return { ok: false, failure: { kind: "server", message: `no row of the answer is a valid notice (${String(read.invalid)} rows): ${url}` } };
      }
      notices = read.notices;
      last = { url, notices };
    }
    const fetched = now();
    const status = answer.reply?.status ?? 304;
    const observations = recentNotices(notices, fetched).notices.map((notice): Observation => {
      const body = JSON.stringify(notice);
      return { id: observationId({ source, contentType: NOTICE_CONTENT_TYPE, url, body }), source, fetched, contentType: NOTICE_CONTENT_TYPE, body, transport: { url, status, latency } };
    });
    return { ok: true, observations, complete: true };
  };
}
