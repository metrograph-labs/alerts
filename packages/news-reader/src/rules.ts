/**
 * Rung 0 of the ladder: the free rules. The rules read the title and the text of an item with a term table and a tone
 * list that the caller gives. They drop an item with no hazard term, or flag it with a candidate kind and a score. A
 * flagged item goes to the model rungs. The rules cost nothing, so they read each item.
 */
import { sStem } from "@mark1russell7/text/english-search";
import { compareCodeUnits } from "@mark1russell7/text/order";
import { searchWords } from "@mark1russell7/text/search";

import type { NewsItem } from "./item.ts";

/** One term and its weight. A term can have more than one word. A negative weight lowers the score. */
export type WeightedTerm = readonly [term: string, weight: number];

/** A term table: for each kind code of the core taxonomy, its terms. */
export type TermTable = Readonly<Record<string, readonly WeightedTerm[]>>;

/** A tone list: words that make an item sound like an emergency, or like a story about a past event. */
export type ToneList = readonly WeightedTerm[];

/** The configuration of the free rules. */
export interface RulesConfig {
  /** The term table of the kinds. */
  readonly terms: TermTable;
  /** The hazard tone list. */
  readonly tone: ToneList;
  /** The smallest score of the best kind that can flag an item. Thus tone words alone do not flag an item. */
  readonly minKind: number;
  /** The smallest total score (the best kind and the tone) that flags an item. */
  readonly flagAt: number;
  /** The total score that gives the probability 0.5. The probability of a total `s` is `s / (s + half)`. */
  readonly half: number;
}

/** The decision of the free rules. */
export type RulesVerdict =
  | {
      readonly action: "drop";
      /** The best kind, when a term of a kind agrees. */
      readonly kind?: string;
      /** The total score. */
      readonly score: number;
      /** The part of the score that comes from the tone list. */
      readonly tone: number;
    }
  | {
      readonly action: "flag";
      /** The candidate kind: the kind with the best score. */
      readonly kind: string;
      /** The total score. */
      readonly score: number;
      /** The part of the score that comes from the tone list. */
      readonly tone: number;
      /** The probability of the candidate kind from the total score. */
      readonly probability: number;
    };

/** This function gives the words of a text as one key with a space at each end, so a search for ` term ` finds whole words. */
function keyOf(text: string): string {
  return ` ${searchWords(text, { stem: sStem }).join(" ")} `;
}

/** A term table with the key of each term, for a fast read of many items. */
export interface CompiledRules {
  readonly config: RulesConfig;
  readonly kinds: readonly (readonly [kind: string, terms: readonly WeightedTerm[]])[];
  readonly tone: readonly WeightedTerm[];
}

/** This function makes the key of each term of a configuration one time. */
export function compileRules(config: RulesConfig): CompiledRules {
  const compile = (terms: readonly WeightedTerm[]): WeightedTerm[] =>
    terms.map(([term, weight]): WeightedTerm => [keyOf(term), weight]).filter(([key]) => key.trim() !== "");
  return {
    config,
    kinds: Object.entries(config.terms).map(([kind, terms]) => [kind, compile(terms)] as const),
    tone: compile(config.tone),
  };
}

/** This function gives the sum of the weights of the terms that the key contains. Each term counts one time. */
function scoreOf(key: string, terms: readonly WeightedTerm[]): number {
  let score = 0;
  for (const [term, weight] of terms) if (key.includes(term)) score += weight;
  return score;
}

/** This function gives the depth of a kind code: the count of its parts. */
const depthOf = (kind: string): number => kind.split(".").length;

/**
 * This function reads one item with the free rules. The best kind has the highest score. For equal scores, the
 * deeper code wins, then the first code in code unit order. Thus the result does not depend on the order of the table.
 */
export function readRules(rules: CompiledRules, item: NewsItem): RulesVerdict {
  const key = keyOf(item.text === undefined ? item.title : `${item.title}\n${item.text}`);
  let best: { readonly kind: string; readonly score: number } | undefined;
  for (const [kind, terms] of rules.kinds) {
    const score = scoreOf(key, terms);
    if (score <= 0) continue;
    if (
      best === undefined ||
      score > best.score ||
      (score === best.score && (depthOf(kind) > depthOf(best.kind) || (depthOf(kind) === depthOf(best.kind) && compareCodeUnits(kind, best.kind) < 0)))
    ) {
      best = { kind, score };
    }
  }
  const tone = scoreOf(key, rules.tone);
  const score = (best?.score ?? 0) + tone;
  const { minKind, flagAt, half } = rules.config;
  if (best === undefined || best.score < minKind || score < flagAt) {
    return best === undefined ? { action: "drop", score, tone } : { action: "drop", kind: best.kind, score, tone };
  }
  return { action: "flag", kind: best.kind, score, tone, probability: score / (score + half) };
}
