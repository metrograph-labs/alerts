/**
 * The fetch of the news source. Each fetch asks the GDELT DOC 2.0 API for the newest articles about hazards, in the
 * mode `ArtList`. The query names hazard themes of GDELT and a language only. It names no place of a user.
 *
 * The fetch gives each new article to the ladder of the news reader. Thus each model request occurs one time, in the
 * fetch, and the map stays pure. A kept article gives one observation with its item, its reading and its trace. A
 * dropped article gives no observation. The fetch also gives one head for the canary.
 *
 * With no ladder (no model port yet), the fetch uses only the free rules. Then the fetch keeps each flagged article
 * with a probability of at most `RULES_ONLY_LIMIT` and with no place. The map gives no report for it, only the problem
 * "no place". This output counts the flagged news and costs nothing.
 *
 * With a geocoder, the fetch asks for the point of each kept reading with a place text and no point (`geocode.ts`).
 * The observation then holds the point and its source, so the map stays pure. With no geocoder, the fetch sends no
 * request for a place.
 *
 * The spend of the ladder is in a spend store (AL-296), not in the cursor. The store holds the worst cost of each model
 * call before the call. Thus a lost cursor, a failed fetch, a crash or a restart does not lose the spend of the month.
 */

import { observationId, type Cursor, type FetchOutcome, type FetchSignal, type Observation, type Watch } from "@mark1russell7/alerts";
import { createRequester } from "@mark1russell7/alerts-fetch";
import { createLadder, DEFAULT_RULES, DEFAULT_UNSURE, emptyLedger, type Ladder, type RulesConfig, type SpendLedger, type SpendStore } from "@mark1russell7/alerts-news-reader";
import { isRecord } from "@mark1russell7/optional/read";
import { compareCodeUnits } from "@mark1russell7/text/order";
import type { Pace, Transport } from "polite-crawler/api";

import { itemOf, NEWS_FEED, readArticles } from "./article.ts";
import { headBody, newsBody, traceOf, type Located, type ReadMode } from "./body.ts";
import { createPlaceFinder, geocodeCursor, readGeocodeState, type GeocodeState, type PlaceGeocoder } from "./geocode.ts";
import { NEWS_KINDS, SOURCE_ID } from "./map.ts";

/** The base URL of the APIs of GDELT. */
export const DOC_BASE_URL = "https://api.gdeltproject.org";

/** The path of the DOC 2.0 API. */
export const DOC_PATH = "/api/v2/doc/doc";

/**
 * The GKG themes of the query. Each theme is a hazard class of the alert system: natural disasters, fires, disasters
 * of human cause, evacuations, power outages, terrorism and protests. No theme names a place.
 */
export const NEWS_THEMES: readonly string[] = ["NATURAL_DISASTER", "DISASTER_FIRE", "MANMADE_DISASTER", "EVACUATION", "POWER_OUTAGE", "TERROR", "PROTEST"];

/** The language of the query. The free rules read English terms, so the query asks only for English articles. */
export const NEWS_LANGUAGE = "english";

/** The query of each fetch: one OR block of the themes, and the language. The DOC API does not permit a nested OR block. */
export const NEWS_QUERY: string = `(${NEWS_THEMES.map((theme) => `theme:${theme}`).join(" OR ")}) sourcelang:${NEWS_LANGUAGE}`;

/** The time span of each query: 30 minutes, two intervals of the source. The cursor of seen articles removes the overlap. */
export const NEWS_TIMESPAN = "30min";

/** The most articles of one answer. The DOC API gives at most 250. */
export const NEWS_MAX_RECORDS = 250;

/**
 * The shortest time between two requests to the API, in milliseconds. GDELT asks for at most one request each
 * 5 seconds, so the source keeps this limit and has no option to change it.
 */
export const DOC_MIN_INTERVAL_MS = 5000;

/** The longest time of one request, in milliseconds. */
export const DOC_TIMEOUT_MS = 30_000;

/**
 * The most new articles that the ladder reads in one fetch. Each read can send model requests, so this limit keeps one
 * fetch inside its time limit. The next fetch reads the remaining articles. The rules alone have no limit.
 */
export const MAX_LADDER_READS = 40;

/** The most ids of the cursor of seen articles. An older id leaves the cursor. */
export const MAX_SEEN = 2000;

/**
 * The highest probability of a reading of the free rules alone. It is the low end of the unsure band of the ladder,
 * so a reading with no model is at most `possible`.
 */
export const RULES_ONLY_LIMIT: number = DEFAULT_UNSURE.low;

/** The content type of each observation. */
export const BODY_TYPE = "application/json";

