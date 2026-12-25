/**
 * This module reads the press of the key 1 in an alert call. The switch `callAck` of the configuration turns it on. The press
 * Function of the outage call writes the press to Twilio Sync, and the read of the state of a call finds it there. The delivery
 * step then writes the acknowledgment, as it does for the receipt of a push.
 *
 * - Each read has a span and goes into the histogram `alerts.ack_press.read.duration`. The outcome is `pressed`, `none`,
 *   `failed` or `no-service`.
 * - A press gives a log record. A failure gives a log record only when the read before it passed. Thus an outage of Sync gives
 *   one record, not one for each poll.
 * - A failed read does not mean a failed call. Thus the state of the call stays, and the channel does not count as down.
 * - No signal holds the SID of a call, a key or a phone number.
 */
import { logs, metrics, SeverityNumber, SpanKind, SpanStatusCode, trace, type Logger, type Meter, type Tracer } from "@opentelemetry/api";
import { ACK_PRESS_SYSTEM, CHECK_IN_SYSTEM, type MessagePress } from "@mark1russell7/alerts";
import { ackPressUrl, type AckPressReading } from "@mark1russell7/alerts-channel-twilio";
import { SERVICE_NAME } from "./telemetry.ts";

/** The name of the span and the event name of the log records of a read. */
export const ACK_PRESS_READ = "alerts.ack_press.read";

/** The histogram of the reads of a press. */
export const ACK_PRESS_READ_METRIC = "alerts.ack_press.read.duration";

/** The attribute with the outcome of a read. */
export const ACK_PRESS_OUTCOME_ATTRIBUTE = "alerts.ack_press.outcome";

/** The outcome of a read of the press of one call. */
export type AckPressOutcome = "pressed" | "none" | "failed" | "no-service";

/** The options of `ackPressReads`. */
export interface AckPressReadsOptions {
  /** This function gives the SID of the Sync service of the last good deploy, or undefined before it. */
  readonly service: () => string | undefined;
  /** This function reads the press of one call. At the abort of the signal, it stops and throws. */
  readonly read: (service: string, call: string, signal?: AbortSignal) => Promise<AckPressReading>;
  /** The meter of the histogram. The default is the meter of the global provider. */
  readonly meter?: Meter;
  /** The tracer of the span of each read. The default is the tracer of the global provider. */
  readonly tracer?: Tracer;
  /** The logger of the records. The default is the logger of the global provider. */
  readonly logger?: Logger;
}

/** The parts of the address of the press of a call. */
export interface CallPressParts {
  /** The base of the Functions of the last good deploy, or undefined before it. */
  readonly base: () => string | undefined;
  /** The SID of the Sync service of the last good deploy, or undefined before it. */
  readonly service: () => string | undefined;
  /** True: the switch `callAck` is on. */
  readonly callAck: boolean;
  /** This function gives the address of the press of a check-in. Without it, no reminder call asks for a key. */
  readonly checkIn?: (base: string, checkIn: string, code: boolean) => string;
}

/**
 * This function gives the address of the press of each call, by the subject of its press. A call with no address asks for no
 * key. It gives undefined when no call of the copy can ask for a key.
 *
 * - Before a good deploy with the Sync service, no call has an address, because no Function can keep the press.
 * - An alert call has an address only with `callAck`, and a reminder call only with `checkIn`.
 */
export function callPresses(parts: CallPressParts): ((about: MessagePress["about"], code: boolean) => string | undefined) | undefined {
  const { checkIn } = parts;
  if (!parts.callAck && checkIn === undefined) return undefined;
  return (about, code) => {
    const base = parts.base();
    if (base === undefined || parts.service() === undefined) return undefined;
    if (about.system === ACK_PRESS_SYSTEM) return parts.callAck ? ackPressUrl(base) : undefined;
    return about.system === CHECK_IN_SYSTEM ? checkIn?.(base, about.id, code) : undefined;
  };
}

/** This function gives the reader of the press of one call, with its telemetry. The reader does not throw. An abort gives a failed read. */
export function ackPressReads(options: AckPressReadsOptions): (call: string, signal?: AbortSignal) => Promise<AckPressReading> {
  const durations = (options.meter ?? metrics.getMeter(SERVICE_NAME)).createHistogram(ACK_PRESS_READ_METRIC, {
    unit: "s",
    description: "The duration of each read of the press of the key 1 in an alert call.",
    advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10] },
  });
  const tracer = options.tracer ?? trace.getTracer(SERVICE_NAME);
  const logger = options.logger ?? logs.getLogger(SERVICE_NAME);
  let failing = false;
  return (call, signal) =>
    tracer.startActiveSpan(ACK_PRESS_READ, { kind: SpanKind.INTERNAL }, async (span): Promise<AckPressReading> => {
      const began = performance.now();
      const service = options.service();
      let reading: AckPressReading;
      let error: string | undefined;
      try {
        reading = service === undefined ? { ok: false, message: "No good deploy of the outage call gave the Sync service of the presses." } : await options.read(service, call, signal);
        if (!reading.ok && service !== undefined) error = "read";
      } catch (thrown) {
        // The message can quote the address of the request. Thus the signals and the reading get the name of the error only.
        error = thrown instanceof Error ? thrown.name : typeof thrown;
        reading = { ok: false, message: `The read threw ${error}.` };
      }
      const outcome: AckPressOutcome = reading.ok ? (reading.at === undefined ? "none" : "pressed") : service === undefined ? "no-service" : "failed";
      const attributes = { [ACK_PRESS_OUTCOME_ATTRIBUTE]: outcome, ...(error === undefined ? {} : { "error.type": error }) };
      span.setAttributes(attributes);
      if (outcome === "failed") span.setStatus({ code: SpanStatusCode.ERROR, message: error ?? "read" });
      if (outcome === "pressed") logger.emit({ eventName: ACK_PRESS_READ, severityNumber: SeverityNumber.INFO, severityText: "INFO", body: "A person acknowledged an alert call with the key 1.", attributes });
      else if (!reading.ok && !failing) {
        logger.emit({ eventName: ACK_PRESS_READ, severityNumber: SeverityNumber.WARN, severityText: "WARN", body: "The press of an alert call was not read. A press counts at the next read that passes.", attributes });
      }
      failing = !reading.ok;
      span.end();
      durations.record((performance.now() - began) / 1000, attributes);
      return reading;
    });
}
