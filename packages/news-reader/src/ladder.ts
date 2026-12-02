/**
 * The ladder of the news reader. The free rules read each item first. A flagged item goes up the model rungs in their
 * order. Each rung has an entry rule as data. The rule has an unsure band of the probability and a disagreement of
 * two rungs on the kind. The top rung can also need a level change.
 *
 * A rung whose worst cost passes the monthly cap does not start. Then the ladder gives the best reading so far and
 * marks it `capped`. With a spend store, the cap reads the durable total of the store, not the ledger (AL-296).
 */
import type { Instant } from "@mark1russell7/alerts";
import { knownKind } from "@mark1russell7/alerts";

import { parseAnswer, type AnswerError } from "./answer.ts";
import type { Effort, NewsItem, NewsReading } from "./item.ts";
import type { Ask, Usage } from "./port.ts";
import { answerSchema, buildPrompt, type PromptHint } from "./prompt.ts";
import { compileRules, readRules, type CompiledRules, type RulesConfig, type RulesVerdict } from "./rules.ts";
import { charge, checkCap, costOf, ledgerAt, monthOf, worstInputTokens, type Prices, type SpendHold, type SpendLedger, type SpendStore } from "./spend.ts";

/** A band of probabilities from `low` to `high`, with the two ends in the band. */
export interface Band {
  readonly low: number;
  readonly high: number;
}

/**
 * The entry rule of a rung. The rung starts when one of `unsure` and `disagree` agrees. A rule with neither always
 * agrees. With `changesLevel`, the rung starts only when the level predicate of the caller also gives true.
 */
export interface EntryRule {
  /** The rung starts when the probability of the best reading so far is in this band. */
  readonly unsure?: Band;
  /** The rung starts when the last two readings give different kinds. */
  readonly disagree?: boolean;
  /** The rung starts only for a reading that changes a level. Only the top rung can have this rule. */
  readonly changesLevel?: boolean;
}

/** A model rung of the ladder. */
export interface Rung {
  /** The name of the rung in the trace, for example `haiku`. */
  readonly name: string;
  /** The model identifier. */
  readonly model: string;
  /** The effort level of the calls. */
  readonly effort?: Effort;
  /** The maximum count of output tokens of a call. */
  readonly maxTokens: number;
  /** The entry rule. */
  readonly enter: EntryRule;
}

/** The configuration of a ladder, as data. */
export interface LadderConfig {
  /** The free rules: rung 0. */
  readonly rules: RulesConfig;
  /** The model rungs, from the cheapest to the most expensive. */
  readonly rungs: readonly Rung[];
  /** The kind codes that a model can give. Each candidate kind of the term table must be in this list. */
  readonly kinds: readonly string[];
  /** The smallest final probability that keeps an item. A lower probability drops the item. */
  readonly keepAt: number;
  /** The monthly spending cap, in the currency of the prices. */
  readonly cap: number;
  /** The price of each model. */
  readonly prices: Prices;
}

/** One problem of a ladder configuration. */
export interface LadderProblem {
  readonly code: "rung-name" | "level-rule" | "band" | "kind" | "term-kind" | "price" | "max-tokens" | "keep-at" | "cap";
  readonly detail: string;
}

/** The name of rung 0 in the trace and in the decider of a reading. */
export const RULES_RUNG = "rules";

const inUnit = (value: number): boolean => Number.isFinite(value) && value >= 0 && value <= 1;

/** This function gives the problems of a ladder configuration. A configuration with no problem gives an empty list. */
export function checkLadder(config: LadderConfig): LadderProblem[] {
  const problems: LadderProblem[] = [];
  const names = new Set<string>([RULES_RUNG]);
  config.rungs.forEach((rung, index) => {
    if (names.has(rung.name)) problems.push({ code: "rung-name", detail: `The name ${rung.name} is used two times.` });
    names.add(rung.name);
    if (rung.enter.changesLevel === true && index !== config.rungs.length - 1) {
      problems.push({ code: "level-rule", detail: `The rung ${rung.name} is not the top rung, but it has the level rule.` });
    }
    const band = rung.enter.unsure;
    if (band !== undefined && !(inUnit(band.low) && inUnit(band.high) && band.low <= band.high)) {
      problems.push({ code: "band", detail: `The unsure band of the rung ${rung.name} is not in 0 to 1.` });
    }
    if (!Object.hasOwn(config.prices, rung.model)) problems.push({ code: "price", detail: `The model ${rung.model} has no price.` });
    if (!Number.isInteger(rung.maxTokens) || rung.maxTokens <= 0) {
      problems.push({ code: "max-tokens", detail: `The rung ${rung.name} has a bad maximum of output tokens.` });
    }
  });
  const kinds = new Set(config.kinds);
  for (const kind of config.kinds) if (!knownKind(kind)) problems.push({ code: "kind", detail: `The kind ${kind} is not in the taxonomy.` });
  for (const kind of Object.keys(config.rules.terms)) {
    if (!kinds.has(kind)) problems.push({ code: "term-kind", detail: `The term kind ${kind} is not in the kinds of the prompt.` });
  }
  if (!inUnit(config.keepAt)) problems.push({ code: "keep-at", detail: "The keep limit is not in 0 to 1." });
  if (!Number.isFinite(config.cap) || config.cap < 0) problems.push({ code: "cap", detail: "The cap is not a number of 0 or more." });
  return problems;
}

