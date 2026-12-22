/**
 * The source adapter of the alert system for the edits of Wikipedia. Many people edit the articles of one subject in many languages after an
 * event. The source measures these bursts as online attention. Its data is public, and it needs no key.
 */

import type { SourceProcedures } from "@mark1russell7/alerts";

import { WIKIMEDIA_DESCRIPTOR } from "./descriptor.ts";
import { createWikimediaFetch, type WikimediaFetchOptions } from "./fetch.ts";
import { mapObservation } from "./map.ts";

export { activityOf, isBurst, isWide, LOOKUP, MIN_BASE_PER_HOUR, MIN_EDITORS, MIN_LANGUAGES, MIN_RATIO, rateOf, type Activity, type Item, type Rate } from "./burst.ts";
export { WIKIMEDIA_DESCRIPTOR, WIKIMEDIA_INTERVAL, WIKIMEDIA_MEASURES } from "./descriptor.ts";
export { createEditWindow, eventTime, MAX_ARTICLES, readEdit, WINDOW_MS, type Article, type ArticleCount, type Edit, type EditWindow } from "./edits.ts";
export { createWikimediaFetch, MAX_HISTORY_REQUESTS, MAX_ITEM_REQUESTS, MAX_READ_MS, READ_CONTENT_TYPE, STREAM_BASE_URL, STREAM_PATH, type WikimediaFetchOptions } from "./fetch.ts";
export { historyPath, itemsPath, MAX_TITLES, METRICS_BASE_URL, normalMonths, readItems, WIKIDATA_BASE_URL } from "./lookup.ts";
export { BURST_MEASURE, EDITS_MEASURE, EDITS_SERIES, mapObservation, SOURCE_ID, type Burst, type ReadBody } from "./map.ts";

/** This function makes the procedures of the source: `describe`, `fetch` and `map`. The fetch does not use the watch. */
export function createWikimediaSource(options: WikimediaFetchOptions): SourceProcedures {
  const fetch = createWikimediaFetch(options);
  return {
    describe: () => WIKIMEDIA_DESCRIPTOR,
    fetch: ({ cursor }, signal) => fetch(cursor, signal),
    map: ({ observation }) => mapObservation(observation),
  };
}
