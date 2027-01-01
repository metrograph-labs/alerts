/**
 * The areas of a CAP message as areas of the core. CAP gives each point as `lat,lon` (WGS 84). The
 * core uses GeoJSON positions: `[lon, lat]`. This module is the one place that changes the order.
 */

import type { Area, Position, ProblemSink } from "@mark1russell7/alerts";
import { quoted } from "./quote.ts";

/** A decimal number with an optional sign. CAP uses decimal degrees, with no exponent. */
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** This function reads a decimal number. A text that is not a plain decimal number gives `undefined`. */
function decimalOf(text: string): number | undefined {
  return DECIMAL.test(text) ? Number(text) : undefined;
}

/** This function gives a longitude from -180 to 180. It changes only a longitude that is out of this range. */
const inRange = (lon: number): number => (Math.abs(lon) <= 180 ? lon : lon - Math.sign(lon) * 360);

/**
 * This function reads one CAP point, `lat,lon`, as a position, `[lon, lat]`. Some senders count the longitude from 0 to 360, so the
 * function accepts a longitude to 360 and does not change it. A bad point, or a point out of range, gives `undefined`.
 */
function pointOf(text: string): Position | undefined {
  const parts = text.split(",");
  if (parts.length !== 2) return undefined;
  const lat = decimalOf((parts[0] as string).trim());
  const lon = decimalOf((parts[1] as string).trim());
  if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 360) return undefined;
  return [lon, lat];
}

/** This function reads one CAP point as a core position. The longitude of the result is from -180 to 180. */
export function capPosition(text: string): Position | undefined {
  const point = pointOf(text);
  return point === undefined ? undefined : [inRange(point[0]), point[1]];
}

const samePosition = (a: Position, b: Position): boolean => inRange(a[0]) === inRange(b[0]) && a[1] === b[1];

/** The limits, in degrees, of a ring of the whole Earth. From `lon`, a point is at the date line. From `lat`, it is at a pole. */
const WHOLE_EARTH = { lon: 179.9, lat: 89.9 };

/** This function tells if a ring has the whole Earth: each point is at the date line, and the ring goes from pole to pole. */
function isWholeEarth(ring: readonly Position[]): boolean {
  const atTheLine = ring.every(([lon]) => Math.abs(lon) <= 180 && Math.abs(lon) >= WHOLE_EARTH.lon);
  return atTheLine && ring.some(([, lat]) => lat >= WHOLE_EARTH.lat) && ring.some(([, lat]) => lat <= -WHOLE_EARTH.lat);
}

/**
 * This function gives the points of a ring with each longitude from -180 to 180, or `undefined` for a ring over the date line.
 *
 * A step of more than 180 degrees between two points goes over the date line, because CAP gives the short way. The function follows the
 * ring, and then moves it by one turn when it needs that. A ring of the whole Earth has steps of 360 degrees at the
 * date line, for example from -179.99 to 179.99. It stays as it is. A small ring at the date line has the same
 * longitudes, and only the poles tell the two apart.
 */
function placedRing(ring: readonly Position[]): Position[] | undefined {
  if (isWholeEarth(ring)) return [...ring];
  let previous = ring[0]?.[0] ?? 0;
  // The turns are whole numbers, so a point with no turn keeps its longitude exactly.
  const turns = ring.map(([lon]) => {
    const step = lon - previous;
    const turn = Math.abs(step) > 180 ? -Math.sign(step) * Math.round(Math.abs(step) / 360) : 0;
    previous = lon + turn * 360;
    return turn;
  });
  const at = (move: number): Position[] => ring.map(([lon, lat], index) => [lon + ((turns[index] as number) + move) * 360, lat]);
  const followed = at(0);
  const closed = followed[0]?.[0] === followed.at(-1)?.[0];
  return closed ? [0, -1, 1].map(at).find((moved) => moved.every(([lon]) => Math.abs(lon) <= 180)) : undefined;
}

/**
 * This function reads a CAP polygon: points with spaces between them. CAP 1.2 asks for 4 points or more, and the last point is the
 * first point.
 *
 * - A ring that does not close is a note, and the function adds the first point at its end. Thus 3 different open points give a ring.
 * - A bad point and fewer than 4 points after the close are lossy problems, and the function gives no area.
 * - Fewer than 3 different points are a lossy problem too: such a ring has no area.
 * - A ring over the date line is a lossy problem too, and the function gives no area. The core does not have such a ring, and the same
 *   points without the date line have the other side of the Earth. The codes of the element, or the region of the source, then decide.
 */
export function capPolygon(text: string, path: string, problems: ProblemSink): Extract<Area, { readonly type: "polygon" }> | undefined {
  const ring: Position[] = [];
  for (const point of text.trim().split(/\s+/)) {
    if (point === "") continue;
    const position = pointOf(point);
    if (position === undefined) {
      problems.add(path, `the point ${quoted(point)} is not a point "lat,lon" in range`);
      return undefined;
    }
    ring.push(position);
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first !== undefined && last !== undefined && !samePosition(first, last)) {
    problems.add(path, "the polygon does not close: the map adds its first point at the end", "note");
    ring.push(first);
  }
  if (ring.length < 4) {
    problems.add(path, `the polygon has ${String(ring.length)} points: CAP asks for 4 or more`);
    return undefined;
  }
  if (new Set(ring.map(([lon, lat]) => JSON.stringify([inRange(lon), lat]))).size < 3) {
    problems.add(path, "the polygon has fewer than 3 different points, so it has no area");
    return undefined;
  }
  const placed = placedRing(ring);
  if (placed === undefined) {
    problems.add(path, "the polygon goes over the date line: the map does not read such a polygon");
    return undefined;
  }
  return { type: "polygon", rings: [placed] };
}

/** The half of the circumference of the Earth in kilometers, from the equatorial radius of WGS 84. A circle with this radius is the whole Earth. */
const HALF_EARTH_KM = Math.PI * 6378.137;

/**
 * This function reads a CAP circle: a point, a space and a radius in kilometers. A bad circle is a
 * problem, and the function gives no area. A radius of more than the half of the circumference of the Earth is bad too.
 */
export function capCircle(text: string, path: string, problems: ProblemSink): Extract<Area, { readonly type: "circle" }> | undefined {
  const parts = text.trim().split(/\s+/);
  const center = parts.length === 2 ? capPosition(parts[0] as string) : undefined;
  const radiusKm = parts.length === 2 ? decimalOf(parts[1] as string) : undefined;
  if (center === undefined || radiusKm === undefined || radiusKm < 0 || radiusKm > HALF_EARTH_KM) {
    problems.add(path, `the circle ${quoted(text)} is not "lat,lon radius" with a radius in kilometers, or its radius is larger than the Earth`);
    return undefined;
  }
  return { type: "circle", center, radiusKm };
}
