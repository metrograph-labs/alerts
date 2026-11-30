/**
 * The reader of the places of a static GTFS feed: the position of each stop and the box of each route (AL-83).
 *
 * The reader reads `stops.txt`, `trips.txt` and `stop_times.txt` line by line. It holds the stops and the route of each
 * trip. It does not hold the rows of `stop_times.txt`, because that file can have tens of millions of rows. The box of a route is
 * the box of the stops of its trips.
 *
 * The result keeps only the stops and the routes whose area meets a watched place. The caller gives that test. Thus the
 * result of a large network stays small. The test is the match `near` of the core (`sourceNear`), so the result keeps each stop and
 * route that the match of a report keeps. The result has the flag `near`, so a stop that the result does not keep gives no
 * area (`areasOf`).
 */

import type { Near, Position } from "@mark1russell7/alerts";
import { errorMessage } from "@mark1russell7/text";
import { parseCsv } from "@procedures/json/csv";
import { boxArea, type Box, type FeedPlaces } from "./feed.ts";
import { STOP_RADIUS_KM } from "./map.ts";

/** The three files of a static feed that the reader reads, in the order of the read. */
export const STATIC_FILES = ["stops.txt", "trips.txt", "stop_times.txt"] as const;

/** The name of a file of a static feed that the reader reads. */
export type StaticFile = (typeof STATIC_FILES)[number];

/** The limits of a read. A file with more rows than its limit stops the read with a problem. */
export interface StaticLimits {
  /** The most rows of `stops.txt`. */
  readonly stops?: number;
  /** The most rows of `trips.txt`. */
  readonly trips?: number;
  /** The most rows of `stop_times.txt`. */
  readonly stopTimes?: number;
}

/** The default limits. They are larger than the largest city network, and they stop a national feed of each bus line. */
export const DEFAULT_STATIC_LIMITS: Required<StaticLimits> = Object.freeze({ stops: 500_000, trips: 2_000_000, stopTimes: 80_000_000 });

/** The counts of a read. They have no id and no position. */
export interface StaticCounts {
  /** The stops of `stops.txt` with a position. */
  readonly stops: number;
  /** The routes with one or more stops. */
  readonly routes: number;
  /** The stops that meet a place. */
  readonly nearStops: number;
  /** The routes that meet a place. */
  readonly nearRoutes: number;
  /** The rows of `stop_times.txt` whose trip or stop is not known. */
  readonly unknownRows: number;
}

/** The result of a read. */
export type StaticResult = { readonly ok: true; readonly places: FeedPlaces; readonly counts: StaticCounts } | { readonly ok: false; readonly problem: string };

/** The lines of each file of a static feed. A line has no line end. */
export type StaticLines = (file: StaticFile) => AsyncIterable<string>;

/** This function gives the fields of one CSV line. A line with no quote is split at each comma. */
function fieldsOf(line: string): readonly string[] {
  if (!line.includes('"')) return line.split(",");
  return parseCsv(line)[0] ?? [];
}

/** One file as rows: the column of each name in its header, and the rows after the header. */
async function* rowsOf(lines: AsyncIterable<string>, file: StaticFile, columns: readonly string[], limit: number, header: (index: Map<string, number>) => void): AsyncGenerator<readonly string[]> {
  let first = true;
  let count = 0;
  for await (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (first) {
      first = false;
      const names = fieldsOf(line.startsWith("﻿") ? line.slice(1) : line).map((name) => name.trim());
      const index = new Map(names.map((name, at) => [name, at]));
      const missing = columns.filter((column) => !index.has(column));
      if (missing.length > 0) throw new StaticProblem(`the file ${file} has no column ${missing.map((column) => JSON.stringify(column)).join(", ")}`);
      header(index);
      continue;
    }
    if (line === "") continue;
    count += 1;
    if (count > limit) throw new StaticProblem(`the file ${file} has more than ${String(limit)} rows`);
    yield fieldsOf(line);
  }
  if (first) throw new StaticProblem(`the file ${file} has no header`);
}

