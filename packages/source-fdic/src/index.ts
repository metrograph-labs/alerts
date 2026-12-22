/**
 * The source adapter of the alert system for the failed banks of the FDIC. Each bank that a regulator closed gives one report,
 * with the certificate number of the bank as its subject. The data of BankFind is the public data of the FDIC.
 */

import type { SourceProcedures } from "@mark1russell7/alerts";

import { FDIC_DESCRIPTOR } from "./descriptor.ts";
import { createFdicFetch, type FdicFetchOptions } from "./fetch.ts";
import { mapObservation } from "./map.ts";

export { FDIC_DESCRIPTOR, FDIC_INTERVAL, FDIC_SLOW_AFTER } from "./descriptor.ts";
export { closedDay, FAILURE_FIELDS, FAILURE_TYPE, readFailure, readFailureList, type BankFailure, type FailureList, type FailureRecord } from "./failure.ts";
export { createFdicFetch, FAILURE_CONTENT_TYPE, FAILURES_PATH, FAILURES_PER_FETCH, FDIC_BASE_URL, isRecent, readAnswer, type FdicFetchOptions } from "./fetch.ts";
export { CERT_SYSTEM, FAILURE_KIND, FAILURE_LIFE_MS, FAILURES_PAGE, FDIC_ORIGIN, headlineOf, mapObservation, SOURCE_ID } from "./map.ts";

/** This function makes the procedures of the source: `describe`, `fetch` and `map`. The fetch does not use the watch. */
export function createFdicSource(options: FdicFetchOptions): SourceProcedures {
  const fetch = createFdicFetch(options);
  return {
    describe: () => FDIC_DESCRIPTOR,
    fetch: (_input, signal) => fetch(signal),
    map: ({ observation }) => mapObservation(observation),
  };
}
