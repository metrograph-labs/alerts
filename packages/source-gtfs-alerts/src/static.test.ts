import { matchPlaces, type Near, type PlaceId, type WatchedPlace } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { areasOf } from "./map.ts";
import { staticPlaces, type StaticFile, type StaticLines } from "./static.ts";

/** This helper gives the lines of each file from a map of texts. */
function linesOf(texts: Readonly<Record<StaticFile, string>>): StaticLines {
  return async function* (file) {
    for (const line of texts[file].split("\n")) yield line;
  };
}

const place: WatchedPlace = { id: "p" as PlaceId, codes: [], at: [10, 50], bufferKm: 1 };
const near: Near = (areas) => matchPlaces({ areas }, [place]).length > 0;

// Two routes: route A runs from the place to a far stop, route B runs only between far stops.
const FEED: Record<StaticFile, string> = {
  "stops.txt": ['﻿stop_id,stop_name,stop_lat,stop_lon', 's1,"Main St, North",50.001,10.001', "s2,Far,50.5,10.5", "s3,Farther,51,11", "s4,No position,,", "s5,Bad,95,10"].join("\r\n"),
  "trips.txt": ["route_id,service_id,trip_id", "A,wk,t1", "A,wk,t2", "B,wk,t3"].join("\n"),
  "stop_times.txt": ["trip_id,arrival_time,departure_time,stop_id,stop_sequence", "t1,08:00:00,08:00:00,s1,1", "t1,08:10:00,08:10:00,s2,2", "t2,09:00:00,09:00:00,s1,1", "t3,10:00:00,10:00:00,s2,1", "t3,10:30:00,10:30:00,s3,2", "t9,11:00:00,11:00:00,s1,1", "t1,12:00:00,12:00:00,s4,3", ""].join("\n"),
};

describe("staticPlaces", () => {
  it("keeps the stops and the routes that meet a place, with the box of the stops of each route", async () => {
    const result = await staticPlaces(linesOf(FEED), near);
    expect(result).toEqual({
      ok: true,
      places: { stops: { s1: [10.001, 50.001] }, routes: { A: { west: 10.001, south: 50.001, east: 10.5, north: 50.5 } }, near: true },
      counts: { stops: 3, routes: 2, nearStops: 1, nearRoutes: 1, unknownRows: 2 },
    });
  });

  it("gives no area for a far stop, and does not use its route in place of it", async () => {
    const result = await staticPlaces(linesOf(FEED), near);
    if (!result.ok) throw new Error(result.problem);
    const feed = { places: result.places };
    expect(areasOf(feed, [{ stopId: "s2", routeId: "A" }])).toEqual([]);
    expect(areasOf(feed, [{ routeId: "A" }])).toHaveLength(1);
    expect(areasOf(feed, [{ stopId: "s1" }])).toEqual([{ type: "circle", center: [10.001, 50.001], radiusKm: 0.2 }]);
  });

  it("gives a problem for a missing column, a file with no header and a file past its limit", async () => {
    expect(await staticPlaces(linesOf({ ...FEED, "trips.txt": "route_id,service_id\nA,wk" }), near)).toEqual({ ok: false, problem: 'the file trips.txt has no column "trip_id"' });
    expect(await staticPlaces(linesOf({ ...FEED, "stops.txt": "" }), near)).toEqual({ ok: false, problem: 'the file stops.txt has no column "stop_id", "stop_lat", "stop_lon"' });
    expect(await staticPlaces(linesOf(FEED), near, { stopTimes: 3 })).toEqual({ ok: false, problem: "the file stop_times.txt has more than 3 rows" });
  });

  it("gives a problem with the text of an error of the lines", async () => {
    const lines: StaticLines = async function* (file) {
      if (file === "trips.txt") throw new Error("the entry has a bad CRC-32");
      yield* linesOf(FEED)(file);
    };
    expect(await staticPlaces(lines, near)).toEqual({ ok: false, problem: "the static feed cannot be read: the entry has a bad CRC-32" });
  });

  it("keeps nothing when no area meets a place", async () => {
    const result = await staticPlaces(linesOf(FEED), () => false);
    expect(result.ok && result.places).toEqual({ stops: {}, routes: {}, near: true });
  });
});
