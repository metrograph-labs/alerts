/**
 * The fetch function of the Energy-Charts source. It asks the API of Energy-Charts (`api.energy-charts.info/v2/frequency`)
 * for the grid frequency of the past minutes, through polite-crawler. The answer holds one value for each second. The
 * query holds only the region of the meter and times, so a request names no place of the watch.
 *
 * The fetch splits the answer into one observation for each complete minute. The id of an observation has the URL of
 * the series with no times. Thus a minute that two fetches give keeps its id, and the runtime keeps it one time.
 */

import { observationId, type Cursor, type FetchOutcome, type FetchSignal, type Instant, type Observation, type Watch } from "@mark1russell7/alerts";
import { createRequester, type DocumentFacts, parsedOr, readDocument, type RequestLimits } from "@mark1russell7/alerts-fetch";
import { isRecord, readTime, timeOf, type Fields } from "@mark1russell7/optional/read";
import type { Pace, Reply, Transport } from "polite-crawler/api";

import { ENERGY_CHARTS_LICENSE, FREQUENCY_REGION, FREQUENCY_UNIT, minuteBody, minuteText, MINUTE_MS, SECONDS, SOURCE_ID } from "./map.ts";

/** The base URL of the API of Energy-Charts. */
export const ENERGY_CHARTS_BASE_URL = "https://api.energy-charts.info";

/** The path of the frequency series. */
export const FREQUENCY_PATH = "/v2/frequency";

/**
 * The count of whole minutes before the current minute that each query asks for. Each fetch gives the minutes again,
 * so a fetch can fail four times in a row with no lost minute at a fetch each 2 minutes.
 */
export const WINDOW_MINUTES = 10;

/** The shortest time between two requests to the host. The published limit of the API is 2 requests each minute. */
export const MIN_INTERVAL_MS = 30_000;

/** The options of the fetch function of the Energy-Charts source. */
export interface EnergyChartsFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The base URL. The default is `ENERGY_CHARTS_BASE_URL`. A test gives a different URL. The fetch removes the slashes at its end. */
  readonly baseUrl?: string;
  /** The shortest time between two requests to the host, in milliseconds. The default is `MIN_INTERVAL_MS`. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is 15000. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/**
 * The count of whole minutes before the current minute that one query asks for at most: 12 hours. A gap of the meter
 * fills late, and the longest gap that filled late in the record of 2026-11-18 to 2026-12-02 had 471 minutes (AL-270).
 * A minute that is older than this span is lost.
 */
export const MAX_SPAN_MINUTES = 720;

/** The input of the fetch function, as the contract gives it. */
export interface EnergyChartsFetchInput {
  readonly watch: Watch;
  /** The cursor of the last fetch that the runtime kept (`cursorOf`). With no cursor, the query asks for `WINDOW_MINUTES` minutes. */
  readonly cursor?: Cursor;
}

/** This function gives the cursor of the oldest minute that a fetch did not get: the next query starts at that minute. */
export function cursorOf(missing: Instant): Cursor {
  return { missing: minuteText(missing) };
}

/** This function reads the oldest missing minute of a cursor. A value that is not the start of a minute gives `undefined`. */
export function readCursor(cursor: Cursor | undefined): Instant | undefined {
  const text = cursor?.["missing"];
  const time = text === undefined ? Number.NaN : Date.parse(text);
  return Number.isFinite(time) && time % MINUTE_MS === 0 ? time : undefined;
}

/**
 * This function gives the start of the query at the time `now`. The query asks for the `WINDOW_MINUTES` whole minutes
 * before the current minute, or from the oldest missing minute `missing` when that minute is older. The query asks for
 * at most `MAX_SPAN_MINUTES` minutes before the current minute.
 */
export function queryStart(now: Instant, missing?: Instant): Instant {
  const current = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  const window = current - WINDOW_MINUTES * MINUTE_MS;
  return missing === undefined ? window : Math.max(current - MAX_SPAN_MINUTES * MINUTE_MS, Math.min(window, missing));
}

/** This function gives the path of the query at the time `now`: from `queryStart` to the time `now`. */
export function queryPath(now: Instant, missing?: Instant): string {
  const start = queryStart(now, missing) / 1000;
  return `${FREQUENCY_PATH}?region=${FREQUENCY_REGION}&start=${String(start)}&end=${String(Math.floor(now / 1000))}`;
}

/**
 * This function gives the oldest missing minute after one answer: the first minute from `start` with no complete
 * minute in `minutes`. When no minute is missing, it gives the minute after the newest complete minute.
 */
export function oldestMissing(start: Instant, minutes: readonly Instant[]): Instant {
  const got = new Set(minutes);
  const newest = minutes.reduce((a, b) => Math.max(a, b), start - MINUTE_MS);
  for (let minute = start; minute <= newest; minute += MINUTE_MS) if (!got.has(minute)) return minute;
  return newest + MINUTE_MS;
}

/** The body of the answer of the API for a window with no rows (`fixtures/README.md`). */
export const NO_CONTENT_BODY = "no content available";

/**
 * This function tells if an answer is the answer of the API for a window with no rows: the status 404 and the body
 * `NO_CONTENT_BODY`. Each other 404 is a refusal.
 */
export function isEmptyWindow(reply: Reply | undefined): boolean {
  return reply !== undefined && reply.status === 404 && reply.body.trim() === NO_CONTENT_BODY;
}

/** The observations of one answer, and the value `complete`. */
export interface Read {
  readonly observations: readonly Observation[];
  /** True: the answer has the envelope of the frequency series with its license, and each row is valid. */
  readonly complete: boolean;
  /** The start of each complete minute of the answer, in time order. An answer that is not the frequency series has none. */
  readonly minutes: readonly Instant[];
}

