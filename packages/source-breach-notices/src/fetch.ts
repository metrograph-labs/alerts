/**
 * The fetch function of a list of data breach notices. Each fetch is one conditional GET of the list through
 * polite-crawler. The request holds no place.
 *
 * The fetch gives one observation for each notice of the last `NOTICE_LIFE_MS`. An older notice gives no observation: its
 * report has ended. Two fetches of one notice give one body, and thus one observation id, so the runtime keeps one copy.
 */

import { type FetchOutcome, type FetchSignal, type Instant } from "@mark1russell7/alerts";
import { acceptAny, createDocumentReader, createRequester, MALFORMED_BODY, type RequestLimits } from "@mark1russell7/alerts-fetch";
import type { Pace, Transport } from "polite-crawler/api";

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
  const reader = createDocumentReader<readonly NoticeBody[]>(requester, { keep: "value" });

  return async (signal) => {
    const document = await reader.get(
      {
        path: `${listUrl.pathname}${listUrl.search}`,
        what: `the notices of the ${provider.short}`,
        parse: ({ body }) => {
          const read = provider.read(body);
          if (!read.ok) return read.malformed ? MALFORMED_BODY : { ok: false, kind: "server", message: `the answer is not a list of notices (${read.reason})` };
          // An answer whose rows all fail the reader tells of a change of the format, not of a quiet day.
          if (read.notices.length === 0 && read.invalid > 0) return { ok: false, kind: "server", message: `no row of the answer is a valid notice (${String(read.invalid)} rows)` };
          return { ok: true, value: read.notices };
        },
      },
      signal,
    );
    if (!document.ok) return document;
    const { notices } = recentNotices(document.value, document.fetched);
    return { ok: true, observations: notices.map((notice) => document.observation({ contentType: NOTICE_CONTENT_TYPE, body: JSON.stringify(notice) })), complete: true };
  };
}
