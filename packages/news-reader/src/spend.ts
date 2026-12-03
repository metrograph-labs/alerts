/**
 * The monthly spending cap of the news reader. The prices of the models are input data, so this module holds no
 * price. The ledger is a plain value: each function takes a ledger and gives a new ledger, with no file and no clock.
 *
 * The durable spend is a `SpendStore` (AL-296). The store holds the worst cost of a call before the call, and it settles
 * the real cost after the call. The cap of the ladder reads the total of the store. The ledger is then only a copy of that total.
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

/**
 * A hold of a worst cost in a spend store. The ladder gets it from `SpendStore.hold` before a model call, and gives it
 * to `SpendStore.settle` after the call.
 */
export interface SpendHold {
  /** The worst cost that the store holds, in the currency of the cap. */
  readonly cost: number;
  /** The key of the hold in the store. Only the store that gave the hold reads it. */
  readonly key: number;
}

/**
 * The durable spend of the news reader (AL-296). The store keeps the spend of each calendar month (UTC). Thus a lost
 * cursor, a failed fetch, a crash or a restart does not lose it. The cap of the ladder reads its total.
 *
 * - `hold` writes the worst cost of a call before the call starts. It gives `undefined` when the store refuses the cost or
 *   cannot write it. Then the call does not start.
 * - `settle` changes a hold to the real cost after the call. A crash before `settle` keeps the worst cost: the safe side.
 * - `total` gives the spend of the month of a time: each settled cost and each worst cost that is not settled.
 *
 * Each method is synchronous, because the write must end before the call starts. The runtime gives a store on its
 * file of quotas. A test gives `memorySpendStore`.
 */
export interface SpendStore {
  hold(cost: number, at: Instant): SpendHold | undefined;
  settle(hold: SpendHold, actual: number): void;
  total(at: Instant): number;
}

/**
 * This function makes a spend store in memory. The store keeps the spend of each month while the process runs, so it
 * is not durable. A test uses it, and it shows the contract of `SpendStore`.
 */
export function memorySpendStore(): SpendStore {
  const months = new Map<string, number>();
  const holds = new Map<number, string>();
  let next = 0;
  const add = (month: string, cost: number): void => {
    months.set(month, (months.get(month) ?? 0) + cost);
  };
  return {
    hold(cost, at) {
      if (!(Number.isFinite(cost) && cost >= 0)) return undefined;
      const month = monthOf(at);
      add(month, cost);
      next += 1;
      holds.set(next, month);
      return { cost, key: next };
    },
    settle(hold, actual) {
      const month = holds.get(hold.key);
      if (month === undefined || !(Number.isFinite(actual) && actual >= 0)) return;
      holds.delete(hold.key);
      add(month, actual - hold.cost);
    },
    total: (at) => months.get(monthOf(at)) ?? 0,
  };
}
