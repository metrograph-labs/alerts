/**
 * The news reader of the alert system. Free rules read each news item first. A ladder of language models reads the
 * items that the rules flag, under a monthly spending cap. The reader gives each item a kind, a place and a
 * probability, so news goes into the same merge as the official warnings.
 *
 * The entry `/feed` reads an RSS or Atom feed of any source, and the entry `/xml` has the helpers for an XML text. They load no part
 * of the ladder.
 *
 * The package has no network code. The model call is a port that the runtime gives.
 */
export { parseAnswer } from "./answer.ts";
export type { AnswerError, ModelAnswer } from "./answer.ts";
export { BASE_LINE_RUNG, compareDefaultLadder, compareReaders, ladderReader, singleModelReader } from "./compare.ts";
export { LABELLED_ITEMS, LABELLED_TIME } from "./labelled.ts";
export type { AdapterOptions, ComparedReader, DefaultComparisonOptions, LabelledItem, ReaderScore, ReaderVerdict, SingleModelOptions, UnreadCause } from "./compare.ts";
export type { Decider, Effort, NewsItem, NewsReading } from "./item.ts";
export { checkLadder, createLadder, enters, readWithModel, RULES_RUNG } from "./ladder.ts";
export type { Band, EntryRule, Ladder, LadderConfig, LadderProblem, LadderResult, ModelReadInput, ModelRung, ReadState, Rung, RungStep } from "./ladder.ts";
export type { Ask, AskRequest, AskResponse, Usage } from "./port.ts";
export { answerSchema, buildPrompt, MAX_TEXT_CHARS } from "./prompt.ts";
export type { Prompt, PromptHint } from "./prompt.ts";
export { compileRules, readRules } from "./rules.ts";
export type { CompiledRules, RulesConfig, RulesVerdict, TermTable, ToneList, WeightedTerm } from "./rules.ts";
export { DEFAULT_KEEP_AT, DEFAULT_PRICES, DEFAULT_RUNGS, DEFAULT_UNSURE } from "./rungs.ts";
export { checkCap, costOf, INPUT_OVERHEAD_TOKENS, memorySpendStore, monthOf, worstInputTokens } from "./spend.ts";
export type { CapCheck, ModelPrice, Prices, SpendHold, SpendStore } from "./spend.ts";
export { DEFAULT_RULES, DEFAULT_TERMS, DEFAULT_TONE } from "./terms.ts";
