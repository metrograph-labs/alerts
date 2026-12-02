/**
 * The comparison of two readers on the same labelled items: for example the ladder and one model at low effort. Each
 * reader gets a hit rate with a Wilson interval and its total cost. The ladder ships only when this test shows it is
 * worth its cost.
 */
import type { Instant } from "@mark1russell7/alerts";
import { wilson } from "@mark1russell7/rigor-statistics";

import type { NewsItem } from "./item.ts";
import { readWithModel, type Ladder, type ModelRung } from "./ladder.ts";
import type { Ask } from "./port.ts";
import type { Prices, SpendLedger } from "./spend.ts";

/** A news item with its true label: the kind code of the event, or `null` for an item with no event. */
export interface LabelledItem {
  readonly item: NewsItem;
  readonly kind: string | null;
}

/** The verdict of a reader for one item: the kind it keeps, or `null` for a drop, and the cost of the read. */
export interface ReaderVerdict {
  readonly kind: string | null;
  readonly cost: number;
}

/** A reader in a comparison. */
export type ComparedReader = (item: NewsItem) => Promise<ReaderVerdict>;

/** The score of one reader. */
export interface ReaderScore {
  readonly name: string;
  /** The count of items. */
  readonly n: number;
  /** The count of items where the verdict agrees with the label. */
  readonly hits: number;
  /** The hit rate: `hits / n`, or 0 for no items. */
  readonly rate: number;
  /** The Wilson interval of the hit rate (95 %). */
  readonly low: number;
  readonly high: number;
  /** The total cost of the reads. */
  readonly cost: number;
}

/**
 * This function reads each labelled item with each reader, one item at a time. It gives the score of each reader in
 * the order of `readers`. A verdict is a hit when its kind is the label, or when both are `null`.
 */
export async function compareReaders(items: readonly LabelledItem[], readers: Readonly<Record<string, ComparedReader>>): Promise<ReaderScore[]> {
  const scores: ReaderScore[] = [];
  for (const [name, read] of Object.entries(readers)) {
    let hits = 0;
    let cost = 0;
    for (const labelled of items) {
      const verdict = await read(labelled.item);
      if (verdict.kind === labelled.kind) hits += 1;
      cost += verdict.cost;
    }
    const interval = wilson(hits, items.length);
    scores.push({ name, n: items.length, hits, rate: items.length === 0 ? 0 : hits / items.length, low: interval.low, high: interval.high, cost });
  }
  return scores;
}

/** The state of an adapter: the start ledger and the clock. */
export interface AdapterOptions {
  readonly ledger: SpendLedger;
  readonly now: () => Instant;
}

/** This function makes a compared reader from a ladder. The reader keeps its own ledger from read to read. */
export function ladderReader(ladder: Ladder, options: AdapterOptions): ComparedReader {
  let ledger = options.ledger;
  return async (item) => {
    const done = await ladder.read(item, { ledger, now: options.now() });
    ledger = done.ledger;
    const kind = done.result.outcome === "keep" && done.result.reading !== undefined ? done.result.reading.kind : null;
    return { kind, cost: done.result.cost };
  };
}

/** The configuration of a reader with one model and no rules. */
export interface SingleModelOptions extends AdapterOptions {
  readonly ask: Ask;
  readonly rung: ModelRung;
  readonly kinds: readonly string[];
  readonly keepAt: number;
  readonly cap: number;
  readonly prices: Prices;
}

/**
 * This function makes a compared reader that reads each item with one model and no rules: the base line of the ladder.
 * A bad answer, a failed call or a stop of the cap gives a drop.
 */
export function singleModelReader(options: SingleModelOptions): ComparedReader {
  const kindSet = new Set(options.kinds);
  let ledger = options.ledger;
  return async (item) => {
    const done = await readWithModel({
      ask: options.ask,
      rung: options.rung,
      item,
      kinds: options.kinds,
      kindSet,
      cap: options.cap,
      prices: options.prices,
      state: { ledger, now: options.now() },
    });
    ledger = done.ledger;
    const kind = done.step.status === "read" && done.step.reading.probability >= options.keepAt ? done.step.reading.kind : null;
    return { kind, cost: done.step.cost };
  };
}
