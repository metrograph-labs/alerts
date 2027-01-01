/**
 * This module holds the intake of the answers to the question if an incident touched a person. The procedure
 * `alerts.interest.answer` is on the listener of the intake of the operator. Only the token of the operator gets it.
 *
 * - The input is the person, a report of the incident and the answer.
 * - An answer that measures a default weight goes into the log. It counts from the next start of the instance.
 * - A refusal has a reason, and it writes nothing (`TouchOutcome`).
 * - Each call has a span and a log record with the name of the procedure. It also goes into the histogram
 *   `rpc.server.call.duration`. The count of the histogram is the rate, and its attributes tell the outcome and the error.
 * - No signal holds a token, a person, an incident or the answer.
 */
import { Client, createProcedure, HttpTransport, pathToMethod, type AnyProcedure } from "@procedures/client";
import * as z from "zod";
import { CALL_DURATION_METRIC, procedureSignals, type SignalSources } from "./procedure-signals.ts";
import { TELL_BASE_PATH, type TellCallOptions } from "./tell-intake.ts";
import type { TouchInput, TouchOutcome } from "./touch-answer.ts";

/** The path of the procedure that takes an answer. */
export const INTEREST_ANSWER_PATH: readonly string[] = Object.freeze(["alerts", "interest", "answer"]);

/** The name of the procedure that takes an answer, for the token rules of the host. It is also the event name of the log record. */
export const INTEREST_ANSWER_KEY = "alerts.interest.answer";

/** The histogram of the calls of the procedure, with the name of the semantic conventions of OpenTelemetry. */
export const INTEREST_ANSWER_DURATION_METRIC: string = CALL_DURATION_METRIC;

/** The attribute of the span, the log record and the histogram with the outcome: a `TouchOutcome`, or `invalid` for a bad input. */
export const INTEREST_ANSWER_OUTCOME_ATTRIBUTE = "alerts.interest.outcome";

/** The reason of a refusal. */
export type InterestAnswerRefusal = "invalid" | Exclude<TouchOutcome, "counted">;

/** The result of the procedure: the log has the answer, or the reason of the refusal. */
export type InterestAnswerResult = { readonly ok: true } | { readonly ok: false; readonly reason: InterestAnswerRefusal; readonly message: string };

/** The text of each refusal. No text holds a person or an incident. */
export const INTEREST_ANSWER_REFUSALS: Readonly<Record<InterestAnswerRefusal, string>> = Object.freeze({
  invalid: "The input is not one answer of one person on one incident.",
  unknown: "This copy has no such person or no such incident.",
  unreached: "The incident does not reach the person through an interest. The answer measures no weight.",
  shared: "The incident reaches the person in more than one way. The answer does not tell which weight it measures.",
  set: "The person or data gave the weight of this interest. An answer does not change it.",
});

/** The intake of the answers. */
export interface TouchIntake {
  /** This function takes one call. It does not throw for a bad input. It throws when the write to the log fails. */
  answer(input: unknown): InterestAnswerResult;
}

/** The options of `createTouchIntake`. */
export interface TouchIntakeOptions extends SignalSources {
  /** This function writes one answer (`Runtime.answerTouch`). */
  readonly answer: (input: TouchInput) => TouchOutcome;
  /** This function gets the outcome of each call, for the log of the program. */
  readonly onOutcome?: (outcome: TouchOutcome | "invalid") => void;
}

const answerSchema = z.strictObject({ person: z.string().min(1).max(128), incident: z.string().min(1).max(128), touched: z.boolean() });

/** This function gives the intake of the answers. */
export function createTouchIntake(options: TouchIntakeOptions): TouchIntake {
  const call = procedureSignals(INTEREST_ANSWER_KEY, "A call to answer on an incident failed.", options);
  return {
    answer: (input) =>
      call<InterestAnswerResult>(() => {
        const parsed = answerSchema.safeParse(input);
        const outcome = parsed.success ? options.answer(parsed.data) : "invalid";
        const counted = { [INTEREST_ANSWER_OUTCOME_ATTRIBUTE]: outcome };
        options.onOutcome?.(outcome);
        if (outcome === "counted") return [{ ok: true }, { severity: "INFO", body: "The log has one more answer on an incident.", counted }];
        return [{ ok: false, reason: outcome, message: INTEREST_ANSWER_REFUSALS[outcome] }, { severity: "WARN", body: `A call gave no answer to the log. ${INTEREST_ANSWER_REFUSALS[outcome]}`, counted }];
      }),
  };
}

/** This function gives the procedure `alerts.interest.answer` of an intake. */
export function touchProcedures(intake: TouchIntake): AnyProcedure[] {
  return [
    createProcedure()
      .path([...INTEREST_ANSWER_PATH])
      .input(z.unknown())
      .output(z.unknown())
      .meta({ description: "Takes the answer of a person to the question if an incident touched them. The input is the person, a report of the incident and the answer. The answers measure the default weights of the interests of the person from the next start of the copy.", effects: { reads: ["alerts.log"], writes: ["alerts.log"] } })
      .handler(async (input): Promise<unknown> => intake.answer(input))
      .build(),
  ];
}

/**
 * This function gives the call of the procedure `alerts.interest.answer` over HTTP. The token is the token of the operator: the
 * text of the file `tell.token`. The URL is `POST /tell/alerts.interest/answer` on the port of the intake.
 */
export function interestAnswerCall(options: TellCallOptions): (answer: TouchInput, signal?: AbortSignal) => Promise<InterestAnswerResult> {
  const transport = new HttpTransport({
    baseUrl: `http://127.0.0.1:${String(options.port)}${TELL_BASE_PATH}`,
    defaultHeaders: { Authorization: `Bearer ${options.token}` },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const client = new Client(transport);
  const method = pathToMethod([...INTEREST_ANSWER_PATH]);
  return (answer, signal) => client.call<TouchInput, InterestAnswerResult>(method, answer, signal === undefined ? {} : { signal });
}
