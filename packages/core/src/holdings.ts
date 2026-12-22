/**
 * The holdings of a person: the lens on the markets. The holdings are private input data of the configuration. The load turns
 * each holding into a watched subject (`SubjectWatch`). The reports of the market sources have the same subjects. Thus
 * a halt of a held security reaches the person, and so does the failure of the bank of the person.
 *
 * The configuration holds only the names of the holdings. It holds no amount, no account and no balance.
 */

import type { PersonWatch, SubjectWatch } from "./contracts.ts";

/** The holdings of one person, by their type. */
export interface HoldingsConfig {
  /** The symbols of the securities, as the exchange writes them, for example `BRK.B`. */
  readonly securities?: readonly string[];
  /** The certificate numbers of the FDIC of the banks of the person. BankFind gives the number of each bank. */
  readonly banks?: readonly string[];
  /** The ISO 4217 codes of the currencies that the person holds or uses, for example `JPY`. */
  readonly currencies?: readonly string[];
  /** The ids of the other price series that touch the costs of the person, for example `vix` or `us-gasoline-regular`. */
  readonly prices?: readonly string[];
}

/** The system of the subjects of each type of holding. The market sources give their subjects in these systems. */
export const HOLDING_SYSTEMS: Readonly<Record<keyof HoldingsConfig, string>> = {
  securities: "ticker",
  banks: "fdic-cert",
  currencies: "currency",
  prices: "price-series",
};

/** The types of the holdings, in the order of the watched subjects. */
const HOLDING_TYPES: readonly (keyof HoldingsConfig)[] = ["securities", "banks", "currencies", "prices"];

/** This function gives the watched subjects of the holdings, in the order of the types and then of the configuration. */
export function holdingWatches(holdings: HoldingsConfig): SubjectWatch[] {
  return HOLDING_TYPES.flatMap((type) => (holdings[type] ?? []).map((id) => ({ system: HOLDING_SYSTEMS[type], id })));
}

/**
 * This function gives the watch of a person with the subjects of the holdings after the subjects of the watch. A subject that
 * the watch already has is not added a second time. With no holdings, the function gives the same watch.
 */
export function watchWithHoldings(watch: PersonWatch, holdings: HoldingsConfig | undefined): PersonWatch {
  if (holdings === undefined) return watch;
  const subjects = [...(watch.subjects ?? [])];
  for (const added of holdingWatches(holdings)) {
    if (!subjects.some((subject) => subject.system === added.system && (subject.id === undefined || subject.id === added.id))) subjects.push(added);
  }
  return subjects.length === (watch.subjects ?? []).length ? watch : { ...watch, subjects };
}
