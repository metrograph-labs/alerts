/**
 * The places of the transit feeds (AL-83). A report of a GTFS Realtime feed gets an area only from the stops and the
 * routes of its static feed. The keeper reads one static feed at a time after a pass. It keeps only the stops and the
 * route boxes that meet a place, in a file of the private folder. The sources read the places at each map, so a new
 * read needs no new start. Only the match on this computer reads the positions of the places, and no request holds them.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Duration, Instant, Near, WatchedPlace } from "@mark1russell7/alerts";
import { staticPlaces, zipLines, type FeedPlaces, type GtfsFeed, type StaticFetch, type StaticLimits } from "@mark1russell7/alerts-source-gtfs-alerts";
import { errorMessage } from "@mark1russell7/text";
import { writeFileAtomicSync } from "@procedures/fs/files";
import type { PhaseScope } from "./block-watch.ts";
import type { Condition } from "polite-crawler/api";
import { z } from "zod";

/** The file of the places of the transit feeds in the private folder. */
export const TRANSIT_PLACES_FILE = "transit-places.json";

/** The format of the file of the places. */
export const TRANSIT_PLACES_FORMAT = "alerts-transit-places/1";

/** The age of the places of a feed at which the keeper reads its static feed again: seven days. */
export const PLACES_REFRESH: Duration = 7 * 24 * 3_600_000;

/** The wait after a failed read of a static feed: one day. */
export const PLACES_RETRY: Duration = 24 * 3_600_000;

/**
 * The row limits of a static feed for the keeper. They are less than the defaults of `staticPlaces`, because the keeper
 * runs in the process of the runtime. A larger feed gives a problem, and its reports keep no area.
 */
export const KEEPER_STATIC_LIMITS: StaticLimits = { stops: 200_000, trips: 500_000, stopTimes: 20_000_000 };

/** The record of one feed in the file of the places. */
export interface PlacesEntry {
  /** The key of the places of the configuration at the read (`placesKey`). Another key makes the record old. */
  readonly key: string;
  /** The URL of the static feed of the read. */
  readonly url: string;
  /** The time of the last read. After a failure that keeps old places, the time is earlier, so the next read is due after `PLACES_RETRY`. */
  readonly at: Instant;
  /** The places of the feed, or `undefined` after a failure. */
  readonly places?: FeedPlaces;
  /** The validators of the last good answer. */
  readonly condition?: Condition;
  /** The problem of the last read, when it failed. */
  readonly problem?: string;
}

/** The cache of the places of the transit feeds. */
export interface TransitPlacesCache {
  /** This function gives the record of each feed, by its id. A missing or bad file gives no record. It does not throw. */
  read(): ReadonlyMap<string, PlacesEntry>;
  /** This function replaces the file. It throws when the write fails. */
  write(entries: ReadonlyMap<string, PlacesEntry>): void;
}

const position = z.tuple([z.number(), z.number()]);
const box = z.object({ west: z.number(), south: z.number(), east: z.number(), north: z.number() });
const entrySchema = z.object({
  key: z.string(),
  url: z.string(),
  at: z.number().int().nonnegative(),
  places: z.object({ stops: z.record(z.string(), position).optional(), routes: z.record(z.string(), box).optional(), near: z.boolean().optional() }).optional(),
  condition: z.object({ etag: z.string().optional(), lastModified: z.string().optional(), digest: z.string() }).optional(),
  problem: z.string().optional(),
});
const fileSchema = z.object({ format: z.literal(TRANSIT_PLACES_FORMAT), feeds: z.record(z.string(), entrySchema) });

/** This function removes the absent fields that zod gives as `undefined`, for the optional fields of the strict types. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

/**
 * This function opens the cache of the places in a file. A missing file gives no record. A bad file gives no record and
 * one call of `onBad`, and the next write replaces it. The text of `onBad` holds no path.
 */
