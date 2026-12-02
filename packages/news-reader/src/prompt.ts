/**
 * The prompt of a model rung: a system text, the item as the user text, and the JSON schema of the answer. The
 * functions are pure, so a test can examine each prompt.
 */
import { kindLabel } from "@mark1russell7/alerts";
import { truncate } from "@mark1russell7/text/length";

import type { NewsItem } from "./item.ts";

/** The maximum count of characters of the item text in a prompt. A longer text gets a cut, so the input cost has a limit. */
export const MAX_TEXT_CHARS = 4000;

// The largest time in milliseconds that a JavaScript date holds. A time that is not a number fails the test too.
const MAX_TIME = 8.64e15;

/**
 * This function gives the JSON schema of an answer. The kind must be one of `kinds`. The point is optional, and the
 * place is an empty text when the item names no place.
 */
export function answerSchema(kinds: readonly string[]): object {
  return {
    type: "object",
    additionalProperties: false,
    required: ["kind", "place", "probability", "reason"],
    properties: {
      kind: { type: "string", enum: [...kinds] },
      place: { type: "string" },
      point: {
        type: "object",
        additionalProperties: false,
        required: ["lat", "lon"],
        properties: { lat: { type: "number" }, lon: { type: "number" } },
      },
      probability: { type: "number" },
      reason: { type: "string" },
    },
  };
}

/** The system text and the user text of one model call. */
export interface Prompt {
  readonly system: string;
  readonly user: string;
}

/** The hint of the rung below: the kind that it gave, and its probability. */
export interface PromptHint {
  readonly kind: string;
  readonly probability: number;
  /** The name of the step that gave the hint. */
  readonly by: string;
}

/**
 * This function gives the prompt of an item. The system text lists each kind with its plain name. A hint from the
 * rung below goes in the user text, so the model can agree with it or correct it.
 */
export function buildPrompt(item: NewsItem, kinds: readonly string[], hint?: PromptHint): Prompt {
  const system = [
    "You read one news item for an alert system. Tell if the item reports a real hazard event that is happening now or soon.",
    "Answer with JSON only, with these fields:",
    "- kind: the code of the event, from the list below.",
    "- place: the place of the event as the item names it, or an empty text when it names no place.",
    "- point: the latitude and longitude of the place in degrees, only when you are sure of them.",
    "- probability: a number from 0 to 1, the probability that the item reports a real current event of the kind.",
    "- reason: one short sentence.",
    "A story about a past event, a drill, a film or a game gets a probability near 0.",
    "The kinds:",
    ...kinds.map((kind) => `- ${kind}: ${kindLabel(kind)}`),
  ].join("\n");
  const text = item.text === undefined ? "" : truncate(item.text, MAX_TEXT_CHARS, { boundary: "word" });
  const lines = [`Title: ${item.title}`];
  if (Math.abs(item.published) <= MAX_TIME) lines.push(`Published: ${new Date(item.published).toISOString()}`);
  if (item.language !== undefined) lines.push(`Language: ${item.language}`);
  if (text !== "") lines.push(`Text: ${text}`);
  if (hint !== undefined) lines.push(`A first reader (${hint.by}) gave the kind ${hint.kind} with the probability ${hint.probability.toFixed(2)}.`);
  return { system, user: lines.join("\n") };
}
