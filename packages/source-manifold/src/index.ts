/**
 * The source adapter of the alert system for the forecast markets of Manifold. New markets with many traders, large moves of a probability and
 * results of markets give reports. The terms of Manifold permit bots, and they limit the use of the data to the own use of a person.
 */

import type { SourceProcedures } from "@mark1russell7/alerts";

import { MANIFOLD_DESCRIPTOR } from "./descriptor.ts";
import { createManifoldFetch, type ManifoldFetchOptions } from "./fetch.ts";
import { mapObservation } from "./map.ts";

export { MANIFOLD_DESCRIPTOR, MANIFOLD_INTERVAL } from "./descriptor.ts";
export { createManifoldFetch, MANIFOLD_BASE_URL, OPEN_PATH, RESOLVED_PATH, SIGNAL_CONTENT_TYPE, signalsOf, type ManifoldFetchOptions } from "./fetch.ts";
export { MANIFOLD_ORIGIN, mapObservation, MOVE_LIFE_MS, partsOf, readSignal, SIGNAL_KINDS, SOURCE_ID, type SignalBody } from "./map.ts";
export { compare, compareAll, MAX_REFERENCES, MIN_TRADERS, MOVE_CHANGE, MOVE_WINDOW_MS, NEW_MS, NEW_TRADERS, readMarket, referencesOf, RESOLUTION_MS, type Compared, type Market, type Move, type Reference } from "./market.ts";

/** This function makes the procedures of the source: `describe`, `fetch` and `map`. The fetch does not use the watch. */
export function createManifoldSource(options: ManifoldFetchOptions): SourceProcedures {
  const fetch = createManifoldFetch(options);
  return {
    describe: () => MANIFOLD_DESCRIPTOR,
    fetch: ({ cursor }, signal) => fetch(cursor, signal),
    map: ({ observation }) => mapObservation(observation),
  };
}
