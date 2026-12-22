/**
 * The price series of the sources: for each series its measure, its area, its subjects and the rule of a sharp move. The limits are a first
 * choice for the observe mode. They are data, so a replay of the past prices can change them.
 */

import { HOLDING_SYSTEMS, type Area, type IndicatorArea, type Subject } from "@mark1russell7/alerts";

import type { MoveRule } from "./rule.ts";

/** One day, in milliseconds. */
export const DAY_MS: number = 24 * 3_600_000;

/** One price series. */
export interface PriceSeries {
  /** The id of the series. A person can name it as a price in the holdings. */
  readonly id: string;
  /** The id of the series in the answer of the provider. */
  readonly code: string;
  /** The name of the price in a headline. */
  readonly title: string;
  /** The text after the value in a headline, for example ` EUR`. */
  readonly suffix: string;
  readonly digits: number;
  readonly measure: string;
  /** The area of each reading. */
  readonly area: IndicatorArea;
  /** The areas of a report. A price of the world has none. */
  readonly areas: readonly Area[];
  readonly about: readonly Subject[];
  readonly kind: string;
  readonly rule: MoveRule;
  /** The words for the time of `rule.back` points. */
  readonly span: string;
  /** The time from the newest point to the end of the report, in milliseconds. A new point makes the report longer. */
  readonly life: number;
}

/** This function gives the subject of a series: a person who names the series as a price gets its reports. */
function subjectOf(id: string, label: string): Subject {
  return { system: HOLDING_SYSTEMS.prices, id, label };
}

/** The currencies of the exchange rates, with their names. The base is the US dollar. */
export const CURRENCIES: Readonly<Record<string, string>> = {
  EUR: "euros",
  GBP: "British pounds",
  JPY: "Japanese yen",
  CNY: "Chinese yuan",
  CAD: "Canadian dollars",
  MXN: "Mexican pesos",
  CHF: "Swiss francs",
  AUD: "Australian dollars",
  INR: "Indian rupees",
  KRW: "South Korean won",
};

/** The rule of an exchange rate: 3% in 5 working days, in one direction or the other. */
export const FX_RULE: MoveRule = { back: 5, change: 0.03, moves: "both" };

/** The series of the exchange rates. */
export const FX_SERIES: readonly PriceSeries[] = Object.entries(CURRENCIES).map(([code, name]) => {
  const id = `fx-${code.toLowerCase()}`;
  const title = `One US dollar in ${name}`;
  return {
    id,
    code,
    title,
    suffix: ` ${code}`,
    digits: 4,
    measure: "exchange-rate",
    area: { type: "world" },
    areas: [],
    about: [{ system: HOLDING_SYSTEMS.currencies, id: code }, subjectOf(id, title)],
    kind: "market.price.fx",
    rule: FX_RULE,
    span: "5 working days",
    life: 5 * DAY_MS,
  };
});

/** The rule of the volatility index: a close of 30 or above, or a rise of 40% in 5 trading days. A close of 45 or above is strong. */
export const VIX_RULE: MoveRule = { back: 5, change: 0.4, moves: "rise", level: { sharp: 30, strong: 45 } };

/** The series of the volatility index. */
export const VIX_SERIES: readonly PriceSeries[] = [
  {
    id: "vix",
    code: "VIX",
    title: "Cboe volatility index (VIX)",
    suffix: "",
    digits: 2,
    measure: "volatility-index",
    area: { type: "world" },
    areas: [],
    about: [subjectOf("vix", "Cboe volatility index (VIX)")],
    kind: "market.price.volatility",
    rule: VIX_RULE,
    span: "5 trading days",
    life: 5 * DAY_MS,
  },
];

/** The rule of a retail price of fuel: a rise of 8% in 4 weeks. */
export const RETAIL_RULE: MoveRule = { back: 4, change: 0.08, moves: "rise" };

/** The rule of the price of crude oil: 15% in 5 trading days, in one direction or the other. */
export const CRUDE_RULE: MoveRule = { back: 5, change: 0.15, moves: "both" };

/** This function gives the areas of some states of the United States. */
function states(codes: string): Area[] {
  return codes.split(" ").map((code) => ({ type: "code", system: "iso3166", code: `US-${code}` }));
}

/** This function gives the series of one retail price. */
function retail(id: string, code: string, title: string, areas: readonly Area[], zone?: string): PriceSeries {
  return {
    id,
    code,
    title,
    suffix: " USD a gallon",
    digits: 2,
    ...(zone === undefined ? { measure: "retail-fuel-price", area: { type: "code", system: "iso3166", code: "US" } } : { measure: "retail-fuel-price-of-district", area: { type: "zone", system: "padd", code: zone } }),
    areas,
    about: [subjectOf(id, title)],
    kind: "market.price.fuel",
    rule: RETAIL_RULE,
    span: "4 weeks",
    life: 10 * DAY_MS,
  };
}

/** The whole United States, as the area of a report. */
const US: readonly Area[] = [{ type: "code", system: "iso3166", code: "US" }];

/**
 * The weekly retail prices of the United States, and of each Petroleum Administration for Defense District (PADD). EIA defines the states of
 * each district. The report of a district has its states as areas, so a person gets the prices of the own region.
 */
export const RETAIL_SERIES: readonly PriceSeries[] = [
  retail("us-gasoline", "EMM_EPMR_PTE_NUS_DPG", "Regular gasoline in the United States", US),
  retail("us-diesel", "EMD_EPD2D_PTE_NUS_DPG", "Diesel in the United States", US),
  retail("padd1-gasoline", "EMM_EPMR_PTE_R10_DPG", "Regular gasoline on the East Coast", states("CT ME MA NH RI VT DE DC MD NJ NY PA FL GA NC SC VA WV"), "1"),
  retail("padd2-gasoline", "EMM_EPMR_PTE_R20_DPG", "Regular gasoline in the Midwest", states("IL IN IA KS KY MI MN MO NE ND SD OH OK TN WI"), "2"),
  retail("padd3-gasoline", "EMM_EPMR_PTE_R30_DPG", "Regular gasoline on the Gulf Coast", states("AL AR LA MS NM TX"), "3"),
  retail("padd4-gasoline", "EMM_EPMR_PTE_R40_DPG", "Regular gasoline in the Rocky Mountains", states("CO ID MT UT WY"), "4"),
  retail("padd5-gasoline", "EMM_EPMR_PTE_R50_DPG", "Regular gasoline on the West Coast", states("AK AZ CA HI NV OR WA"), "5"),
];

/** This function gives the series of one crude oil. */
function crude(id: string, code: string, title: string): PriceSeries {
  return {
    id,
    code,
    title,
    suffix: " USD a barrel",
    digits: 2,
    measure: "crude-oil-price",
    area: { type: "world" },
    areas: [],
    about: [subjectOf(id, title)],
    kind: "market.price.commodity",
    rule: CRUDE_RULE,
    span: "5 trading days",
    life: 10 * DAY_MS,
  };
}

/** The daily spot prices of the two crude oils that set most contracts. */
export const CRUDE_SERIES: readonly PriceSeries[] = [crude("wti", "RWTC", "WTI crude oil"), crude("brent", "RBRTE", "Brent crude oil")];
