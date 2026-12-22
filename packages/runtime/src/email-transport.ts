/**
 * This module holds the signals of the email channel. The mail server is an outside service with no HTTP, thus no
 * instrumentation of a fetch sees its calls.
 *
 * - Each send has a client span with the server and the port. A send that fails has the kind of the failure in `error.type`.
 * - Each send goes into the histogram `alerts.email.send.duration`. Its count is the rate, and `error.type` gives the errors.
 * - No signal holds an address, a subject, a text or a key.
 */
import { emailFailure, type EmailTransport, type SmtpConnection } from "@mark1russell7/alerts-channel-email";
import { metrics, SpanKind, SpanStatusCode, trace, type Attributes, type Meter, type Tracer } from "@opentelemetry/api";
import { SERVICE_NAME } from "./telemetry.ts";

/** The histogram of the time of each send to the mail server, in seconds. */
export const EMAIL_DURATION_METRIC = "alerts.email.send.duration";

/** The name of the span of each send to the mail server. */
export const EMAIL_SPAN = "smtp send";

/** The options of `tracedEmailTransport`. */
export interface EmailTelemetryOptions {
  /** The meter of the histogram. The default is the meter of the global provider at the call of `tracedEmailTransport`. */
  readonly meter?: Meter;
  /** The tracer of the span of each send. The default is the tracer `alerts-runtime` of the global tracer provider. */
  readonly tracer?: Tracer;
}

/** This function gives a transport with a span and a measure for each send. The answer and the error of `transport` do not change. */
export function tracedEmailTransport(connection: Pick<SmtpConnection, "host" | "port">, transport: EmailTransport, options: EmailTelemetryOptions = {}): EmailTransport {
  const durations = (options.meter ?? metrics.getMeter(SERVICE_NAME)).createHistogram(EMAIL_DURATION_METRIC, {
    unit: "s",
    description: "The duration of each send to the mail server.",
    advice: { explicitBucketBoundaries: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30] },
  });
  const tracer = options.tracer ?? trace.getTracer(SERVICE_NAME);
  const server: Attributes = { "server.address": connection.host, "server.port": connection.port };
  return (raw, call) =>
    tracer.startActiveSpan(EMAIL_SPAN, { kind: SpanKind.CLIENT, attributes: server }, async (span) => {
      const start = performance.now();
      let failed: string | undefined;
      try {
        const reply = await transport(raw, call);
        // A server that accepts no recipient refuses the email with no error.
        if (reply.accepted.length === 0) failed = "refused";
        return reply;
      } catch (error) {
        // The signals get the kind only: the text of a mail server can quote an address.
        failed = emailFailure(error).kind;
        throw error;
      } finally {
        const outcome: Attributes = failed === undefined ? {} : { "error.type": failed };
        if (failed !== undefined) span.setStatus({ code: SpanStatusCode.ERROR, message: failed });
        span.setAttributes(outcome);
        span.end();
        durations.record((performance.now() - start) / 1000, { ...server, ...outcome });
      }
    });
}
