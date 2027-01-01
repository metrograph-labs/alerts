/**
 * The comparison of two readers on the same labelled items: for example the ladder and one model at low effort. Each
 * reader gets a hit rate with a Wilson interval and its total cost. The ladder ships only when this test shows it is
 * worth its cost.
 */
import type { Instant } from "@mark1russell7/alerts";
import { wilson } from "@mark1russell7/rigor-statistics";

import type { NewsItem } from "./item.ts";
import { createLadder, readWithModel, type Ladder, type ModelRung } from "./ladder.ts";
import type { Ask } from "./port.ts";
import { DEFAULT_KEEP_AT, DEFAULT_PRICES, DEFAULT_RUNGS } from "./rungs.ts";
import { memorySpendStore, type Prices, type SpendStore } from "./spend.ts";
import { DEFAULT_RULES, DEFAULT_TERMS } from "./terms.ts";

/** A news item with its true label: the kind code of the event, or `null` for an item with no event. */
export interface LabelledItem {
  readonly item: NewsItem;
  readonly kind: string | null;
}

/** The verdict of a reader for one item: the kind it keeps, or `null` for a drop, and the cost of the read. */
export interface ReaderVerdict {
  readonly kind: string | null;
  readonly cost: number;
  /** The value `true` tells that a model gave no reading: a failed call, a bad answer or a stop of the cap. The kind is then no judgment of the reader. */
  readonly unread?: boolean;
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
  /** The count of items with no reading of a model (`ReaderVerdict.unread`). Above 0, the hit rate does not measure the reader. */
  readonly unread: number;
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
    let unread = 0;
    for (const labelled of items) {
      const verdict = await read(labelled.item);
      if (verdict.kind === labelled.kind) hits += 1;
      cost += verdict.cost;
      if (verdict.unread === true) unread += 1;
    }
    const interval = wilson(hits, items.length);
    scores.push({ name, n: items.length, hits, rate: items.length === 0 ? 0 : hits / items.length, low: interval.low, high: interval.high, cost, unread });
  }
  return scores;
}

/** The state of an adapter: the spend store and the clock. Give each reader its own store, so that each reader has its own cap. */
export interface AdapterOptions {
  readonly spend: SpendStore;
  readonly now: () => Instant;
}

/** This function makes a compared reader from a ladder. The reader charges its spend store. */
export function ladderReader(ladder: Ladder, options: AdapterOptions): ComparedReader {
  return async (item) => {
    const result = await ladder.read(item, { now: options.now(), spend: options.spend });
    const kind = result.outcome === "keep" && result.reading !== undefined ? result.reading.kind : null;
    return { kind, cost: result.cost, unread: result.steps.some((step) => step.status !== "read") };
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
  return async (item) => {
    const step = await readWithModel({
      ask: options.ask,
      rung: options.rung,
      item,
      kinds: options.kinds,
      kindSet,
      cap: options.cap,
      prices: options.prices,
      state: { now: options.now(), spend: options.spend },
    });
    const kind = step.status === "read" && step.reading.probability >= options.keepAt ? step.reading.kind : null;
    return { kind, cost: step.cost, unread: step.status !== "read" };
  };
}

/** The rung of the base line: the best model of the ladder at low effort, for each item. */
export const BASE_LINE_RUNG: ModelRung = { name: "opus-low", model: "claude-opus-5-5", effort: "low", maxTokens: 2048 };

/** The options of the comparison of the default ladder. */
export interface DefaultComparisonOptions {
  /** The port of the language models. */
  readonly ask: Ask;
  /** The items with their labels, for example `LABELLED_ITEMS`. */
  readonly items: readonly LabelledItem[];
  /** The cap of each of the two readers, in US dollars. The comparison costs two caps at most. */
  readonly cap: number;
  readonly now: () => Instant;
  /** The kinds of the prompt. The default is the kinds of the default terms. */
  readonly kinds?: readonly string[];
}

/**
 * This function compares the default ladder with one model at low effort (`BASE_LINE_RUNG`) on the same items. Each reader
 * has its own cap in memory. The first score is the score of the ladder.
 */
export function compareDefaultLadder(options: DefaultComparisonOptions): Promise<ReaderScore[]> {
  const { ask, cap, now } = options;
  const kinds = options.kinds ?? Object.keys(DEFAULT_TERMS);
  const ladder = createLadder({ rules: DEFAULT_RULES, rungs: DEFAULT_RUNGS, kinds, keepAt: DEFAULT_KEEP_AT, cap, prices: DEFAULT_PRICES }, ask);
  return compareReaders(options.items, {
    ladder: ladderReader(ladder, { spend: memorySpendStore(), now }),
    [BASE_LINE_RUNG.name]: singleModelReader({ ask, rung: BASE_LINE_RUNG, kinds, keepAt: DEFAULT_KEEP_AT, cap, prices: DEFAULT_PRICES, spend: memorySpendStore(), now }),
  });
}
