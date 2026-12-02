import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Observation } from "@mark1russell7/alerts";
import type { AskRequest } from "@mark1russell7/alerts-news-reader";
import { isRecord } from "@mark1russell7/optional/read";
import type { Exchange, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";

import { readCursor } from "./fetch.ts";
import { ANSWERS, ARTLIST, fakeAsk, fakeGeocoder, fakeLadder, fetchWith, json, NOW } from "./fixtures.ts";
import {
  createNominatimGeocoder,
  createPlaceFinder,
  dayOf,
  GEOCODE_MIN_INTERVAL_MS,
  geocodeCursor,
  MAX_GEOCODES_PER_DAY,
  MAX_GEOCODES_PER_FETCH,
  MAX_PLACES,
  NOT_FOUND_RETRY_MS,
  readGeocodeState,
  type Geocoded,
} from "./geocode.ts";
import { mapObservation, NEWS_CREDIT, OSM_CREDIT } from "./map.ts";

interface KeptBody {
  readonly reading: { readonly place?: string; readonly point?: readonly number[] };
  readonly located?: { readonly by: string; readonly name?: string };
}

const kept = (observations: readonly Observation[]): { observation: Observation; body: KeptBody }[] =>
  observations.map((observation) => ({ observation, body: JSON.parse(observation.body) as unknown })).filter((entry): entry is { observation: Observation; body: KeptBody } => isRecord(entry.body) && Object.hasOwn(entry.body, "item"));

/** A synthetic place of the tests, at a generic point. */
const FOUND: Geocoded = { point: [30.5, 40.25], name: "A mountain town, Example Region" };

/** This function gives a list of wildfire articles near the towns of the test, one for each number. */
function wildfires(towns: readonly number[], from = 0): string {
  const articles = towns.map((town, index) => ({ url: `https://news.example/fire/${from + index}`, title: `Wildfire forces evacuation of homes near town ${town}, part ${from + index}`, seendate: "20261202T114500Z" }));
  return JSON.stringify({ articles });
}

/** The answer of the fake model for a list of `wildfires`: the place is the town of the title. */
const townAnswer = (request: AskRequest): unknown => ({ kind: "fire.wildfire", place: /near (town \d+)/.exec(request.user)?.[1] ?? "nowhere", probability: 0.8, reason: "homes evacuated" });

describe("the fetch with a geocoder", () => {
  it("gives a point to a reading with a place and no point, and the body and the report name the geocoder", async () => {
    const geocoder = fakeGeocoder((place) => (place === "a mountain town" ? FOUND : undefined));
    const outcome = await fetchWith(() => json(ARTLIST), fakeLadder(fakeAsk(ANSWERS)), geocoder).fetch();
    if (!outcome.ok) throw new Error(outcome.failure.message);
    // The flood has a point of the model, so only the fire asks the geocoder.
    expect(geocoder.calls).toEqual(["a mountain town"]);
    const [fire, flood] = kept(outcome.observations);
    expect(fire!.body.reading.point).toEqual([30.5, 40.25]);
    expect(fire!.body.located).toEqual({ by: "geocoder", name: FOUND.name });
    expect(flood!.body.located).toEqual({ by: "model" });
    const report = mapObservation(fire!.observation).reports[0]!;
    expect(report.areas).toEqual([{ type: "circle", center: [30.5, 40.25], radiusKm: 25 }]);
    expect(report.parameters["credit"]).toEqual([NEWS_CREDIT, OSM_CREDIT]);
    expect(report.parameters["located"]).toEqual(["geocoder"]);
    expect(mapObservation(flood!.observation).reports[0]?.parameters["credit"]).toEqual([NEWS_CREDIT]);
  });

  it("sends no second request for a cached place, also with other case and spaces", async () => {
    const geocoder = fakeGeocoder(() => FOUND);
    const places = ["a mountain town", "A  Mountain Town "];
    let call = 0;
    const ask = fakeAsk(() => ({ kind: "fire.wildfire", place: places[call++ % 2], probability: 0.8, reason: "homes evacuated" }));
    let list = wildfires([1, 1]);
    const harness = fetchWith(() => json(list), fakeLadder(ask), geocoder);
    const first = await harness.fetch();
    if (!first.ok) throw new Error(first.failure.message);
    expect(kept(first.observations).map((entry) => entry.body.reading.point)).toEqual([FOUND.point, FOUND.point]);
    list = wildfires([1], 10);
    await harness.fetch();
    expect(geocoder.calls).toEqual(["a mountain town"]);
  });

  it("gives the problem no place for a place that the geocoder did not find, and asks again only after a day", async () => {
    const geocoder = fakeGeocoder(() => undefined);
    let list = wildfires([7]);
    const harness = fetchWith(() => json(list), fakeLadder(fakeAsk(townAnswer)), geocoder);
    const first = await harness.fetch();
    if (!first.ok) throw new Error(first.failure.message);
    const [fire] = kept(first.observations);
    expect(fire!.body.located).toBeUndefined();
    expect(mapObservation(fire!.observation)).toEqual({ reports: [], problems: [{ path: "reading.point", message: "no place: the reading has no point", fatal: false }] });
    list = wildfires([7], 10);
    await harness.fetch();
    expect(geocoder.calls).toEqual(["town 7"]);
    harness.advance(NOT_FOUND_RETRY_MS);
    list = wildfires([7], 20);
    await harness.fetch();
    expect(geocoder.calls).toEqual(["town 7", "town 7"]);
  });

  it("asks at most the limit of a fetch, and keeps the count of the day in the cursor", async () => {
    const geocoder = fakeGeocoder(() => FOUND);
    const harness = fetchWith(() => json(wildfires([1, 2, 3, 4, 5])), fakeLadder(fakeAsk(townAnswer)), geocoder);
    await harness.fetch();
    expect(geocoder.calls).toHaveLength(MAX_GEOCODES_PER_FETCH);
    expect(readCursor(harness.cursor()).geocodes).toMatchObject({ day: dayOf(NOW), count: MAX_GEOCODES_PER_FETCH });
  });

  it("never passes the limit of a fetch (property)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 9 }), { maxLength: 20 }), fc.array(fc.boolean(), { minLength: 10, maxLength: 10 }), async (towns, found) => {
        const geocoder = fakeGeocoder((place) => (found[Number(place.slice(5))] === true ? FOUND : undefined));
        await fetchWith(() => json(wildfires(towns)), fakeLadder(fakeAsk(townAnswer)), geocoder).fetch();
        expect(geocoder.calls.length).toBeLessThanOrEqual(MAX_GEOCODES_PER_FETCH);
      }),
      { numRuns: 25 },
    );
  });
});

