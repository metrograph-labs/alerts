/**
 * This module holds the intake of the acknowledgment links. The procedure `alerts.ack` is on the listener of the intake of
 * the operator, with a token of its own.
 *
 * - The input is the delivery key of a message: the first tag of a Pushover message.
 * - The runtime writes one acknowledgment of the incident, the person and the level of that delivery, with the way `link`.
 *   From there it goes on the path of an acknowledgment from a channel: the escalation ends, and the step cancels the repeats.
 * - Each call has a span with the name of the procedure, and it goes into the histogram `rpc.server.call.duration`. The count
 *   of the histogram is the rate, and its attributes tell the outcome and the error. No signal holds a token or a key.
 */
import { createProcedure, type AnyProcedure } from "@procedures/client";
import { metrics, SpanKind, SpanStatusCode, trace, type Attributes, type Meter, type Tracer } from "@opentelemetry/api";
import * as z from "zod";
import type { LinkAckOutcome } from "./link-ack.ts";
import { SERVICE_NAME } from "./telemetry.ts";

/** The path of the procedure of the acknowledgment links. */
export const ACK_PATH: readonly string[] = Object.freeze(["alerts", "ack"]);

/** The name of the procedure of the acknowledgment links, for the token rules of the host. */
export const ACK_KEY = "alerts.ack";

/** The file of the token of the acknowledgment links in the home. The token gets only the procedure `alerts.ack`. */
export const ACK_TOKEN_FILE = "ack.token";

/** The histogram of the calls of the procedure, with the name of the semantic conventions of OpenTelemetry. */
export const ACK_DURATION_METRIC = "rpc.server.call.duration";

/** The attribute of the span and of the histogram with the outcome: a `LinkAckOutcome`, or `invalid` for a bad input. */
export const ACK_OUTCOME_ATTRIBUTE = "alerts.ack.outcome";

/** The input of the procedure `alerts.ack`. */
export interface AckTap {
  /** The delivery key of the message: 64 hexadecimal digits. */
  readonly key: string;
}

/** The reason of a refusal. */
export type AckRefusal = "invalid" | "unknown" | "ended";

/** The answer of the procedure. A second acknowledgment of one key gets the answer of the first. */
export type AckAnswer = { readonly ok: true } | { readonly ok: false; readonly reason: AckRefusal; readonly message: string };

/** The text of each refusal. No text holds a key, a token or a person. */
export const ACK_REFUSALS: Readonly<Record<AckRefusal, string>> = Object.freeze({
  invalid: "The input is not one delivery key.",
  unknown: "This copy has no message with this key.",
  ended: "The message ended before this acknowledgment. It repeats no more.",
});

/** The intake of the acknowledgment links. */
export interface AckIntake {
  /** This function takes one push of the button. It does not throw for a bad input. It throws when the write to the log fails. */
  take(input: unknown): AckAnswer;
}

/** The options of `createAckIntake`. */
export interface AckIntakeOptions {
  /** This function writes the acknowledgment of a delivery key (`Runtime.acknowledge`). */
  readonly acknowledge: (key: string) => LinkAckOutcome;
  /** This function gets the outcome of each call, for the log of the program. It gets no key. */
  readonly onOutcome?: (outcome: LinkAckOutcome | "invalid") => void;
  /** The meter of the histogram. The default is the meter of the global provider at the call of `createAckIntake`. */
  readonly meter?: Meter;
  /** The tracer of the span of each call. The default is the tracer `alerts-runtime` of the global tracer provider. */
  readonly tracer?: Tracer;
}

const ackSchema = z.strictObject({ key: z.string().regex(/^[0-9a-f]{64}$/u) });

/** This function gives the intake of the acknowledgment links. */
export function createAckIntake(options: AckIntakeOptions): AckIntake {
  const calls = (options.meter ?? metrics.getMeter(SERVICE_NAME)).createHistogram(ACK_DURATION_METRIC, {
    unit: "s",
    description: "The duration of each call of the procedure.",
    advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10] },
  });
  const take = (input: unknown): LinkAckOutcome | "invalid" => {
    const parsed = ackSchema.safeParse(input);
    return parsed.success ? options.acknowledge(parsed.data.key) : "invalid";
  };
  const tracer = options.tracer ?? trace.getTracer(SERVICE_NAME);
  return {
    take: (input) =>
      tracer.startActiveSpan(ACK_KEY, { kind: SpanKind.SERVER, attributes: { "rpc.method": ACK_KEY } }, (span): AckAnswer => {
        const start = performance.now();
        let attributes: Attributes = {};
        try {
          const outcome = take(input);
          attributes = { [ACK_OUTCOME_ATTRIBUTE]: outcome };
          options.onOutcome?.(outcome);
          return outcome === "acknowledged" || outcome === "again" ? { ok: true } : { ok: false, reason: outcome, message: ACK_REFUSALS[outcome] };
        } catch (error) {
          // The signals get the name of the error only: its message can quote a value.
          const name = error instanceof Error ? error.name : typeof error;
          attributes = { "error.type": name };
          span.setStatus({ code: SpanStatusCode.ERROR, message: name });
          throw error;
        } finally {
          span.setAttributes(attributes);
          span.end();
          calls.record((performance.now() - start) / 1000, { "rpc.method": ACK_KEY, ...attributes });
        }
      }),
  };
}

/** This function gives the procedure `alerts.ack` of an intake. */
export function ackProcedures(intake: AckIntake): AnyProcedure[] {
  return [
    createProcedure()
      .path([...ACK_PATH])
      .input(z.unknown())
      .output(z.unknown())
      .meta({ description: "Takes the acknowledgment of one message by its delivery key. The runtime writes it to the log, and the repeats of the message stop.", effects: { reads: ["alerts.log"], writes: ["alerts.log"] } })
      .handler(async (input): Promise<unknown> => intake.take(input))
      .build(),
  ];
}
