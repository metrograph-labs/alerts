/**
 * The source adapter of the alert system for the data breach notices that organizations send to the attorneys general
 * of California and Washington. Each row of `NOTICE_PROVIDERS` is one source. Each notice of the last 30 days gives one
 * report. The notice of one breach to the two states gives one incident.
 *
 * The lists name organizations, not people. The package keeps only the name of the organization, the dates, the count of
 * residents, the cause and the industry.
 */

import type { SourceProcedures } from "@mark1russell7/alerts";

import { noticeDescriptor } from "./descriptor.ts";
import { createNoticeFetch, type NoticeFetchOptions } from "./fetch.ts";
import { createNoticeMap } from "./map.ts";
import type { NoticeProvider } from "./providers.ts";

export { CALIFORNIA_COLUMNS, readBreachDates, readCalifornia, readUsDate } from "./california.ts";
export { noticeDescriptor } from "./descriptor.ts";
export { createNoticeFetch, LIST_TIMEOUT_MS, MIN_INTERVAL_MS, NOTICE_CONTENT_TYPE, NOTICES_PER_FETCH, recentNotices } from "./fetch.ts";
export type { NoticeFetchOptions, RecentNotices } from "./fetch.ts";
export { createNoticeMap, headlineOf } from "./map.ts";
export { cleanText, DAY_MS, dayOf, isNoticeBody, isoDate, MAX_FIELD, MAX_NAME, NOTICE_LIFE_MS, NOTICE_SYSTEM, noticeCorrelation, organizationKey, REPORT_WINDOW_DAYS } from "./notice.ts";
export type { AnswerRead, NoticeBody, NoticesRead } from "./notice.ts";
export { CALIFORNIA, NOTICE_KIND, NOTICE_PROVIDERS, WASHINGTON, WASHINGTON_ROWS } from "./providers.ts";
export type { NoticeProvider } from "./providers.ts";
export { readCount, readSocrataDate, readWashington } from "./washington.ts";

/**
 * This function makes the procedures of one source: `describe`, `fetch` and `map`. The source has no `check`: the
 * quiet timer of the descriptor finds a list that stops. It has no `locate`: the source asks for no point. The fetch
 * does not use the watch.
 */
export function createNoticeSource(provider: NoticeProvider, options: NoticeFetchOptions): SourceProcedures {
  const fetch = createNoticeFetch(provider, options);
  const map = createNoticeMap(provider);
  const descriptor = noticeDescriptor(provider);
  return {
    describe: () => descriptor,
    // The signal of the caller stops the fetch at its limit, also in the wait of the pace.
    fetch: (_input, signal) => fetch(signal),
    map: ({ observation }) => map(observation),
  };
}