/** A problem of the feed. The reader gives it as a result, not as a throw. */
class StaticProblem extends Error {}

/** This function gives the box that holds the box and the position. */
function grow(box: Box | undefined, [lon, lat]: Position): Box {
  if (box === undefined) return { west: lon, south: lat, east: lon, north: lat };
  return { west: Math.min(box.west, lon), south: Math.min(box.south, lat), east: Math.max(box.east, lon), north: Math.max(box.north, lat) };
}

/**
 * This function reads the places of a static feed. `near` tells if areas meet a watched place. The function keeps the
 * position of each stop whose circle (`STOP_RADIUS_KM`) meets a place, and the box of each route whose box meets a place.
 *
 * - A stop with no position or a position out of range is not a stop of the result.
 * - A row of `stop_times.txt` with a trip or a stop that is not known adds nothing. The counts give these rows.
 * - A missing column, a file with no header or a file past its limit gives a problem. The function does not throw for these.
 * - An error of `lines`, for example a bad archive, gives a problem with the text of the error.
 */
export async function staticPlaces(lines: StaticLines, near: Near, limits: StaticLimits = {}): Promise<StaticResult> {
  const limit = { ...DEFAULT_STATIC_LIMITS, ...limits };
  const positions = new Map<string, Position>();
  const routeOf = new Map<string, string>();
  const boxes = new Map<string, Box>();
  let unknownRows = 0;
  try {
    let stopId = 0;
    let lat = 0;
    let lon = 0;
    for await (const row of rowsOf(lines("stops.txt"), "stops.txt", ["stop_id", "stop_lat", "stop_lon"], limit.stops, (index) => {
      [stopId, lat, lon] = [index.get("stop_id")!, index.get("stop_lat")!, index.get("stop_lon")!];
    })) {
      const id = (row[stopId] ?? "").trim();
      const y = Number((row[lat] ?? "").trim());
      const x = Number((row[lon] ?? "").trim());
      if (id === "" || (row[lat] ?? "").trim() === "" || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(y) > 90 || Math.abs(x) > 180) continue;
      positions.set(id, [x, y]);
    }
    let tripId = 0;
    let routeId = 0;
    for await (const row of rowsOf(lines("trips.txt"), "trips.txt", ["trip_id", "route_id"], limit.trips, (index) => {
      [tripId, routeId] = [index.get("trip_id")!, index.get("route_id")!];
    })) {
      const trip = (row[tripId] ?? "").trim();
      const route = (row[routeId] ?? "").trim();
      if (trip !== "" && route !== "") routeOf.set(trip, route);
    }
    let timeTrip = 0;
    let timeStop = 0;
    for await (const row of rowsOf(lines("stop_times.txt"), "stop_times.txt", ["trip_id", "stop_id"], limit.stopTimes, (index) => {
      [timeTrip, timeStop] = [index.get("trip_id")!, index.get("stop_id")!];
    })) {
      const route = routeOf.get((row[timeTrip] ?? "").trim());
      const position = positions.get((row[timeStop] ?? "").trim());
      if (route === undefined || position === undefined) {
        unknownRows += 1;
        continue;
      }
      boxes.set(route, grow(boxes.get(route), position));
    }
  } catch (error) {
    return { ok: false, problem: error instanceof StaticProblem ? error.message : `the static feed cannot be read: ${errorMessage(error)}` };
  }
  routeOf.clear();
  const stops: Record<string, Position> = {};
  for (const [id, center] of [...positions].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (near([{ type: "circle", center, radiusKm: STOP_RADIUS_KM }])) stops[id] = center;
  }
  const routes: Record<string, Box> = {};
  for (const [id, box] of [...boxes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (near([boxArea(box)])) routes[id] = box;
  }
  const counts: StaticCounts = { stops: positions.size, routes: boxes.size, nearStops: Object.keys(stops).length, nearRoutes: Object.keys(routes).length, unknownRows };
  return { ok: true, places: { stops, routes, near: true }, counts };
}
