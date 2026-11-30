import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { matchPlaces, type Near, type PlaceId, type WatchedPlace } from "@mark1russell7/alerts";
import { writeZipEntries } from "@mark1russell7/files/archive";
import type { GtfsFeed, StaticFetch, StaticFetched } from "@mark1russell7/alerts-source-gtfs-alerts";
import { afterEach, describe, expect, it } from "vitest";
import { entryPlaces, keepTransitPlaces, openTransitPlacesCache, placesKey, PLACES_REFRESH, PLACES_RETRY, PLACES_START_DELAY, placesReport, type PlacesEntry, type PlacesOutcome, TRANSIT_PLACES_FILE } from "./transit-places.ts";

const place: WatchedPlace = { id: "p" as PlaceId, codes: [], at: [10, 50], bufferKm: 1 };
const near: Near = (areas) => matchPlaces({ areas }, [place]).length > 0;
const KEY = placesKey([place]);
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const ZIP = writeZipEntries([
  { name: "stops.txt", bytes: encode("stop_id,stop_lat,stop_lon\ns1,50.001,10.001\ns2,50.5,10.5\n") },
  { name: "trips.txt", bytes: encode("route_id,trip_id\nA,t1\n") },
  { name: "stop_times.txt", bytes: encode("trip_id,stop_id\nt1,s1\nt1,s2\n") },
]);
const PLACES = { stops: { s1: [10.001, 50.001] }, routes: { A: { west: 10.001, south: 50.001, east: 10.5, north: 50.5 } }, near: true };

const feed = (id: string, statics?: readonly string[]): GtfsFeed => ({
  id,
  title: id,
  url: `https://rt.example.test/${id}.pb`,
  origin: id,
  box: { west: 9, south: 49, east: 11, north: 51 },
  ...(statics === undefined ? {} : { statics }),
});

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const cacheFile = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "alerts-places-"));
  folders.push(folder);
  return join(folder, TRANSIT_PLACES_FILE);
};

/** This function makes a keeper whose fetch gives the answers in turn, and then the last answer again. */
const keeperWith = (answers: readonly StaticFetched[], feeds: readonly GtfsFeed[], entries = new Map<string, PlacesEntry>(), notBefore?: number) => {
  const path = cacheFile();
  const cache = openTransitPlacesCache(path);
  const asked: { url: string; last: unknown }[] = [];
  let index = 0;
  const fetch: StaticFetch = async (url, last) => {
    asked.push({ url, last });
    const answer = answers[Math.min(index++, answers.length - 1)];
    if (answer === undefined) throw new Error("no answer");
    return answer;
  };
  let time = Date.parse("2026-11-29T12:00:00Z");
  const outcomes: PlacesOutcome[] = [];
  const keeper = keepTransitPlaces({ cache, entries, feeds, fetch, now: () => time, near, key: KEY, ...(notBefore === undefined ? {} : { notBefore }), onPlaces: (outcome) => outcomes.push(outcome) });
  const pass = async (): Promise<void> => {
    keeper.afterPass();
    await keeper.idle();
  };
  return { keeper, cache, entries, asked, outcomes, pass, advance: (ms: number) => void (time += ms) };
};

