/**
 * This module holds the procedure `alerts.news.week`, which gives the record of the news reader on live news (`news-week.ts`). It
 * is on the listener of the intake of the operator, and only the token of the operator gets it. It only reads, and it costs nothing.
 *
 * The start of a runtime loads this module. The read of the record is in another module, which loads at the first call.
 */
import { Client, createProcedure, HttpTransport, pathToMethod, type AnyProcedure } from "@procedures/client";
import type { Instant } from "@mark1russell7/alerts";
import * as z from "zod";
import type { NewsWeekRecord } from "./news-week.ts";
import { asyncProcedureSignals, type CallSignals, type SignalSources } from "./procedure-signals.ts";
import { TELL_BASE_PATH, type TellCallOptions } from "./tell-intake.ts";

/** The path of the procedure that gives the record. */
export const NEWS_WEEK_PATH: readonly string[] = Object.freeze(["alerts", "news", "week"]);

/** The name of the procedure that gives the record, for the token rules of the host. It is also the event name of the log record. */
export const NEWS_WEEK_KEY = "alerts.news.week";

/** The attribute of the signals with the outcome: `read`, `empty` for no good fetch, or `invalid` for a bad input. */
export const NEWS_WEEK_OUTCOME_ATTRIBUTE = "alerts.news.week.outcome";

/** The attribute of the span and the log record with the count of the reports of the record. */
export const NEWS_WEEK_COUNT_ATTRIBUTE = "alerts.news.week.count";

/** The attribute of the span and the log record with the count of the kept articles with no point. */
export const NEWS_WEEK_UNPLACED_ATTRIBUTE = "alerts.news.week.unplaced";

/** The days of a record with no `days` in the call. */
export const NEWS_WEEK_DAYS = 7;

/** The most days of a record. */
export const NEWS_WEEK_MAX_DAYS = 31;

const DAY = 86_400_000;

/** The input of the procedure `alerts.news.week`. */
export interface NewsWeekQuery {
  /** The days of the window before the call, from 1 to `NEWS_WEEK_MAX_DAYS`. The default is `NEWS_WEEK_DAYS`. */
  readonly days?: number;
}

/** The answer of the procedure: the record, or the reason of the refusal. */
export type NewsWeekAnswer = ({ readonly ok: true } & NewsWeekRecord) | { readonly ok: false; readonly reason: "invalid"; readonly message: string };

/** The text of the refusal of a bad input. */
export const NEWS_WEEK_REFUSAL: string = `The input is not a count of days from 1 to ${String(NEWS_WEEK_MAX_DAYS)}.`;

/** The reader of the record. */
export interface NewsWeekReader {
  /** This function takes one call. A bad input gives an answer. The promise rejects when the read of the log fails. */
  week(input: unknown): Promise<NewsWeekAnswer>;
}

/** The options of `createNewsWeek`. */
export interface NewsWeekOptions extends SignalSources {
  /** This function loads the module of the record and gives the record of one window. */
  readonly read: (from: Instant, to: Instant) => Promise<NewsWeekRecord>;
  /** The clock of the end of the window. */
  readonly now: () => Instant;
}

const weekSchema = z.strictObject({ days: z.int().min(1).max(NEWS_WEEK_MAX_DAYS).default(NEWS_WEEK_DAYS) });

/** This function gives the reader of the record. Each call has a span, a log record and an entry of the histogram of the calls. */
export function createNewsWeek(options: NewsWeekOptions): NewsWeekReader {
  const call = asyncProcedureSignals(NEWS_WEEK_KEY, "A call to read the record of the news reader failed.", options);
  return {
    week: (input) =>
      call(async (): Promise<readonly [NewsWeekAnswer, CallSignals]> => {
        // A call with no input reads the default window.
        const parsed = weekSchema.safeParse(input ?? {});
        if (!parsed.success) return [{ ok: false, reason: "invalid", message: NEWS_WEEK_REFUSAL }, { severity: "WARN", body: `A call read no record of the news reader. ${NEWS_WEEK_REFUSAL}`, counted: { [NEWS_WEEK_OUTCOME_ATTRIBUTE]: "invalid" } }];
        const to = options.now();
        const record = await options.read(to - parsed.data.days * DAY, to);
        const named = { [NEWS_WEEK_COUNT_ATTRIBUTE]: record.older + record.reports.length, [NEWS_WEEK_UNPLACED_ATTRIBUTE]: record.unplaced };
        const signals: CallSignals = record.read
          ? { severity: "INFO", body: "A call read the record of the news reader.", counted: { [NEWS_WEEK_OUTCOME_ATTRIBUTE]: "read" }, named }
          : { severity: "WARN", body: "The window has no good fetch of the news source, thus its record proves nothing.", counted: { [NEWS_WEEK_OUTCOME_ATTRIBUTE]: "empty" }, named };
        return [{ ok: true, ...record }, signals];
      }),
  };
}

/** This function gives the procedure `alerts.news.week` of a reader. */
export function newsWeekProcedures(reader: NewsWeekReader): AnyProcedure[] {
  return [
    createProcedure()
      .path([...NEWS_WEEK_PATH])
      .input(z.unknown())
      .output(z.unknown())
      .meta({ description: "Gives each report of the news reader of this copy in the last days, with its kind, its place and its probability. It also counts the kept articles with no place, and it gives the spend of the month. The input can have the count of days. The default is 7.", effects: { reads: ["alerts.log"], writes: [] } })
      .handler(async (input): Promise<unknown> => reader.week(input))
      .build(),
  ];
}

/**
 * This function gives the call of the procedure `alerts.news.week` over HTTP. The token is the token of the operator: the text
 * of the file `tell.token`. The URL is `POST /tell/alerts.news/week` on the port of the intake.
 */
export function newsWeekCall(options: TellCallOptions): (query?: NewsWeekQuery, signal?: AbortSignal) => Promise<NewsWeekAnswer> {
  const transport = new HttpTransport({
    baseUrl: `http://127.0.0.1:${String(options.port)}${TELL_BASE_PATH}`,
    defaultHeaders: { Authorization: `Bearer ${options.token}` },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const client = new Client(transport);
  const method = pathToMethod([...NEWS_WEEK_PATH]);
  return (query = {}, signal) => client.call<NewsWeekQuery, NewsWeekAnswer>(method, query, signal === undefined ? {} : { signal });
}
