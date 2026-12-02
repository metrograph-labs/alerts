/**
 * The monthly spending cap of the news reader. The prices of the models are input data, so this module holds no
 * price. The ledger is a plain value: each function takes a ledger and gives a new ledger, with no file and no clock.
 *
 * The home of a spend ledger is `@mark1russell7/stack-spend`. This local copy stays only until AL-296 adds the ledger there.
 */
import type { Instant } from "@mark1russell7/alerts";

import type { Usage } from "./port.ts";

/** The price of one model, for each million tokens, in the currency of the cap. */
export interface ModelPrice {
  readonly inputPerMillion: number;
  readonly outputPerMillion: number;
}

/** The price of each model, by its model identifier. */
export type Prices = Readonly<Record<string, ModelPrice>>;

/** The spend ledger of one calendar month (UTC). */
export interface SpendLedger {
  /** The calendar month in UTC, as `YYYY-MM`. */
  readonly month: string;
  /** The spend of the month, in the currency of the cap. */
  readonly spent: number;
}

/** This function gives the calendar month in UTC of a time, as `YYYY-MM`. */
export function monthOf(at: Instant): string {
  return new Date(at).toISOString().slice(0, 7);
}

/** This function gives an empty ledger for the month of a time. */
export function emptyLedger(at: Instant): SpendLedger {
  return { month: monthOf(at), spent: 0 };
}

/** This function gives the ledger of the month of a time. A ledger of an earlier month starts again at 0. */
export function ledgerAt(ledger: SpendLedger, at: Instant): SpendLedger {
  const month = monthOf(at);
  return ledger.month === month ? ledger : { month, spent: 0 };
}

/** This function gives the cost of the token counts of a call. A model with no price gives `undefined`. */
export function costOf(prices: Prices, model: string, usage: Usage): number | undefined {
  const price = Object.hasOwn(prices, model) ? prices[model] : undefined;
  if (price === undefined) return undefined;
  return (usage.inputTokens * price.inputPerMillion + usage.outputTokens * price.outputPerMillion) / 1_000_000;
}

/**
 * The fixed count of input tokens that a model call adds to the bytes of its texts and schema. It covers the
 * wrapper of the messages and of the structured answer. The estimate is generous, so the worst case is an upper limit.
 */
export const INPUT_OVERHEAD_TOKENS = 512;

// The encoder of the byte count. A token of a model has one byte or more, so the byte count is an upper limit of the token count.
const ENCODER = new TextEncoder();
const utf8Bytes = (text: string): number => ENCODER.encode(text).length;

/** This function gives the upper limit of the input tokens of a request: the bytes of its texts and schema, and the overhead. */
export function worstInputTokens(request: { readonly system: string; readonly user: string; readonly schema: object }): number {
  return utf8Bytes(request.system) + utf8Bytes(request.user) + utf8Bytes(JSON.stringify(request.schema)) + INPUT_OVERHEAD_TOKENS;
}

/** The decision of the cap for one call. */
export type CapCheck = { readonly allowed: true; readonly worst: number } | { readonly allowed: false; readonly worst: number | undefined };

/**
 * This function tells if a call can start. The worst cost of the call must keep the spend of the month at the cap or
 * below. A model with no price does not start, because its cost is not known.
 */
export function checkCap(ledger: SpendLedger, cap: number, prices: Prices, model: string, worst: Usage): CapCheck {
  const cost = costOf(prices, model, worst);
  if (cost === undefined) return { allowed: false, worst: undefined };
  return ledger.spent + cost <= cap ? { allowed: true, worst: cost } : { allowed: false, worst: cost };
}

/** This function adds a cost to the ledger of the month of a time. */
export function charge(ledger: SpendLedger, cost: number, at: Instant): SpendLedger {
  const current = ledgerAt(ledger, at);
  return { month: current.month, spent: current.spent + cost };
}
