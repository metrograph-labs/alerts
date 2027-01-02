/**
 * The geocoder of the news source. A reading of the ladder can name a place with no point. The fetch then asks a
 * geocoder for the point of the place, and writes the point into the observation. Thus the map stays pure.
 *
 * The query text is the place text that the model read from a public news article. It is not a place of a user at any time. The
 * query has no country code and no other data of a user.
 *
 * The default geocoder is `geocode()` of `@procedures/geo` on the public Nominatim server of OpenStreetMap. The usage
 * policy of that server has these rules, and this module obeys them:
 *
 * - A script that runs at regular intervals sends at most 4 requests each minute. The pace keeps 15 seconds between two requests.
 * - The `User-Agent` names the application.
 * - The client keeps the results in a cache, and does not send the same query again and again.
 * - The data is © OpenStreetMap contributors under the ODbL. Each report with a point of the geocoder gives the credit `OSM_CREDIT`.
 * - The bulk rules permit one machine only. Thus only one copy of the runtime turns on the geocoder.
 *
 * Each fetch sends at most `MAX_GEOCODES_PER_FETCH` requests, and each UTC day at most `MAX_GEOCODES_PER_DAY`. The
 * cursor keeps the count of the day and the cache of places.
 */

import type { Instant, Position } from "@mark1russell7/alerts";
import { createRequester, readDocument } from "@mark1russell7/alerts-fetch";
import { isRecord } from "@mark1russell7/optional/read";
import { searchKey } from "@mark1russell7/text";
import { truncate } from "@mark1russell7/text/length";
import { foldSpace } from "@mark1russell7/text/space";
import type { FetchJson } from "@procedures/geo";
import type { Pace, Transport } from "polite-crawler/api";

import { SOURCE_ID } from "./map.ts";

/**
 * The shortest time between two requests to the geocoder, in milliseconds. The policy of Nominatim permits at most
 * 4 requests each minute for a script that runs at regular intervals.
 */
export const GEOCODE_MIN_INTERVAL_MS = 15_000;

/**
 * The base URL of the public Nominatim server. The type is the type of the constant of `@procedures/geo`, thus the typecheck
 * fails when the two values differ. The value is here because an import of the constant loads the whole package.
 */
const NOMINATIM_BASE_URL: typeof import("@procedures/geo").NOMINATIM_URL = "https://nominatim.openstreetmap.org";

/** The longest time of one request to the geocoder, in milliseconds. */
export const GEOCODE_TIMEOUT_MS = 10_000;

/**
 * The most requests to the geocoder in one fetch. With `GEOCODE_MIN_INTERVAL_MS`, three requests take approximately 30 seconds,
 * so the fetch stays inside its time limit.
 */
export const MAX_GEOCODES_PER_FETCH = 3;

/** The most requests to the geocoder in one UTC day. The cursor keeps the count of the day. */
export const MAX_GEOCODES_PER_DAY = 200;

/** The most places in the cache of the cursor. The place of the oldest use leaves the cache first. */
export const MAX_PLACES = 1000;

/** The time after which the geocoder gets a place again that it did not find: one day, in milliseconds. */
export const NOT_FOUND_RETRY_MS = 86_400_000;

/** The longest place text that the fetch sends to the geocoder. A longer text is not the name of a place. */
export const MAX_QUERY_LENGTH = 200;

/** The longest display name of a place in the cache. A longer name gets a cut. */
export const MAX_PLACE_NAME = 120;

/** The point of one place from the geocoder, and the display name of the place. */
export interface Geocoded {
  /** The point of the place (WGS 84, longitude then latitude). */
  readonly point: Position;
  /** The display name of the place that the geocoder found. */
  readonly name: string;
}

/**
 * A geocoder: it gives the point of a place text, or `undefined` when it finds no place. It throws when the request
 * fails. The place text comes from a public news article, not from a user.
 */
export type PlaceGeocoder = (place: string, signal?: AbortSignal) => Promise<Geocoded | undefined>;

