/**
 * The source adapter of the alert system for the trade halts of Nasdaq Trader. The RSS feed lists the trading halts of
 * the US equity markets. Each halt of one security gives one report, and each market-wide circuit breaker gives one
 * report. The subject of a security halt is its symbol. The map knows no holdings: a user names the symbols to watch.
 *
 * The texts of the feed are the data of Nasdaq. The terms of the feed permit at most one query each minute.
 */

import type { SourceProcedures } from "@mark1russell7/alerts";

import { HALTS_DESCRIPTOR } from "./descriptor.ts";
import { createHaltsFetch, type HaltsFetchOptions } from "./fetch.ts";
import { mapObservation } from "./map.ts";

export { breakerGroup, breakerItem, bodiesOf, isMarketWide, type HaltBody } from "./bodies.ts";
export { classOf, codeText, CODES_PAGE, isKnownCode, KNOWN_CODES, readReasonCode, type CodeClass, type CodeFacts, type KnownCode, type ReasonCode } from "./codes.ts";
export { HALTS_CDN, HALTS_DESCRIPTOR, HALTS_INTERVAL, HALTS_PROVIDER, HALTS_SLOW_AFTER } from "./descriptor.ts";
export { ITEM_FIELDS, NDAQ_NAMESPACE, rawItemOf, readHaltsFeed, type HaltsFeed, type ItemField, type RawItem } from "./feed.ts";
export { createHaltsFetch, HALT_CONTENT_TYPE, HALTS_PATH, MIN_INTERVAL_MS, NASDAQ_TRADER_BASE_URL, readAnswer, type HaltsFetchOptions, type HaltsRead } from "./fetch.ts";
export { MARKET_ZONE, readHalt, type Halt, type HaltRead } from "./halt.ts";
export { haltKey, HALTS_ORIGIN, HALTS_PAGE, KIND_OF_CLASS, mapObservation, severityOf, SOURCE_ID, TICKER_SYSTEM } from "./map.ts";

/**
 * This function makes the procedures of the source: `describe`, `fetch` and `map`. The source has no `check`: a day
 * with no halt is normal. It has no `locate`: the source asks for no point. The fetch does not use the watch.
 */
export function createNasdaqHaltsSource(options: HaltsFetchOptions): SourceProcedures {
  const fetch = createHaltsFetch(options);
  return {
    describe: () => HALTS_DESCRIPTOR,
    // The signal of the caller stops the fetch at its limit, also in the wait of the pace.
    fetch: (_input, signal) => fetch(signal),
    map: ({ observation }) => mapObservation(observation),
  };
}