/** This function gives the path and the query of one request to the DOC API. */
export function docPath(): string {
  const query = new URLSearchParams({ query: NEWS_QUERY, mode: "ArtList", format: "json", timespan: NEWS_TIMESPAN, maxrecords: String(NEWS_MAX_RECORDS), sort: "DateDesc" });
  return `${DOC_PATH}?${query.toString()}`;
}

/** The options of the fetch. */
export interface NewsFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The base URL. The default is `DOC_BASE_URL`. A test gives a different URL. */
  readonly baseUrl?: string;
  /** The longest time of one request, in milliseconds. The default is `DOC_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** The ladder of the news reader with its model port. With no ladder, the fetch uses only the free rules. */
  readonly ladder?: Ladder;
  /**
   * The durable spend of the ladder, for example `quotaSpendStore` on the file of quotas of the runtime. A ladder with a
   * model rung needs it. The cap of the ladder reads its total.
   */
  readonly spend?: SpendStore;
  /** The free rules with no ladder. The default is `DEFAULT_RULES` of the news reader. */
  readonly rules?: RulesConfig;
  /**
   * The geocoder of the place texts of the readings, for example `createNominatimGeocoder`. With no geocoder, a reading
   * with no point stays with no point. Only one copy of the runtime turns it on, as the policy of Nominatim asks.
   */
  readonly geocoder?: PlaceGeocoder;
}

/** The input of one fetch. */
export interface NewsFetchInput {
  readonly watch: Watch;
  /** The cursor of the last fetch that the runtime kept. */
  readonly cursor?: Cursor;
}

/**
 * The state of the fetch between two fetches. It has the ids of the seen articles from the oldest and the state of the
 * geocoder.
 */
export interface NewsState {
  readonly seen: readonly string[];
  /**
   * The spend ledger of a cursor from before AL-296. The fetch reads it with no fault, but it does not use it and does not
   * write it. The spend store holds the spend.
   */
  readonly ledger?: SpendLedger;
  readonly geocodes?: GeocodeState;
}

/** The form of the id of an item in the cursor. */
const ITEM_ID = /^[0-9a-f]{16}$/;

/** The form of a month of the ledger. */
const MONTH = /^\d{4}-\d{2}$/;

/**
 * This function reads the state of a cursor. A value that is not valid is left out, so a bad cursor gives the state of
 * a first fetch.
 */
export function readCursor(cursor: Cursor | undefined): NewsState {
  const seen = (cursor?.["seen"] ?? "").split(" ").filter((id) => ITEM_ID.test(id));
  let ledger: SpendLedger | undefined;
  try {
    const value: unknown = JSON.parse(cursor?.["ledger"] ?? "null");
    if (isRecord(value) && typeof value["month"] === "string" && MONTH.test(value["month"]) && typeof value["spent"] === "number" && Number.isFinite(value["spent"]) && value["spent"] >= 0) {
      ledger = { month: value["month"], spent: value["spent"] };
    }
  } catch {
    ledger = undefined;
  }
  const geocodes = readGeocodeState(cursor?.["geocodes"], cursor?.["places"]);
  return { seen, ...(ledger === undefined ? {} : { ledger }), ...(geocodes === undefined ? {} : { geocodes }) };
}

/** This function gives the cursor of a state. It keeps the newest `MAX_SEEN` ids. */
export function cursorOf(state: NewsState): Cursor {
  return {
    seen: state.seen.slice(-MAX_SEEN).join(" "),
    ...(state.ledger === undefined ? {} : { ledger: JSON.stringify(state.ledger) }),
    ...(state.geocodes === undefined ? {} : geocodeCursor(state.geocodes)),
  };
}

/** This function gives a model port that always fails. The ladder of the free rules has no model rung, so it does not use the port. */
const noAsk = async (): Promise<never> => {
  throw new Error("the news source has no model port");
};

/** This function gives the ladder of the free rules alone: no model rung, no cap, and each flagged item kept. */
export function rulesOnlyLadder(rules: RulesConfig = DEFAULT_RULES): Ladder {
  return createLadder({ rules, rungs: [], kinds: NEWS_KINDS, keepAt: 0, cap: 0, prices: {} }, noAsk);
}

/** This function gives the `AbortSignal` of a signal of the contract, when it is one. The ladder reads only an `AbortSignal`. */
const abortOf = (signal: FetchSignal | undefined): AbortSignal | undefined => (signal instanceof AbortSignal ? signal : undefined);