/** The options of the Nominatim geocoder. */
export interface NominatimOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The policy of Nominatim asks for a value that names the application. */
  readonly userAgent: string;
  /** The base URL of the server. The default is the public server. A configuration can change the server with no new code. */
  readonly baseUrl?: string;
  /** The longest time of one request, in milliseconds. The default is `GEOCODE_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
}

/**
 * This function makes a geocoder on `geocode()` of `@procedures/geo`. Its fetch sends each request through
 * polite-crawler at the pace of the host, with at least `GEOCODE_MIN_INTERVAL_MS` between two requests.
 *
 * The first request loads `@procedures/geo`. The package and its own copies of `@procedures/client` and
 * `@procedures/compiler` hold approximately 12 MB of live memory. Thus a runtime with no geocoder does not pay for them.
 */
export function createNominatimGeocoder(options: NominatimOptions): PlaceGeocoder {
  const timeoutMs = options.timeoutMs ?? GEOCODE_TIMEOUT_MS;
  const requester = createRequester({
    source: SOURCE_ID,
    pace: options.pace,
    transport: options.transport,
    baseUrl: options.baseUrl ?? NOMINATIM_BASE_URL,
    headers: { accept: "application/json", "user-agent": options.userAgent },
    timeoutMs,
    minIntervalMs: GEOCODE_MIN_INTERVAL_MS,
  });
  const fetchJson: FetchJson = async (url, init) => {
    if (!url.startsWith(`${requester.baseUrl}/`)) throw new Error(`the geocoder asked for a URL of another server: ${url}`);
    // The geocoder parses the body, so the parser of the request gives the text.
    const path = url.slice(requester.baseUrl.length);
    const document = await readDocument(requester, { path, what: "the point of a place of a news article", parse: ({ body }) => ({ ok: true, value: body }) }, undefined, init.signal);
    if (!document.ok) {
      if (document.requested?.answer === undefined) throw new Error(document.failure.message);
      return { ok: false, status: document.requested.answer.reply.status, json: async () => null };
    }
    return { ok: true, status: document.status, json: async () => JSON.parse(document.value) as unknown };
  };
  return async (place, signal) => {
    const { geocode } = await import("@procedures/geo");
    const found = await geocode(place, { userAgent: options.userAgent, baseUrl: requester.baseUrl, timeoutMs, signal, fetch: fetchJson });
    return found === undefined ? undefined : { point: [found.lon, found.lat], name: found.displayName };
  };
}

/** One place of the cache: the point and the name of a found place. A place that the geocoder did not find has no point. */
export interface PlaceEntry {
  /** The cache key of the place text. */
  readonly key: string;
  /** The time of the last request or use of the place. */
  readonly at: Instant;
  readonly point?: Position;
  readonly name?: string;
}

/** The state of the geocoder between two fetches: the count of requests of a UTC day, and the cache of places. */
export interface GeocodeState {
  /** The UTC day of the count, as `YYYY-MM-DD`. */
  readonly day: string;
  /** The count of requests in the day. */
  readonly count: number;
  /** The places of the cache, from the oldest use. */
  readonly places: readonly PlaceEntry[];
}

/** This function gives the UTC day of an instant, as `YYYY-MM-DD`. */
export function dayOf(at: Instant): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** This function gives the query text of a place: the text with single spaces and no space at its ends. */
export function queryOf(place: string): string {
  return foldSpace(place);
}

/** This function gives the cache key of a place: the search key of its query text, so the case of the letters is not significant. */
export function placeKey(place: string): string {
  return searchKey(queryOf(place));
}

/** This function tells if a value is a valid WGS 84 point: a longitude from -180 to 180 and a latitude from -90 to 90. */
function validPoint(lon: unknown, lat: unknown): boolean {
  return typeof lon === "number" && typeof lat === "number" && Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
}

/** The form of a day of the state. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * This function reads the state of the geocoder from two values of the cursor: `geocodes` (the count of the day) and
 * `places` (the cache). A value that is not valid is left out.
 */
export function readGeocodeState(geocodes: string | undefined, places: string | undefined): GeocodeState | undefined {
  if (geocodes === undefined && places === undefined) return undefined;
  let day = "";
  let count = 0;
  const entries: PlaceEntry[] = [];
  try {
    const value: unknown = JSON.parse(geocodes ?? "null");
    if (isRecord(value) && typeof value["day"] === "string" && DAY.test(value["day"]) && typeof value["count"] === "number" && Number.isInteger(value["count"]) && value["count"] >= 0) {
      day = value["day"];
      count = value["count"];
    }
  } catch {
    day = "";
  }
  try {
    const value: unknown = JSON.parse(places ?? "[]");
    for (const row of Array.isArray(value) ? value.slice(-MAX_PLACES) : []) {
      if (!Array.isArray(row)) continue;
      const [key, at, lon, lat, name] = row as unknown[];
      if (typeof key !== "string" || key === "" || typeof at !== "number" || !Number.isFinite(at)) continue;
      if (row.length === 2) entries.push({ key, at });
      else if (row.length === 5 && validPoint(lon, lat) && typeof name === "string") entries.push({ key, at, point: [lon as number, lat as number], name });
    }
  } catch {
    entries.length = 0;
  }
  return { day, count, places: entries };
}

