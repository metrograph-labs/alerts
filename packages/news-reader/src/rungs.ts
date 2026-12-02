/**
 * The default model rungs of the ladder, as data. Haiku reads each item that the rules flag. Sonnet reads the unsure
 * cases and the cases where two readers disagree. Opus reads only an unsure case that changes a level.
 */
import type { Band, Rung } from "./ladder.ts";

/** The default unsure band: a reading with a probability in this band goes to the next rung. */
export const DEFAULT_UNSURE: Band = { low: 0.3, high: 0.8 };

/** The default model rungs, from the cheapest to the most expensive. */
export const DEFAULT_RUNGS: readonly Rung[] = [
  { name: "haiku", model: "claude-haiku-5-5", effort: "low", maxTokens: 1024, enter: {} },
  { name: "sonnet", model: "claude-sonnet-5-5", effort: "medium", maxTokens: 2048, enter: { unsure: DEFAULT_UNSURE, disagree: true } },
  { name: "opus", model: "claude-opus-5-5", effort: "high", maxTokens: 4096, enter: { unsure: DEFAULT_UNSURE, disagree: true, changesLevel: true } },
];