describe("the place finder", () => {
  it("keeps the limit of the day, and starts a new count on the next UTC day", async () => {
    const geocoder = fakeGeocoder(() => FOUND);
    let time = NOW;
    const finder = createPlaceFinder(geocoder, { day: dayOf(NOW), count: MAX_GEOCODES_PER_DAY - 1, places: [] }, () => time);
    expect(await finder.find("town 1")).toEqual(FOUND);
    expect(await finder.find("town 2")).toBeUndefined();
    expect(geocoder.calls).toEqual(["town 1"]);
    time = NOW + NOT_FOUND_RETRY_MS;
    const next = createPlaceFinder(geocoder, finder.state(), () => time);
    expect(await next.find("town 2")).toEqual(FOUND);
    expect(next.state()).toMatchObject({ day: dayOf(time), count: 1 });
  });

  it("sends no more requests in a fetch after a failed request, and caches nothing for it", async () => {
    const geocoder = fakeGeocoder(() => {
      throw new Error("Nominatim gave HTTP 429");
    });
    const finder = createPlaceFinder(geocoder, undefined, () => NOW);
    expect(await finder.find("town 1")).toBeUndefined();
    expect(await finder.find("town 2")).toBeUndefined();
    expect(geocoder.calls).toEqual(["town 1"]);
    expect(finder.state()).toMatchObject({ count: 1, places: [] });
  });
});

describe("the state of the geocoder in the cursor", () => {
  it("reads its own values, keeps the newest places up to the limit, and leaves out a bad value", () => {
    const places = Array.from({ length: MAX_PLACES + 2 }, (_, index) => (index % 2 === 0 ? { key: `town ${index}`, at: NOW } : { key: `town ${index}`, at: NOW, point: [1, 2] as const, name: "a town" }));
    const state = readGeocodeState(geocodeCursor({ day: "2026-12-02", count: 4, places }).geocodes, geocodeCursor({ day: "2026-12-02", count: 4, places }).places);
    expect(state?.count).toBe(4);
    expect(state?.places).toHaveLength(MAX_PLACES);
    expect(state?.places[0]).toEqual(places[2]);
    expect(state?.places[1]).toEqual(places[3]);
    expect(readGeocodeState('{"day":"bad","count":-1}', '[["a", 1, 500, 2, "x"], ["b", 1], 7, "{"]')).toEqual({ day: "", count: 0, places: [{ key: "b", at: 1 }] });
    expect(readGeocodeState(undefined, undefined)).toBeUndefined();
  });
});

describe("the Nominatim geocoder", () => {
  it("asks with the place text only, names the application, and keeps the interval between two requests", async () => {
    const sent: { exchange: Exchange; at: number }[] = [];
    let time = NOW;
    const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
    let body = JSON.stringify([{ lat: "40.25", lon: "30.5", display_name: FOUND.name }]);
    const transport: Transport = async (exchange) => {
      sent.push({ exchange, at: time });
      return json(body);
    };
    const geocoder = createNominatimGeocoder({ pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport, userAgent: "alerts-tests", baseUrl: "https://geocoder.test" });
    expect(await geocoder("a mountain town")).toEqual(FOUND);
    body = "[]";
    expect(await geocoder("a valley town")).toBeUndefined();
    const url = new URL(sent[0]!.exchange.url);
    expect(url.pathname).toBe("/search");
    expect(Object.fromEntries(url.searchParams)).toEqual({ format: "jsonv2", limit: "1", q: "a mountain town" });
    expect(sent[0]!.exchange.headers["user-agent"]).toBe("alerts-tests");
    expect(sent[1]!.at - sent[0]!.at).toBeGreaterThanOrEqual(GEOCODE_MIN_INTERVAL_MS);
  });
});