/** This function gives the two values of the cursor of a state: `geocodes` and `places`. It keeps the newest `MAX_PLACES` places. */
export function geocodeCursor(state: GeocodeState): { readonly geocodes: string; readonly places: string } {
  const rows = state.places.slice(-MAX_PLACES).map((entry) => (entry.point === undefined ? [entry.key, entry.at] : [entry.key, entry.at, entry.point[0], entry.point[1], entry.name ?? ""]));
  return { geocodes: JSON.stringify({ day: state.day, count: state.count }), places: JSON.stringify(rows) };
}

/** The finder of the points of one fetch: it uses the cache first, and asks the geocoder inside the limits. */
export interface PlaceFinder {
  /** This function gives the point of a place, or `undefined`. It throws only when the signal of the caller aborts. */
  find(place: string, signal?: AbortSignal): Promise<Geocoded | undefined>;
  /** The count of requests to the geocoder in this fetch. */
  readonly asked: () => number;
  /** This function gives the state for the cursor of the next fetch. */
  readonly state: () => GeocodeState;
}

/**
 * This function makes the finder of one fetch. The finder obeys these rules:
 *
 * - A place of the cache sends no request. A place that the geocoder did not find sends no request for `NOT_FOUND_RETRY_MS`.
 * - The finder sends at most `MAX_GEOCODES_PER_FETCH` requests, and at most `MAX_GEOCODES_PER_DAY` in a UTC day. Each sent request counts, also a failed request.
 * - After a failed request, the finder sends no more requests in this fetch. A failed request writes nothing into the cache.
 * - An empty place text and a text longer than `MAX_QUERY_LENGTH` send no request.
 */
export function createPlaceFinder(geocoder: PlaceGeocoder, state: GeocodeState | undefined, now: () => Instant): PlaceFinder {
  const places = new Map<string, PlaceEntry>((state?.places ?? []).map((entry) => [entry.key, entry]));
  let day = state?.day ?? dayOf(now());
  let count = state?.count ?? 0;
  let asked = 0;
  let stopped = false;
  const remember = (entry: PlaceEntry): void => {
    places.delete(entry.key);
    places.set(entry.key, entry);
    while (places.size > MAX_PLACES) {
      const oldest = places.keys().next();
      if (oldest.done === true) break;
      places.delete(oldest.value);
    }
  };

  async function find(place: string, signal?: AbortSignal): Promise<Geocoded | undefined> {
    const query = queryOf(place);
    if (query === "" || query.length > MAX_QUERY_LENGTH) return undefined;
    const key = searchKey(query);
    const at = now();
    const cached = places.get(key);
    if (cached?.point !== undefined) {
      remember({ ...cached, at });
      return { point: cached.point, name: cached.name ?? query };
    }
    if (cached !== undefined && at - cached.at < NOT_FOUND_RETRY_MS) return undefined;
    const today = dayOf(at);
    if (today !== day) {
      day = today;
      count = 0;
    }
    if (stopped || asked >= MAX_GEOCODES_PER_FETCH || count >= MAX_GEOCODES_PER_DAY) return undefined;
    asked += 1;
    count += 1;
    let found: Geocoded | undefined;
    try {
      found = await geocoder(query, signal);
    } catch (error) {
      if (signal?.aborted === true) throw error;
      stopped = true;
      return undefined;
    }
    if (found === undefined || !validPoint(found.point[0], found.point[1])) {
      remember({ key, at: now() });
      return undefined;
    }
    const name = truncate(found.name, MAX_PLACE_NAME);
    remember({ key, at: now(), point: [found.point[0], found.point[1]], name });
    return { point: [found.point[0], found.point[1]], name };
  }

  return { find, asked: () => asked, state: () => ({ day, count, places: [...places.values()] }) };
}