/** The record of one model rung in the trace of an item. */
export type RungStep =
  | { readonly rung: string; readonly model: string; readonly status: "read"; readonly reading: NewsReading; readonly usage: Usage; readonly cost: number }
  | { readonly rung: string; readonly model: string; readonly status: "bad-answer"; readonly error: AnswerError; readonly usage: Usage; readonly cost: number }
  | { readonly rung: string; readonly model: string; readonly status: "failed"; readonly error: string; readonly cost: number }
  | { readonly rung: string; readonly model: string; readonly status: "capped"; readonly worst: number | undefined; readonly cost: 0 };

/** The result of the ladder for one item. */
export interface LadderResult {
  /** The identifier of the item. */
  readonly item: string;
  /** `keep` for a reading at `keepAt` or above, and `drop` for each other item. */
  readonly outcome: "keep" | "drop";
  /** The decision of the free rules. */
  readonly rules: RulesVerdict;
  /** The best reading. An item that the rules drop has no reading. */
  readonly reading?: NewsReading;
  /** The record of each model rung that the ladder examined, in order. */
  readonly steps: readonly RungStep[];
  /** True when the cap stopped a rung. */
  readonly capped: boolean;
  /** The total cost of the model requests of the item. */
  readonly cost: number;
}

/** The state of one read: the ledger, the time, an optional signal and an optional spend store. */
export interface ReadState {
  /** The spend of the month. With a spend store, the ladder does not read it, and the ledger of the result is a copy of the total of the store. */
  readonly ledger: SpendLedger;
  readonly now: Instant;
  readonly signal?: AbortSignal;
  /**
   * The durable spend. With a store, the cap reads its total, and each model call holds its worst cost in the store
   * before the call. A call that ends settles its real cost. A call that fails keeps its worst cost.
   */
  readonly spend?: SpendStore;
}

/** The model part of a rung: what one call needs. */
export type ModelRung = Pick<Rung, "name" | "model" | "effort" | "maxTokens">;

/** The input of one model call of a rung. */
export interface ModelReadInput {
  readonly ask: Ask;
  readonly rung: ModelRung;
  readonly item: NewsItem;
  readonly kinds: readonly string[];
  readonly kindSet: ReadonlySet<string>;
  readonly hint?: PromptHint;
  readonly cap: number;
  readonly prices: Prices;
  readonly state: ReadState;
}

const describe = (thrown: unknown): string => (thrown instanceof Error ? thrown.message : String(thrown));

/**
 * This function gives the ledger of the month of a read: the total of the spend store, or else the ledger of the state.
 * A store that cannot give its total gives an infinite spend. Thus the cap stops each call until the store works again.
 */
function ledgerOf(state: ReadState): SpendLedger {
  const month = monthOf(state.now);
  if (state.spend === undefined) return ledgerAt(state.ledger, state.now);
  try {
    return { month, spent: state.spend.total(state.now) };
  } catch {
    return { month, spent: Number.POSITIVE_INFINITY };
  }
}

/** This function holds a worst cost in the store. A store that throws gives no hold, so the call does not start. */
function holdIn(store: SpendStore, cost: number, at: Instant): SpendHold | undefined {
  try {
    return store.hold(cost, at);
  } catch {
    return undefined;
  }
}

/** This function settles a hold. A store that throws keeps the worst cost, so the cap can stop a call too early, but not too late. */
function settleIn(store: SpendStore, hold: SpendHold, actual: number): void {
  try {
    store.settle(hold, actual);
  } catch {
    // The worst cost stays in the store.
  }
}

/**
 * This function reads an item with one model rung, under the cap. It examines the cap with the worst cost first. A
 * call that fails gets the worst cost, because the service can count it. The function does not throw.
 *
 * With a spend store, the store holds the worst cost before the call. A store that refuses the hold stops the call, as
 * the cap does. After the call, the store settles the real cost. A call that fails keeps the worst cost in the store.
 */