/**
 * This function makes the fetch function of the news source. The fetch does not throw for a failure of the source: it
 * gives `{ ok: false }`. It throws only when the signal of the caller aborts.
 *
 * Each fetch reads one list. It reads each article of the list that the cursor does not have, from the oldest, with the
 * ladder. It then adds the id of each read article to the cursor, also of a dropped article. Thus no article costs a
 * model call two times. After `MAX_LADDER_READS` reads, the fetch stops and the outcome is not complete.
 *
 * With a geocoder, the fetch asks for the point of a kept reading with a place text and no point. The finder of
 * `createPlaceFinder` keeps the limits of the geocoder and its cache. A place with no point gives the problem "no place"
 * in the map, as before. The id of a read article goes into the cursor also when the geocoder failed, so the fetch does
 * not ask for its place again.
 *
 * The runtime keeps no cursor when it does not write the observations. Then the next fetch reads the same articles
 * again. The spend store keeps the spend of the lost fetch, so the cap counts it.
 *
 * @throws Error when the ladder has a model rung and the options have no spend store.
 */
export function createNewsFetch(options: NewsFetchOptions): (input: NewsFetchInput, signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: SOURCE_ID,
    pace: options.pace,
    transport: options.transport,
    baseUrl: options.baseUrl ?? DOC_BASE_URL,
    headers: { accept: "application/json", "user-agent": options.userAgent },
    timeoutMs: options.timeoutMs ?? DOC_TIMEOUT_MS,
    minIntervalMs: DOC_MIN_INTERVAL_MS,
  });
  const now = options.pace.now;
  const mode: ReadMode = options.ladder === undefined ? "rules" : "ladder";
  const ladder = options.ladder ?? rulesOnlyLadder(options.rules);
  const spend = options.spend;
  if (spend === undefined && ladder.config.rungs.length > 0) throw new Error("A ladder with a model rung needs a spend store, so that the cap reads a durable spend.");

  return async (input, signal) => {
    const state = readCursor(input.cursor);
    const finder = options.geocoder === undefined ? undefined : createPlaceFinder(options.geocoder, state.geocodes, now);
    const path = docPath();
    const listed = await requester.get({ path, what: "the newest news articles about hazards" }, signal);
    if (!listed.ok) return { ok: false, failure: listed.failure };
    const body = listed.answer.reply.body;
    const list = readArticles(body);
    if (typeof list === "string") {
      // The DOC API answers a request before the end of its interval with a plain text, not with the status 429.
      const kind = /limit requests/i.test(body) ? "rate-limited" : "server";
      return { ok: false, failure: { kind, message: `${list}: ${listed.url}` } };
    }
    const observe = (text: string): Observation => ({
      id: observationId({ source: SOURCE_ID, contentType: BODY_TYPE, url: listed.url, body: text }),
      source: SOURCE_ID,
      fetched: now(),
      contentType: BODY_TYPE,
      body: text,
      transport: { url: listed.url, status: listed.answer.reply.status, latency: listed.latency },
    });
    const seen = new Set(state.seen);
    const order = [...state.seen];
    // With a spend store, the ladder reads the total of the store and gives a copy of it as the ledger.
    let ledger = emptyLedger(now());
    const observations: Observation[] = [];
    let read = 0;
    let complete = true;
    const oldestFirst = [...list.articles].sort((a, b) => a.seen - b.seen || compareCodeUnits(a.url, b.url));
    for (const article of oldestFirst) {
      const item = itemOf(article);
      if (seen.has(item.id)) continue;
      if (mode === "ladder" && read >= MAX_LADDER_READS) {
        complete = false;
        break;
      }
      if (signal?.aborted === true) throw signal.reason;
      const abort = abortOf(signal);
      const done = await ladder.read(item, { ledger, now: now(), ...(abort === undefined ? {} : { signal: abort }), ...(spend === undefined ? {} : { spend }) });
      ledger = done.ledger;
      seen.add(item.id);
      order.push(item.id);
      read += 1;
      const result = done.result;
      if (result.outcome !== "keep" || result.reading === undefined) continue;
      let reading = mode === "rules" ? { ...result.reading, probability: Math.min(result.reading.probability, RULES_ONLY_LIMIT) } : result.reading;
      let located: Located | undefined = reading.point === undefined ? undefined : { by: "model" };
      if (finder !== undefined && reading.point === undefined && reading.place !== undefined) {
        const found = await finder.find(reading.place, abort);
        if (found !== undefined) {
          reading = { ...reading, point: found.point };
          located = { by: "geocoder", name: found.name };
        }
      }
      observations.push(observe(newsBody({ item, reading, trace: traceOf(result, mode), ...(located === undefined ? {} : { located }) })));
    }
    const newest = list.articles.reduce<number | null>((max, article) => (max === null || article.seen > max ? article.seen : max), null);
    observations.push(observe(headBody({ head: NEWS_FEED, articles: list.articles.length, read, kept: observations.length, newest })));
    const geocodes = finder?.state() ?? state.geocodes;
    return { ok: true, observations, complete, cursor: cursorOf({ seen: order, ...(geocodes === undefined ? {} : { geocodes }) }) };
  };
}