/** This function gives the time of a row: a whole second. Each other value gives `undefined`. */
function secondOf(value: unknown): Instant | undefined {
  const time = readTime(value);
  return time !== undefined && time % 1000 === 0 ? time : undefined;
}

/** This function gives the value of a row: a number or `null`. Each other value gives `undefined`. */
function valueOf(row: Fields): number | null | undefined {
  const values = row["values"];
  if (!isRecord(values)) return undefined;
  const value = values["frequency"];
  return value === null || typeof value === "number" ? value : undefined;
}

/**
 * This function splits an answer into observations. It gives one for each complete minute. A complete minute starts at
 * the time `available_from` or after, and its last second is at the time `available_until` or before. It gives one for
 * each row that is not valid.
 *
 * An answer that is not the frequency series, or that has a different license, gives one observation of the whole body.
 * Then the map tells of the change. A body that does not parse gives `undefined`.
 */
export function readAnswer(reply: Reply, url: string, series: string, fetched: Instant, latency: number): Read | undefined {
  const contentType = reply.headers["content-type"] ?? "application/json";
  const transport = { url, status: reply.status, latency };
  const observation = (body: string): Observation => ({
    id: observationId({ source: SOURCE_ID, contentType, url: series, body }),
    source: SOURCE_ID,
    fetched,
    contentType,
    body,
    transport,
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.body);
  } catch {
    return undefined;
  }
  const from = isRecord(parsed) ? timeOf(parsed, "available_from") : undefined;
  const until = isRecord(parsed) ? timeOf(parsed, "available_until") : undefined;
  if (
    !isRecord(parsed) ||
    parsed["endpoint"] !== "frequency" ||
    parsed["unit"] !== FREQUENCY_UNIT ||
    parsed["timezone"] !== "UTC" ||
    parsed["license"] !== ENERGY_CHARTS_LICENSE ||
    !Array.isArray(parsed["data"]) ||
    from === undefined ||
    until === undefined
  ) {
    return { observations: [observation(reply.body)], complete: false, minutes: [] };
  }
  const minutes = new Map<Instant, (number | null)[]>();
  const invalid = new Set<string>();
  for (const row of parsed["data"] as unknown[]) {
    const time = isRecord(row) ? secondOf(row["timestamp"]) : undefined;
    const value = isRecord(row) ? valueOf(row) : undefined;
    if (time === undefined || value === undefined) {
      invalid.add(JSON.stringify(row));
      continue;
    }
    const minute = Math.floor(time / MINUTE_MS) * MINUTE_MS;
    const values = minutes.get(minute) ?? Array.from({ length: SECONDS }, (): number | null => null);
    // One second twice keeps the last row.
    values[(time - minute) / 1000] = value;
    minutes.set(minute, values);
  }
  // A minute that starts before `available_from` is a part of a minute: the query or the data starts in it.
  const complete = [...minutes].filter(([minute]) => minute >= from && minute + MINUTE_MS - 1000 <= until).sort(([a], [b]) => a - b);
  const bodies = new Set([...complete.map(([minute, values]) => minuteBody(minute, values)), ...invalid]);
  return { observations: [...bodies].map(observation), complete: invalid.size === 0, minutes: complete.map(([minute]) => minute) };
}

/**
 * This function makes the fetch function of the Energy-Charts source. The fetch does not throw for a failure of the
 * source: it gives `{ ok: false }`. It throws only when the signal of the caller aborts.
 *
 * Each fetch is one GET of the past minutes. The answers have no validators, so the fetch sends no condition. The canary
 * check (`checkCanary`) tells of an old series.
 *
 * The cursor holds the oldest missing minute (`oldestMissing`), and the next query starts at that minute (`queryStart`).
 * Thus a gap of the meter that fills after more than `WINDOW_MINUTES` minutes comes in at the next fetch (AL-270).
 *
 * A cut with no framing can look whole to the HTTP client. A cut answer does not parse, so it fails the fetch.
 */
export function createEnergyChartsFetch(options: EnergyChartsFetchOptions): (input: EnergyChartsFetchInput, signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: SOURCE_ID,
    pace: options.pace,
    transport: options.transport,
    baseUrl: options.baseUrl ?? ENERGY_CHARTS_BASE_URL,
    headers: { accept: "application/json", "user-agent": options.userAgent },
    minIntervalMs: options.minIntervalMs ?? MIN_INTERVAL_MS,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    limits: options.limits,
  });
  const now = options.pace.now;
  const series = `${requester.baseUrl}${FREQUENCY_PATH}?region=${FREQUENCY_REGION}`;

  return async (input, signal) => {
    const asked = now();
    const start = queryStart(asked, readCursor(input.cursor));
    const parse = (reply: Reply, { url, fetched, latency }: DocumentFacts) => parsedOr(readAnswer(reply, url, series, fetched, latency));
    const document = await readDocument(requester, { path: queryPath(asked, start), what: "the grid frequency of the past minutes", parse }, undefined, signal);
    // An empty window is a gap of the meter, not a refusal (AL-269). The canary tells of the old series.
    if (!document.ok && isEmptyWindow(document.requested?.answer?.reply)) return { ok: true, observations: [], complete: true, cursor: cursorOf(start) };
    if (!document.ok) return { ok: false, failure: document.failure };
    const read = document.value;
    const cursor = read.minutes.length === 0 && !read.complete ? {} : { cursor: cursorOf(oldestMissing(start, read.minutes)) };
    return { ok: true, observations: read.observations, complete: read.complete, ...cursor };
  };
}