describe("keepTransitPlaces", () => {
  it("reads one static feed after each pass, keeps its places in the file, and sends the validators after seven days", async () => {
    const { cache, entries, asked, outcomes, pass, advance } = keeperWith(
      [{ ok: true, bytes: ZIP, condition: { etag: '"s1"', digest: "d" } }, { ok: true, bytes: undefined, condition: { etag: '"s1"', digest: "d" } }],
      [feed("mdb-2", ["https://files.example.test/2.zip"]), feed("mdb-1", ["https://files.example.test/1.zip"]), feed("mdb-3")],
    );
    await pass();
    expect(asked).toEqual([{ url: "https://files.example.test/2.zip", last: undefined }]);
    expect(entryPlaces(entries, "mdb-2", KEY)).toEqual(PLACES);
    expect(outcomes).toEqual([{ ok: true, changed: true, stops: 1, routes: 1 }]);
    await pass();
    expect(asked[1]?.url).toBe("https://files.example.test/1.zip");
    await pass();
    // Each feed with a static URL has current places, and the feed with no URL has no read.
    expect(asked).toHaveLength(2);
    expect(entryPlaces(cache.read(), "mdb-2", KEY)).toEqual(PLACES);

    advance(PLACES_REFRESH);
    await pass();
    expect(asked[2]).toEqual({ url: "https://files.example.test/2.zip", last: { etag: '"s1"', digest: "d" } });
    expect(entryPlaces(entries, "mdb-2", KEY)).toEqual(PLACES);
    expect(outcomes.at(-1)).toMatchObject({ ok: true, changed: false });
  });

  it("starts no read before the time notBefore", async () => {
    const start = Date.parse("2026-11-29T12:00:00Z");
    const { asked, pass, advance } = keeperWith([{ ok: true, bytes: ZIP }], [feed("mdb-1", ["https://files.example.test/1.zip"])], new Map(), start + PLACES_START_DELAY);
    await pass();
    advance(PLACES_START_DELAY - 1);
    await pass();
    expect(asked).toHaveLength(0);
    advance(1);
    await pass();
    expect(asked).toHaveLength(1);
  });

  it("keeps the old places after a failure, and reads again after the retry wait", async () => {
    const entries = new Map<string, PlacesEntry>([["mdb-1", { key: KEY, url: "https://files.example.test/1.zip", at: 0, places: PLACES as PlacesEntry["places"] & object }]]);
    const { asked, outcomes, pass, advance } = keeperWith([{ ok: false, failure: { kind: "server", message: "HTTP 503" } }], [feed("mdb-1", ["https://files.example.test/1.zip"])], entries);
    await pass();
    expect(entryPlaces(entries, "mdb-1", KEY)).toEqual(PLACES);
    expect(placesReport(outcomes[0] as PlacesOutcome)).toContain("HTTP 503");
    await pass();
    expect(asked).toHaveLength(1);
    advance(PLACES_RETRY);
    await pass();
    expect(asked).toHaveLength(2);
  });

  it("gives no places for a record of other places, and reads the feed again", async () => {
    const entries = new Map<string, PlacesEntry>([["mdb-1", { key: "old", url: "https://files.example.test/1.zip", at: Date.parse("2026-11-29T00:00:00Z"), places: PLACES as PlacesEntry["places"] & object }]]);
    expect(entryPlaces(entries, "mdb-1", KEY)).toBeUndefined();
    const { asked, pass } = keeperWith([{ ok: true, bytes: ZIP }], [feed("mdb-1", ["https://files.example.test/1.zip"])], entries);
    await pass();
    expect(asked).toEqual([{ url: "https://files.example.test/1.zip", last: undefined }]);
    expect(entryPlaces(entries, "mdb-1", KEY)).toEqual(PLACES);
  });

  it("gives a problem for bytes that are not a static feed, with no places", async () => {
    const { entries, outcomes, pass } = keeperWith([{ ok: true, bytes: encode("not a zip") }], [feed("mdb-1", ["https://files.example.test/1.zip"])]);
    await pass();
    expect(entryPlaces(entries, "mdb-1", KEY)).toBeUndefined();
    expect(outcomes[0]).toMatchObject({ ok: false, step: "read" });
  });
});

describe("openTransitPlacesCache", () => {
  it("gives no record for a missing or bad file, and reads its own write", () => {
    const path = cacheFile();
    const problems: string[] = [];
    const cache = openTransitPlacesCache(path, (problem) => problems.push(problem));
    expect(cache.read().size).toBe(0);
    writeFileSync(path, "{");
    expect(cache.read().size).toBe(0);
    expect(problems).toEqual([`the file ${TRANSIT_PLACES_FILE} is not JSON`]);
    const entries = new Map<string, PlacesEntry>([["mdb-1", { key: KEY, url: "https://files.example.test/1.zip", at: 5, places: PLACES as PlacesEntry["places"] & object, condition: { digest: "d" } }]]);
    cache.write(entries);
    expect(cache.read()).toEqual(entries);
  });

  it("gives another key when a place moves", () => {
    expect(placesKey([{ ...place, at: [10, 50.1] }])).not.toBe(KEY);
    expect(placesKey([place])).toBe(KEY);
  });
});
