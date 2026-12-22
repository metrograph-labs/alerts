/**
 * The news source of the alert system. It asks the GDELT DOC 2.0 API for news articles about hazards. The ladder of the
 * news reader reads each new article in the fetch. Each kept article with a point gives one report with the kind of
 * its reading. Its certainty is `possible` or `likely`, and its urgency is `past`. Thus news goes into the same merge as
 * the official warnings.
 *
 * The list of GDELT is free to use with a citation of the GDELT Project and a link to its site. A point from the
 * geocoder is data of OpenStreetMap under the ODbL, with its credit in the report.
 */

import type { SourceProcedures } from "@mark1russell7/alerts";

import { checkCanary } from "./check.ts";
import { NEWS_DESCRIPTOR } from "./descriptor.ts";
import { createNewsFetch, type NewsFetchOptions } from "./fetch.ts";
import { mapObservation } from "./map.ts";

export { itemIdOf, itemOf, ITEM_ID_HEX, LANGUAGE_TAGS, NEWS_FEED, readArticles, seenTime } from "./article.ts";
export type { ArticleList, DocArticle } from "./article.ts";
export { headBody, newsBody, traceOf, traceStep } from "./body.ts";
export type { HeadFields, Located, NewsBody, ReadMode, Trace, TraceStep } from "./body.ts";
export { ARTICLE_MAX_AGE_MS, checkCanary, headNewest } from "./check.ts";
export { NEWS_DESCRIPTOR } from "./descriptor.ts";
export {
  BODY_TYPE,
  createNewsFetch,
  cursorOf,
  DOC_BASE_URL,
  DOC_MIN_INTERVAL_MS,
  DOC_PATH,
  DOC_TIMEOUT_MS,
  docPath,
  LADDER_READ_BUDGET_MS,
  MAX_LADDER_READS,
  MAX_SEEN,
  NEWS_LANGUAGE,
  NEWS_MAX_RECORDS,
  NEWS_QUERY,
  NEWS_THEMES,
  NEWS_TIMESPAN,
  readCursor,
  RULES_ONLY_LIMIT,
  rulesOnlyLadder,
} from "./fetch.ts";
export type { NewsFetchInput, NewsFetchOptions, NewsState } from "./fetch.ts";
export {
  createNominatimGeocoder,
  createPlaceFinder,
  dayOf,
  GEOCODE_MIN_INTERVAL_MS,
  GEOCODE_TIMEOUT_MS,
  geocodeCursor,
  MAX_GEOCODES_PER_DAY,
  MAX_GEOCODES_PER_FETCH,
  MAX_PLACE_NAME,
  MAX_PLACES,
  MAX_QUERY_LENGTH,
  NOT_FOUND_RETRY_MS,
  placeKey,
  queryOf,
  readGeocodeState,
} from "./geocode.ts";
export { NEWS_SPEND_KEY, NEWS_SPEND_QUOTA, newsSpendQuota, newsSpendUnits, quotaSpendStore, SPEND_UNITS } from "./spend.ts";
export type { GeocodeState, Geocoded, NominatimOptions, PlaceEntry, PlaceFinder, PlaceGeocoder } from "./geocode.ts";
export {
  certaintyOf,
  LIKELY_FROM,
  mapObservation,
  NEWS_CREDIT,
  NEWS_KINDS,
  NEWS_ORIGIN,
  NEWS_RADIUS_KM,
  NEWS_SENDER,
  NEWS_TERMS_URL,
  newsAreas,
  OSM_CREDIT,
  OSM_LICENSE_URL,
  REPORT_LIFE_MS,
  SOURCE_ID,
} from "./map.ts";

/** This function makes the procedures of the news source: describe, fetch, map and check. */
export function createNewsSource(options: NewsFetchOptions): SourceProcedures {
  const fetch = createNewsFetch(options);
  return {
    describe: () => NEWS_DESCRIPTOR,
    // The signal of the caller stops the fetch at its limit, also in the wait of the pace and in a model call.
    fetch: (input, signal) => fetch(input, signal),
    map: ({ observation }) => mapObservation(observation),
    check: ({ observations }) => checkCanary(observations),
  };
}
