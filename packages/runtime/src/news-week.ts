/**
 * This module makes the record of the news reader on live news. The record has each report of the news source in a window, with
 * its kind, its place and its probability. It can also have the spend of the models. The window of a first test is one week.
 *
 * The record comes from a copy of the log of events. It holds no title, no text and no address of an article.
 */
import type { Duration, Instant } from "@mark1russell7/alerts";
import { NEWS_SPEND_KEY, newsSpendQuota, quotaSpendStore, SOURCE_ID } from "@mark1russell7/alerts-source-news";
import { openDatabase, type SqlTrace } from "@mark1russell7/sqlite";
import { sqliteTrace } from "@mark1russell7/sqlite/otel";
import { quotaGate, type QuotaStore } from "polite-crawler/api";
import { parseEvent } from "./events.ts";

/** The window of a record with no `days`. */
export const NEWS_WEEK: Duration = 7 * 86_400_000;

/** The format of the record. */
export const NEWS_WEEK_FORMAT = "news-week/1";

/** One report of the news source. */
export interface NewsWeekReport {
  /** The time of the publication, in ISO 8601. */
  readonly at: string;
  readonly kind: string;
  /** The label of the kind, with the place when the model named one. */
  readonly headline: string;
  /** The longitude and the latitude of the report. */
  readonly center?: readonly [number, number];
  readonly probability: number;
  /** The rung that decided, for example the free rules or a model. */
  readonly decider: string;
}

/** The record of the news reader in a window. */
export interface NewsWeekRecord {
  readonly format: typeof NEWS_WEEK_FORMAT;
  readonly from: string;
  readonly to: string;
  /** The count of the fetches of the news source, and of the fetches that failed. With no fetch, the record proves nothing. */
  readonly fetches: number;
  readonly failures: number;
  readonly reports: readonly NewsWeekReport[];
  /** The count of the reports of each kind. */
  readonly kinds: Readonly<Record<string, number>>;
  /** The spend of the calendar month of `to` in UTC, in the currency of the cap. It is absent for a copy with no cap. */
  readonly monthSpend?: number;
}

/** The window of a record. */
export interface NewsWindow {
  readonly from: Instant;
  readonly to: Instant;
}

/** This function gives the spend of the news reader in the calendar month of `at`, from the store of the quotas of a copy. */
export function newsMonthSpend(store: QuotaStore, cap: number, at: Instant): number {
  return quotaSpendStore(quotaGate(newsSpendQuota(cap), { key: NEWS_SPEND_KEY, store, now: () => at })).total(at);
}

/** This function reads the record from a copy of a log. It opens the file to read only, and it closes the file. */
export function readNewsWeek(path: string, window: NewsWindow, monthSpend?: number, sql: SqlTrace = sqliteTrace({ namespace: "log" })): NewsWeekRecord {
  const [from, to] = [new Date(window.from).toISOString(), new Date(window.to).toISOString()];
  const reports = new Map<string, NewsWeekReport>();
  let fetches = 0;
  let failures = 0;
  const db = openDatabase(path, { readOnly: true, trace: sql });
  try {
    const rows = db.prepare("SELECT body FROM events WHERE type = 'fetch' AND at >= ? AND at < ? AND json_extract(body, '$.record.source') = ? ORDER BY seq");
    for (const row of rows.iterate(from, to, SOURCE_ID)) {
      const event = parseEvent(JSON.parse(String(row["body"])));
      if (event.type !== "fetch") continue;
      fetches += 1;
      if (event.record.failure !== undefined) failures += 1;
      for (const { id, sent, kind, headline, areas, parameters } of event.reports) {
        const circle = areas.find((area) => area.type === "circle");
        const center = circle === undefined ? {} : { center: [circle.center[0], circle.center[1]] as const };
        reports.set(id, { at: new Date(sent).toISOString(), kind: kind.code, headline, ...center, probability: Number(parameters["probability"]?.[0]), decider: parameters["decider"]?.[0] ?? "unknown" });
      }
    }
  } finally {
    db.close();
  }
  const list = [...reports.values()];
  const kinds: Record<string, number> = {};
  for (const { kind } of list) kinds[kind] = (kinds[kind] ?? 0) + 1;
  return { format: NEWS_WEEK_FORMAT, from, to, fetches, failures, reports: list, kinds, ...(monthSpend === undefined ? {} : { monthSpend }) };
}
