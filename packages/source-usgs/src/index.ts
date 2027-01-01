/**
 * The source adapter of the alert system for the earthquake feed of the US Geological Survey (USGS).
 * The feed gives the earthquakes of magnitude 2.5 or more of the past day. The package gives the
 * procedures of the source contract of `@mark1russell7/alerts`.
 */

import { createSource, type SourceProcedures } from "@mark1russell7/alerts";
import { USGS_DESCRIPTOR } from "./descriptor.ts";
import { createUsgsFetch, type UsgsFetchOptions } from "./fetch.ts";
import { mapObservation } from "./map.ts";

export { USGS_DESCRIPTOR } from "./descriptor.ts";
export { createUsgsFetch, detailPath, eventBody, eventFields, FEED_PATH, isFeedEvent, readAnswer, SHAKEMAP_READS, SHAKEMAP_RETRY_MS, shakeEvents, USGS_BASE_URL } from "./fetch.ts";
export type { ShakeEvent, UsgsFetchInput, UsgsFetchOptions } from "./fetch.ts";
export { intensityGridOf, readShakeContours, SHAKEMAP_GRID, SHAKEMAP_TOLERANCE_KM, shakeContours, shakeProductOf } from "./shakemap.ts";
export type { ShakeBand, ShakeContours, ShakeProduct, ShakeRings } from "./shakemap.ts";
export { EARTHQUAKE_KIND, EVENT_FIELDS, EVENT_SYSTEM, eventIds, mapObservation, NUCLEAR_KIND, NUCLEAR_TYPE, REPORT_LIFE_MS, SOURCE_ID, USGS_ORIGIN } from "./map.ts";

/**
 * This function makes the procedures of the USGS source: `describe`, `fetch` and `map`. The source has
 * no `check`, because the feed has no canary. It has no `locate`: the feed has no lookup.
 */
export function createUsgsSource(options: UsgsFetchOptions): SourceProcedures {
  return createSource({ descriptor: USGS_DESCRIPTOR, fetch: createUsgsFetch(options), map: mapObservation });
}
