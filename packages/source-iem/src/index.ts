/**
 * The source adapter of the alert system for the Iowa Environmental Mesonet (IEM). IEM gives the VTEC
 * events of the NWS that are in effect, by county and zone. The package gives the procedures of the
 * source contract of `@mark1russell7/alerts`.
 */

import { createSource, type SourceProcedures } from "@mark1russell7/alerts";
import { IEM_DESCRIPTOR } from "./descriptor.ts";
import { createIemFetch, type IemFetchOptions } from "./fetch.ts";
import { mapObservation } from "./map.ts";

export { IEM_DESCRIPTOR, IEM_NOT_SENT } from "./descriptor.ts";
export { createIemFetch, eventYears, IEM_BASE_URL, isListRow, keepsRow, LIST_PATH, listTime, readAnswer, rowBody } from "./fetch.ts";
export type { EventYears, IemFetchInput, IemFetchOptions } from "./fetch.ts";
export { EVENT_PAGE, mapObservation, ROW_FIELDS, SOURCE_ID, YEAR_FIELD } from "./map.ts";

/**
 * This function makes the procedures of the IEM source: `describe`, `fetch` and `map`. The source has
 * no `check`, because the list has no canary. It has no `locate`: the list has no lookup.
 */
export function createIemSource(options: IemFetchOptions): SourceProcedures {
  return createSource({ descriptor: IEM_DESCRIPTOR, fetch: createIemFetch(options), map: mapObservation });
}
