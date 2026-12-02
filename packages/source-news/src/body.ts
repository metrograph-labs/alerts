/**
 * The body of one observation of the news source. The fetch writes one body for each kept article. The body holds the
 * news item, the reading of the ladder and the trace of the ladder, as canonical JSON (RFC 8785). Thus the map is pure,
 * and a replay of the observation sends no request to a model again.
 *
 * The trace has no token counts and no error text of a failed call. It keeps the decision of each rung and its cost.
 *
 * A reading with a point also has the source of the point. The source is the model, or the geocoder of the fetch with
 * the name of the place that it found.
 */

import type { AnswerError, LadderResult, NewsItem, NewsReading, RulesVerdict, RungStep } from "@mark1russell7/alerts-news-reader";
import { canonicalJson } from "@mark1russell7/rigor-generators";

/** The mode of a read: `ladder` with the model rungs, or `rules` with only the free rules (no model port yet). */
export type ReadMode = "ladder" | "rules";

/** One rung of the trace in a body: the step of the ladder with no token counts. */
export type TraceStep =
  | { readonly rung: string; readonly model: string; readonly status: "read"; readonly reading: NewsReading; readonly cost: number }
  | { readonly rung: string; readonly model: string; readonly status: "bad-answer"; readonly error: AnswerError; readonly cost: number }
  | { readonly rung: string; readonly model: string; readonly status: "failed"; readonly cost: number }
  | { readonly rung: string; readonly model: string; readonly status: "capped"; readonly worst?: number; readonly cost: 0 };

/** The trace of the read of one article. */
export interface Trace {
  readonly mode: ReadMode;
  readonly rules: RulesVerdict;
  readonly steps: readonly TraceStep[];
  readonly capped: boolean;
  readonly cost: number;
}

/** The source of the point of a reading: the model of the ladder, or the geocoder of the fetch. */
export type Located = { readonly by: "model" } | { readonly by: "geocoder"; readonly name: string };

/** The fields of the body of one kept article. */
export interface NewsBody {
  readonly item: NewsItem;
  readonly reading: NewsReading;
  readonly trace: Trace;
  /** The source of the point of the reading. A reading with no point has no value. */
  readonly located?: Located;
}

/** This function gives the step of a trace from a step of the ladder. It removes the token counts. */
export function traceStep(step: RungStep): TraceStep {
  const base = { rung: step.rung, model: step.model } as const;
  switch (step.status) {
    case "read":
      return { ...base, status: "read", reading: step.reading, cost: step.cost };
    case "bad-answer":
      return { ...base, status: "bad-answer", error: step.error, cost: step.cost };
    case "failed":
      // The text of a failed call can hold a secret of the model service, for example a key in a URL. The body keeps no text.
      return { ...base, status: "failed", cost: step.cost };
    case "capped":
      return { ...base, status: "capped", ...(step.worst === undefined ? {} : { worst: step.worst }), cost: 0 };
  }
}

/** This function gives the trace of a result of the ladder. */
export function traceOf(result: LadderResult, mode: ReadMode): Trace {
  return { mode, rules: result.rules, steps: result.steps.map(traceStep), capped: result.capped, cost: result.cost };
}

/** This function gives the body of one kept article as canonical JSON. The same fields give the same text. */
export function newsBody(body: NewsBody): string {
  return canonicalJson(body);
}

/** The fields of the head of one fetch: the count of the articles of the list and the time of the newest. */
export interface HeadFields {
  /** The name of the feed of the list. */
  readonly head: string;
  /** The count of the articles of the list. */
  readonly articles: number;
  /** The count of the articles that the fetch read for the first time. */
  readonly read: number;
  /** The count of the articles that the fetch kept. */
  readonly kept: number;
  /** The time of the newest article of the list, or `null` for an empty list. */
  readonly newest: number | null;
}

/** This function gives the body of the head of one fetch as canonical JSON. */
export function headBody(fields: HeadFields): string {
  return canonicalJson(fields);
}
