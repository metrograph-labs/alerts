/** The three providers of prices: their requests, their readers, their series and their descriptors. */

import type { Instant, MeasureDeclaration, SourceDescriptor, SourceId } from "@mark1russell7/alerts";
import type { FailureCodes } from "@mark1russell7/alerts-fetch";
import { EIA_FAILURES } from "@mark1russell7/alerts-source-eia-930";

import { readEia, readRates, readVix, type AnswerRead } from "./parse.ts";
import { CRUDE_SERIES, DAY_MS, FX_SERIES, RETAIL_SERIES, VIX_SERIES, type PriceSeries } from "./series.ts";

/** The history of the readings that each observation gives again: 28 days, the window of the baseline of the core. */
export const HISTORY_MS: number = 28 * DAY_MS;

/** One request of a provider. */
export interface PriceRequest {
  /** The path of the request, with no key. */
  readonly path: string;
  /** The path with no part that changes from day to day. The ids of the observations use it. */
  readonly stable: string;
  /** The words of the request in a failure. */
  readonly what: string;
  readonly series: readonly PriceSeries[];
}

/** One provider of prices. */
export interface PriceProvider {
  readonly descriptor: SourceDescriptor;
  readonly baseUrl: string;
  /** The `Accept` header of each request. */
  readonly accept: string;
  /** The page of the prices for a person. The web link of each report goes to it. */
  readonly page: string;
  /** The name of the publisher in each report. */
  readonly sender: string;
  readonly read: (body: string) => AnswerRead;
  readonly requests: (now: Instant) => readonly PriceRequest[];
  /** The error codes of the API, for a provider with a key. */
  readonly failures?: FailureCodes;
  /** The longest normal age of the newest point, in milliseconds. The check of the source uses it. */
  readonly maxAge: number;
}

/** This function gives a measure of a price. A price has no expected value of its source. */
function measure(id: string, title: string, unit: string, area: MeasureDeclaration["area"], dimension: "financial-markets" | "fuel-prices", moves: MeasureDeclaration["moves"], cadence: number): MeasureDeclaration {
  return { id, dimension, title, unit, area, moves, baseline: "none", cadence, delay: DAY_MS, backfill: HISTORY_MS };
}

/** The parts that are the same in the three descriptors. */
const COMMON = { uses: ["internet", "dns", "power"], coverage: "global", transport: "poll", interval: 3_600_000, slowAfter: 20_000 } as const;

/** This function gives the text of the canary of a provider. */
function canaryOf(days: number): string {
  return `The provider gives a new price each working day or each week. The check passes when the newest price of each answer is at most ${String(days)} days old.`;
}

/** The first day of the exchange rates of one request: 90 days before the fetch. */
const FX_DAYS = 90;

/** The exchange rates of the European Central Bank, through the API of Frankfurter. */
export const FX_PROVIDER: PriceProvider = {
  descriptor: {
    ...COMMON,
    id: "ecb-exchange-rates" as SourceId,
    title: "European Central Bank: the exchange rates of the US dollar, through Frankfurter",
    origins: ["ecb"],
    dependsOn: ["provider:frankfurter", "provider:ecb"],
    kinds: ["market.price.fx"],
    auth: "none",
    canary: canaryOf(7),
    measures: [measure("exchange-rate", "The price of one US dollar in a different currency", "{currency}/USD", "world", "financial-markets", "both", DAY_MS)],
  },
  baseUrl: "https://api.frankfurter.dev",
  accept: "application/json",
  page: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
  sender: "European Central Bank",
  read: readRates,
  requests: (now) => {
    const stable = `/v2/rates?base=USD&quotes=${FX_SERIES.map(({ code }) => code).join(",")}&providers=ECB`;
    return [{ path: `${stable}&from=${new Date(now - FX_DAYS * DAY_MS).toISOString().slice(0, 10)}`, stable, what: "the exchange rates", series: FX_SERIES }];
  },
  maxAge: 7 * DAY_MS,
};

/** The volatility index of Cboe. */
export const VIX_PROVIDER: PriceProvider = {
  descriptor: {
    ...COMMON,
    id: "cboe-vix" as SourceId,
    title: "Cboe: the volatility index (VIX) of each trading day",
    origins: ["cboe"],
    dependsOn: ["provider:cboe"],
    kinds: ["market.price.volatility"],
    auth: "none",
    canary: canaryOf(7),
    measures: [measure("volatility-index", "The close of the Cboe volatility index", "{point}", "world", "financial-markets", "rise", DAY_MS)],
  },
  baseUrl: "https://cdn-api.cboe.com",
  accept: "text/csv, text/plain;q=0.9",
  page: "https://www.cboe.com/tradable_products/vix/vix_historical_data/",
  sender: "Cboe",
  read: readVix,
  requests: () => {
    const path = "/api/global/us_indices/daily_prices/VIX_History.csv";
    return [{ path, stable: path, what: "the history of the volatility index", series: VIX_SERIES }];
  },
  maxAge: 7 * DAY_MS,
};

/** This function gives one request to the API of EIA for the newest points of some series. */
function eiaRequest(route: string, frequency: string, points: number, what: string, series: readonly PriceSeries[]): PriceRequest {
  const facets = series.map(({ code }) => `&facets[series][]=${code}`).join("");
  const path = `/v2/petroleum/pri/${route}/data/?frequency=${frequency}&data[0]=value${facets}&sort[0][column]=period&sort[0][direction]=desc&length=${String(points * series.length)}`;
  return { path, stable: path, what, series };
}

/** The fuel prices of the Energy Information Administration. The requests need a key. */
export const FUEL_PROVIDER: PriceProvider = {
  descriptor: {
    ...COMMON,
    id: "eia-fuel-prices" as SourceId,
    title: "EIA: the retail prices of gasoline and diesel in the United States, and the spot prices of crude oil",
    origins: ["eia"],
    dependsOn: ["provider:eia", "provider:api-data-gov"],
    kinds: ["market.price.fuel", "market.price.commodity"],
    auth: "key",
    canary: canaryOf(14),
    measures: [
      measure("retail-fuel-price", "The weekly retail price of a fuel in the United States", "USD/gal", "code", "fuel-prices", "rise", 7 * DAY_MS),
      measure("retail-fuel-price-of-district", "The weekly retail price of regular gasoline in a petroleum district of the United States", "USD/gal", "zone", "fuel-prices", "rise", 7 * DAY_MS),
      measure("crude-oil-price", "The daily spot price of a crude oil", "USD/{barrel}", "world", "fuel-prices", "both", DAY_MS),
    ],
  },
  baseUrl: "https://api.eia.gov",
  accept: "application/json",
  page: "https://www.eia.gov/petroleum/gasdiesel/",
  sender: "U.S. Energy Information Administration",
  read: readEia,
  failures: EIA_FAILURES,
  requests: () => [
    eiaRequest("gnd", "weekly", 30, "the retail prices of fuel", RETAIL_SERIES),
    eiaRequest("spt", "daily", 60, "the spot prices of crude oil", CRUDE_SERIES),
  ],
  maxAge: 14 * DAY_MS,
};