export function openTransitPlacesCache(path: string, onBad?: (problem: string) => void): TransitPlacesCache {
  return {
    read() {
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") onBad?.(`the file ${TRANSIT_PLACES_FILE} cannot be read: ${(error as NodeJS.ErrnoException).code ?? "an error"}`);
        return new Map();
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        onBad?.(`the file ${TRANSIT_PLACES_FILE} is not JSON`);
        return new Map();
      }
      const parsed = fileSchema.safeParse(value);
      if (!parsed.success) {
        onBad?.(`the file ${TRANSIT_PLACES_FILE} is not a file of places`);
        return new Map();
      }
      return new Map(
        Object.entries(parsed.data.feeds).map(([id, entry]) => {
          const places = entry.places === undefined ? undefined : (defined(entry.places) as FeedPlaces);
          const condition = entry.condition === undefined ? undefined : defined(entry.condition);
          return [id, defined({ ...entry, places, condition }) as PlacesEntry];
        }),
      );
    },
    write(entries) {
      const feeds = Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
      writeFileAtomicSync(path, `${JSON.stringify({ format: TRANSIT_PLACES_FORMAT, feeds })}\n`, { mode: 0o600 });
    },
  };
}

/**
 * This function gives the key of the places of the configuration: a hash of the id, the position and the buffer of each
 * place. A change of a place gives another key, and the keeper reads each static feed again.
 */
