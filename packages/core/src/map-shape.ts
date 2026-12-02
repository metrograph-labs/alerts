/**
 * The shapes of the map and the regions of the basemap, with no function.
 *
 * This module is a leaf: it imports only types of the contracts. `map.ts` re-exports these types.
 * Thus the assessment and the shapes name a shape of the map with no import cycle (AL-265).
 */
import type { Area, RegionCode } from "./contracts.ts";

/** A shape of the map in WGS 84: a polygon or a circle. A region code gets its shapes from the store. */
export type MapShape = Extract<Area, { readonly type: "polygon" } | { readonly type: "circle" }>;

/**
 * This function gives the shapes of a region code, or `undefined` when the store has no shape for it.
 * A region with many parts, for example a county with islands, has many shapes.
 */
export type ShapeLookup = (code: RegionCode) => readonly MapShape[] | undefined;

/** One region of the basemap: its code, its name and its shapes, from the store of shapes. */
export interface MapRegion {
  readonly code: RegionCode;
  readonly name: string;
  readonly shapes: readonly MapShape[];
}
