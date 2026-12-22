/**
 * The source adapter of the alert system for the press releases of the Federal Reserve Board. The releases of the Federal Open Market
 * Committee and the enforcement actions give reports. The texts of the Board are public domain works of the United States.
 */

import type { SourceProcedures } from "@mark1russell7/alerts";

import { FED_DESCRIPTOR } from "./descriptor.ts";
import { createFedFetch, type FedFetchOptions } from "./fetch.ts";
import { mapObservation } from "./map.ts";

export { FED_DESCRIPTOR, FED_INTERVAL, FED_SLOW_AFTER } from "./descriptor.ts";
export { createFedFetch, FED_BASE_URL, feedPath, RELEASE_CONTENT_TYPE, releaseBody, type FedFetchOptions } from "./fetch.ts";
export { FED_ORIGIN, mapObservation, RELEASE_LIFE_MS, SOURCE_ID, type ReleaseBody } from "./map.ts";
export { ENFORCEMENT_KIND, FEEDS, FOMC_KIND, kindOfRelease, releaseType, type FeedName, type ReleaseType } from "./release.ts";

/** This function makes the procedures of the source: `describe`, `fetch` and `map`. The fetch does not use the watch. */
export function createFedSource(options: FedFetchOptions): SourceProcedures {
  const fetch = createFedFetch(options);
  return {
    describe: () => FED_DESCRIPTOR,
    fetch: (_input, signal) => fetch(signal),
    map: ({ observation }) => mapObservation(observation),
  };
}