export function placesKey(places: readonly WatchedPlace[]): string {
  const parts = places.map((place) => [place.id, place.at ?? null, place.bufferKm]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** The outcome of one read of a static feed. It has no id of a feed, no URL and no place. */
export type PlacesOutcome =
  | { readonly ok: true; readonly changed: boolean; readonly stops: number; readonly routes: number }
  | { readonly ok: false; readonly step: "fetch" | "read" | "write"; readonly error: unknown };

/** This function gives a text about a failed read of a static feed, or `undefined` for a good read. */
export function placesReport(outcome: PlacesOutcome): string | undefined {
  if (outcome.ok) return undefined;
  if (outcome.step === "write") return `The places of a transit feed were not written: ${errorMessage(outcome.error)}`;
  return `The read of the static feed of a transit feed failed. The runtime tries again after ${String(PLACES_RETRY / 3_600_000)} hours: ${errorMessage(outcome.error)}`;
}

/** The environment variable that stops the reads of the static feeds on one copy, with the value `off`. */
export const TRANSIT_PLACES_SWITCH = "ALERTS_TRANSIT_PLACES";

/**
 * The time from the open of the instance to the first read of a static feed: 10 minutes. The read of a ZIP file uses the
 * processor and the memory. Thus it does not come in the first minutes of a start, when the checks of the service run.
 */
export const PLACES_START_DELAY: number = 10 * 60_000;

/** The options of `keepTransitPlaces`. */
export interface TransitPlacesOptions {
  readonly cache: TransitPlacesCache;
  /** The records at the open of the instance. The keeper changes this map, and the sources read it. */
  readonly entries: Map<string, PlacesEntry>;
  /** The feeds of the instance. */
  readonly feeds: readonly GtfsFeed[];
  readonly fetch: StaticFetch;
  readonly now: () => Instant;
  /** The match with the places on this computer. */
  readonly near: Near;
  /** The key of the places of the configuration (`placesKey`). */
  readonly key: string;
  /** The row limits of a static feed. The default is `KEEPER_STATIC_LIMITS`. */
  readonly limits?: StaticLimits;
  /** The keeper starts no read before this time. With no value, the first pass can start a read. */
  readonly notBefore?: Instant;
  /** The keeper gives the outcome of each read to this function. */
  readonly onPlaces?: ((outcome: PlacesOutcome) => void) | undefined;
  /** This function names each write of the records for the watch of long blocks (AL-222). A write holds the JSON text of each record. */
  readonly steps?: PhaseScope | undefined;
}

/** The keeper of the places of the transit feeds. */
export interface TransitPlacesKeeper {
  /** This function starts the read of the next due static feed, when no read is in progress. It does not wait for the read. */
  afterPass(): void;
  /** This function waits for the end of the read in progress. It does not throw. */
  idle(): Promise<void>;
  /** This function stops the read in progress and waits for its end. */
  close(): Promise<void>;
}

/**
 * This function gives the places of one feed from the records: the places of a record with the current key, or
 * `undefined`. Thus a change of the places of the configuration stops the old places at once.
 */
export function entryPlaces(entries: ReadonlyMap<string, PlacesEntry>, feedId: string, key: string): FeedPlaces | undefined {
  const entry = entries.get(feedId);
  return entry === undefined || entry.key !== key ? undefined : entry.places;
}

/**
 * This function makes the keeper of the places. After each pass, it reads at most one static feed. That feed is the first
 * feed of `feeds` with no record, with a record of another key or URL, or with an old record. A feed with no static URL
 * has no read.
 */
export function keepTransitPlaces(options: TransitPlacesOptions): TransitPlacesKeeper {
  const stop = new AbortController();
  let running: Promise<void> | undefined;
  let closed = false;
  const report = (outcome: PlacesOutcome): void => {
    try {
      options.onPlaces?.(outcome);
    } catch {
      // The hook only reports. A fault of the hook does not stop the keeper.
    }
  };
  const due = (feed: GtfsFeed, now: Instant): string | undefined => {
    const url = feed.statics?.[0];
    if (url === undefined) return undefined;
    const entry = options.entries.get(feed.id);
    if (entry === undefined || entry.key !== options.key || entry.url !== url) return url;
    return now - entry.at >= (entry.places === undefined ? PLACES_RETRY : PLACES_REFRESH) ? url : undefined;
  };
  const write = (): void => options.cache.write(options.entries);
  const save = (): void => {
    try {
      if (options.steps === undefined) write();
      else options.steps("transit: write of the places of a static feed", write);
    } catch (error) {
      // The records in memory stay current. The next start reads the static feeds again.
      report({ ok: false, step: "write", error });
    }
  };
  const fail = (feed: GtfsFeed, url: string, step: "fetch" | "read", error: unknown): void => {
    const old = options.entries.get(feed.id);
    // A failure keeps the places of the last good read with the same key, and waits `PLACES_RETRY` before the next read.
    const kept = old !== undefined && old.key === options.key && old.url === url ? old : undefined;
    const retryAt = options.now() - PLACES_REFRESH + PLACES_RETRY;
    const entry: PlacesEntry =
      kept?.places === undefined
        ? { key: options.key, url, at: options.now(), problem: errorMessage(error) }
        : { ...kept, at: retryAt, problem: errorMessage(error) };
    options.entries.set(feed.id, entry);
    save();
    report({ ok: false, step, error });
  };
  const read = async (feed: GtfsFeed, url: string): Promise<void> => {
    const old = options.entries.get(feed.id);
    const last = old !== undefined && old.key === options.key && old.url === url && old.places !== undefined ? old.condition : undefined;
    let fetched: Awaited<ReturnType<StaticFetch>>;
    try {
      fetched = await options.fetch(url, last, stop.signal);
    } catch (error) {
      // The close aborts the read. That abort is not a fault.
      if (!stop.signal.aborted) fail(feed, url, "fetch", error);
      return;
    }
    if (!fetched.ok) return fail(feed, url, "fetch", new Error(fetched.failure.message));
    if (fetched.bytes === undefined && old?.places !== undefined) {
      options.entries.set(feed.id, { ...old, at: options.now(), ...(fetched.condition === undefined ? {} : { condition: fetched.condition }) });
      save();
      report({ ok: true, changed: false, stops: Object.keys(old.places.stops ?? {}).length, routes: Object.keys(old.places.routes ?? {}).length });
      return;
    }
    if (fetched.bytes === undefined) return fail(feed, url, "fetch", new Error("a 304 answer with no places"));
    const result = await staticPlaces(zipLines(fetched.bytes), options.near, options.limits ?? KEEPER_STATIC_LIMITS);
    if (stop.signal.aborted) return;
    if (!result.ok) return fail(feed, url, "read", new Error(result.problem));
    options.entries.set(feed.id, { key: options.key, url, at: options.now(), places: result.places, ...(fetched.condition === undefined ? {} : { condition: fetched.condition }) });
    save();
    report({ ok: true, changed: true, stops: result.counts.nearStops, routes: result.counts.nearRoutes });
  };
  return {
    afterPass() {
      if (closed || running !== undefined) return;
      const now = options.now();
      if (options.notBefore !== undefined && now < options.notBefore) return;
      for (const feed of options.feeds) {
        const url = due(feed, now);
        if (url === undefined) continue;
        running = read(feed, url)
          .catch((error: unknown) => report({ ok: false, step: "read", error }))
          .finally(() => {
            running = undefined;
          });
        return;
      }
    },
    idle: async () => {
      await running;
    },
    async close() {
      if (closed) return;
      closed = true;
      stop.abort(new Error("The instance closed the keeper of the transit places."));
      await running;
    },
  };
}
