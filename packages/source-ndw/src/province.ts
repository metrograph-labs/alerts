/**
 * The province of a point in the Netherlands. The shapes of `province-shapes.ts` are the simplified boundaries of the 12
 * provinces. The function `pointLocator` of `@mark1russell7/geo` tests a point against each province.
 *
 * The simplification moves a boundary by at most `PROVINCE_TOLERANCE_KM`. Thus a point nearer to a boundary than this
 * distance can go to the province on the other side. A point in no province, for example at sea, in Belgium or in
 * Germany, has no province.
 */

import type { Position } from "@mark1russell7/alerts";
import { GeoError, pointLocator, type PointLocator } from "@mark1russell7/geo";

import { PROVINCE_SHAPES, type RingText } from "./province-shapes.ts";

export { PROVINCE_READ, PROVINCE_SHAPES, PROVINCE_TOLERANCE_KM } from "./province-shapes.ts";
export type { ProvinceShape, RingText } from "./province-shapes.ts";

/** The ISO 3166-2 codes of the provinces, in the order of `PROVINCE_SHAPES`. */
export const PROVINCE_CODES: readonly string[] = PROVINCE_SHAPES.map((shape) => shape.code);

/** This function gives the positions of the text of one ring. */
function ringOf(text: RingText): Position[] {
  return text
    .join(" ")
    .split(" ")
    .map((pair): Position => {
      const [lon = "", lat = ""] = pair.split(",");
      return [Number(lon), Number(lat)];
    });
}

/** The locator of each province. The first use of `provinceOf` makes them. */
let locators: readonly (readonly [code: string, locate: PointLocator])[] | undefined;

/**
 * This function gives the ISO 3166-2 code of the province that holds a point, or `undefined` for a point in no province.
 * A point on the boundary of a province is in it. A point on a shared boundary goes to the first of the two provinces in
 * the order of `PROVINCE_SHAPES`. A point that geo refuses, for example with a latitude of more than 90, has no province.
 * The function is pure.
 */
export function provinceOf(point: Position): string | undefined {
  locators ??= PROVINCE_SHAPES.map((shape) => [shape.code, pointLocator({ type: "MultiPolygon", coordinates: shape.polygons.map((rings) => rings.map(ringOf)) })] as const);
  const at = { lat: point[1], lon: point[0] };
  try {
    return locators.find(([, locate]) => locate(at) !== "outside")?.[0];
  } catch (error) {
    if (error instanceof GeoError) return undefined;
    throw error;
  }
}