export async function readWithModel(input: ModelReadInput): Promise<{ readonly step: RungStep; readonly ledger: SpendLedger }> {
  const { ask, rung, item, kinds, kindSet, hint, cap, prices, state } = input;
  const ledger = ledgerOf(state);
  const schema = answerSchema(kinds);
  const prompt = buildPrompt(item, kinds, hint);
  const request = {
    model: rung.model,
    ...(rung.effort === undefined ? {} : { effort: rung.effort }),
    system: prompt.system,
    user: prompt.user,
    schema,
    maxTokens: rung.maxTokens,
  };
  const check = checkCap(ledger, cap, prices, rung.model, { inputTokens: worstInputTokens(request), outputTokens: rung.maxTokens });
  const base = { rung: rung.name, model: rung.model } as const;
  if (!check.allowed) return { step: { ...base, status: "capped", worst: check.worst, cost: 0 }, ledger };
  const store = state.spend;
  let hold: SpendHold | undefined;
  if (store !== undefined) {
    hold = holdIn(store, check.worst, state.now);
    if (hold === undefined) return { step: { ...base, status: "capped", worst: check.worst, cost: 0 }, ledger };
  }
  let response: Awaited<ReturnType<Ask>>;
  try {
    response = await ask(request, state.signal);
  } catch (thrown) {
    const after = store === undefined ? charge(ledger, check.worst, state.now) : ledgerOf(state);
    return { step: { ...base, status: "failed", error: describe(thrown), cost: check.worst }, ledger: after };
  }
  const cost = costOf(prices, rung.model, response.usage) ?? check.worst;
  if (store !== undefined && hold !== undefined) settleIn(store, hold, cost);
  const next = store === undefined ? charge(ledger, cost, state.now) : ledgerOf(state);
  const parsed = parseAnswer(response.answer, kindSet);
  if (parsed.tag === "err") return { step: { ...base, status: "bad-answer", error: parsed.error, usage: response.usage, cost }, ledger: next };
  const answer = parsed.value;
  const reading: NewsReading = {
    item: item.id,
    kind: answer.kind,
    ...(answer.place === undefined ? {} : { place: answer.place }),
    ...(answer.point === undefined ? {} : { point: answer.point }),
    probability: answer.probability,
    decider: rung.name,
    reason: answer.reason,
  };
  return { step: { ...base, status: "read", reading, usage: response.usage, cost }, ledger: next };
}

/** This function tells if a rung starts, from its entry rule and the readings so far. The last reading is the best one. */
export function enters(rule: EntryRule, readings: readonly NewsReading[], changesLevel: (reading: NewsReading) => boolean): boolean {
  const best = readings.at(-1);
  if (best === undefined) return false;
  const previous = readings.at(-2);
  const unsure = rule.unsure !== undefined && best.probability >= rule.unsure.low && best.probability <= rule.unsure.high;
  const disagree = rule.disagree === true && previous !== undefined && previous.kind !== best.kind;
  const open = rule.unsure === undefined && rule.disagree !== true ? true : unsure || disagree;
  return rule.changesLevel === true ? open && changesLevel(best) : open;
}

/** A ladder that is ready to read items. */
export interface Ladder {
  readonly config: LadderConfig;
  /** This function reads one item. It gives the result and the new ledger. It does not throw, also when a spend store fails. */
  read(item: NewsItem, state: ReadState): Promise<{ readonly result: LadderResult; readonly ledger: SpendLedger }>;
}

/**
 * This function makes a ladder from its configuration, the model port and the level predicate. The predicate tells if
 * a reading changes a level. With no predicate, no reading changes a level, so a rung with the level rule does not start.
 */
export function createLadder(config: LadderConfig, ask: Ask, changesLevel: (reading: NewsReading) => boolean = () => false): Ladder {
  const rules: CompiledRules = compileRules(config.rules);
  const kindSet = new Set(config.kinds);
  return {
    config,
    async read(item, state) {
      const verdict = readRules(rules, item);
      if (verdict.action === "drop") {
        return { result: { item: item.id, outcome: "drop", rules: verdict, steps: [], capped: false, cost: 0 }, ledger: state.ledger };
      }
      const readings: NewsReading[] = [
        { item: item.id, kind: verdict.kind, probability: verdict.probability, decider: RULES_RUNG, reason: `The terms give the score ${verdict.score}.` },
      ];
      const steps: RungStep[] = [];
      let ledger = state.ledger;
      let capped = false;
      for (const rung of config.rungs) {
        if (!enters(rung.enter, readings, changesLevel)) break;
        const best = readings.at(-1);
        const hint = best === undefined ? undefined : { kind: best.kind, probability: best.probability, by: best.decider };
        const done = await readWithModel({ ask, rung, item, kinds: config.kinds, kindSet, ...(hint === undefined ? {} : { hint }), cap: config.cap, prices: config.prices, state: { ...state, ledger } });
        ledger = done.ledger;
        steps.push(done.step);
        if (done.step.status === "capped") capped = true;
        if (done.step.status !== "read") break;
        readings.push(done.step.reading);
      }
      const reading = readings.at(-1);
      const cost = steps.reduce((sum, step) => sum + step.cost, 0);
      const outcome = reading !== undefined && reading.probability >= config.keepAt ? "keep" : "drop";
      return { result: { item: item.id, outcome, rules: verdict, ...(reading === undefined ? {} : { reading }), steps, capped, cost }, ledger };
    },
  };
}
