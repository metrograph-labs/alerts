/**
 * The source adapters of the alert system for daily and weekly prices. They read the exchange rates of the European Central Bank,
 * the volatility index of Cboe, and the fuel prices of EIA. Each price gives an indicator reading, and a sharp move gives a report.
 */

import type { SourceProcedures } from "@mark1russell7/alerts";

import { createPriceFetch, type PriceFetchOptions } from "./fetch.ts";
import { checkPrices, mapPrices } from "./map.ts";
import { FUEL_PROVIDER, FX_PROVIDER, VIX_PROVIDER, type PriceProvider } from "./provider.ts";

export { createPriceFetch, MIN_INTERVAL_MS, PRICE_CONTENT_TYPE, type PriceFetchOptions, type SeriesBody } from "./fetch.ts";
export { checkPrices, headlineOf, mapPrices, readSeries } from "./map.ts";
export { readEia, readRates, readVix, VIX_DAYS, VIX_HEADER, type AnswerRead, type SeriesPoints } from "./parse.ts";
export { FUEL_PROVIDER, FX_PROVIDER, HISTORY_MS, VIX_PROVIDER, type PriceProvider, type PriceRequest } from "./provider.ts";
export { changeAt, episodeOf, type Episode, type EpisodeRead, type MoveRule, type Point } from "./rule.ts";
export { CRUDE_RULE, CRUDE_SERIES, CURRENCIES, DAY_MS, FX_RULE, FX_SERIES, RETAIL_RULE, RETAIL_SERIES, VIX_RULE, VIX_SERIES, type PriceSeries } from "./series.ts";

/** This function makes the procedures of a price source: `describe`, `fetch`, `map` and `check`. The fetch does not use the watch. */
export function createPriceSource(provider: PriceProvider, options: PriceFetchOptions): SourceProcedures {
  const fetch = createPriceFetch(provider, options);
  return {
    describe: () => provider.descriptor,
    fetch: (_input, signal) => fetch(signal),
    map: ({ observation }) => mapPrices(provider, observation),
    check: ({ observations }) => checkPrices(provider, observations),
  };
}

/** The options of a price source with no key. */
export type OpenPriceOptions = Omit<PriceFetchOptions, "apiKey">;

/** This function makes the source of the exchange rates. */
export function createFxSource(options: OpenPriceOptions): SourceProcedures {
  return createPriceSource(FX_PROVIDER, options);
}

/** This function makes the source of the volatility index. */
export function createVixSource(options: OpenPriceOptions): SourceProcedures {
  return createPriceSource(VIX_PROVIDER, options);
}

/** This function makes the source of the fuel prices. It needs the API key of EIA. */
export function createFuelSource(options: PriceFetchOptions & { readonly apiKey: string }): SourceProcedures {
  return createPriceSource(FUEL_PROVIDER, options);
}
