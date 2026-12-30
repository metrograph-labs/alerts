/**
 * This module holds the span of one fetch of a source. The runtime is the one place that calls the fetch of a source, thus
 * each source has the span and no source makes it. The client spans of the requests of a fetch are its children.
 *
 * The span has the id of the source, the outcome and the count of the observations. It holds no message of a failure: a
 * message can quote a value. Without a registered tracer provider, the span does nothing.
 */
import type { FetchOutcome, SourceId } from "@mark1russell7/alerts";
import { SpanKind, SpanStatusCode, trace, type Tracer } from "@opentelemetry/api";
import { REQUEST_SOURCE_ATTRIBUTE } from "./request-times.ts";
import { SERVICE_NAME } from "./telemetry.ts";

/** The name of the span of one fetch of a source. */
export const SOURCE_FETCH_SPAN = "alerts.source.fetch";

/** The attribute with the outcome of a fetch: `read`, `stopped`, or the kind of the failure. */
export const SOURCE_FETCH_OUTCOME_ATTRIBUTE = "alerts.source.fetch.outcome";

/** The attribute with the count of the observations of a fetch that passed. */
export const SOURCE_FETCH_OBSERVATIONS_ATTRIBUTE = "alerts.source.fetch.observations";

/**
 * This function does one fetch in its span, and ends the span. A failure sets the status of the span to error, with the kind
 * of the failure. A failure after the stop of the runtime is the stop, not a fault of the source: its span has no error.
 */
export function fetchInSpan(source: SourceId, work: () => Promise<FetchOutcome>, stopped: () => boolean, tracer: Tracer = trace.getTracer(SERVICE_NAME)): Promise<FetchOutcome> {
  return tracer.startActiveSpan(SOURCE_FETCH_SPAN, { kind: SpanKind.INTERNAL, attributes: { [REQUEST_SOURCE_ATTRIBUTE]: source } }, async (span) => {
    try {
      const outcome = await work();
      if (outcome.ok) {
        span.setAttributes({ [SOURCE_FETCH_OUTCOME_ATTRIBUTE]: "read", [SOURCE_FETCH_OBSERVATIONS_ATTRIBUTE]: outcome.observations.length });
      } else if (stopped()) {
        span.setAttribute(SOURCE_FETCH_OUTCOME_ATTRIBUTE, "stopped");
      } else {
        const { kind } = outcome.failure;
        span.setAttributes({ [SOURCE_FETCH_OUTCOME_ATTRIBUTE]: kind, "error.type": kind });
        span.setStatus({ code: SpanStatusCode.ERROR, message: kind });
      }
      return outcome;
    } finally {
      span.end();
    }
  });
}
