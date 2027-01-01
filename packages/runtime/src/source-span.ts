/**
 * This module holds the span and the histogram of one fetch of a source. The runtime is the one place that calls the fetch
 * of a source, thus each source has them and no source makes them. The client spans of the requests are children of the span.
 *
 * The signals have the id of the source and the outcome. They hold no message of a failure, because a message can quote a
 * value. The time of a fetch includes the waits of the pace, and the histogram of `request-times.ts` has only the requests.
 * Without a registered provider, the span and the histogram do nothing.
 */
import type { FetchOutcome, SourceId } from "@mark1russell7/alerts";
import { metrics, SpanKind, SpanStatusCode, trace, type Meter, type Tracer } from "@opentelemetry/api";
import { REQUEST_SOURCE_ATTRIBUTE } from "./request-times.ts";
import { SERVICE_NAME } from "./telemetry.ts";

/** The name of the span of one fetch of a source. */
export const SOURCE_FETCH_SPAN = "alerts.source.fetch";

/** The histogram of the time of each fetch of a source, in seconds. Its count for each outcome gives the rate and the errors. */
export const SOURCE_FETCH_METRIC = "alerts.source.fetch.duration";

/** The attribute with the outcome of a fetch: `read`, `stopped`, or the kind of the failure. */
export const SOURCE_FETCH_OUTCOME_ATTRIBUTE = "alerts.source.fetch.outcome";

/** The attribute with the count of the observations of a fetch that passed. */
export const SOURCE_FETCH_OBSERVATIONS_ATTRIBUTE = "alerts.source.fetch.observations";

/** This function does one fetch of a source with its signals. The value `stopped` tells if the runtime stopped in the fetch. */
export type SignalledFetch = (source: SourceId, work: () => Promise<FetchOutcome>, stopped: () => boolean) => Promise<FetchOutcome>;

/** The tracer and the meter of the signals. The defaults are those of the global providers. */
export interface FetchSignalOptions {
  readonly tracer?: Tracer;
  readonly meter?: Meter;
}

/**
 * This function gives the function that does each fetch in its span and records its time. A failure sets the status of the
 * span to error, with the kind of the failure. A failure after the stop of the runtime is the stop, not a fault of the
 * source: its span has no error.
 */
export function fetchSignals(options: FetchSignalOptions = {}): SignalledFetch {
  const tracer = options.tracer ?? trace.getTracer(SERVICE_NAME);
  const durations = (options.meter ?? metrics.getMeter(SERVICE_NAME)).createHistogram(SOURCE_FETCH_METRIC, {
    unit: "s",
    description: "The time of each fetch of a source, with the waits of its pace.",
    advice: { explicitBucketBoundaries: [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60, 120, 300] },
  });
  return (source, work, stopped) =>
    tracer.startActiveSpan(SOURCE_FETCH_SPAN, { kind: SpanKind.INTERNAL, attributes: { [REQUEST_SOURCE_ATTRIBUTE]: source } }, async (span) => {
      const start = performance.now();
      try {
        const outcome = await work();
        const name = outcome.ok ? "read" : stopped() ? "stopped" : outcome.failure.kind;
        span.setAttribute(SOURCE_FETCH_OUTCOME_ATTRIBUTE, name);
        if (outcome.ok) {
          span.setAttribute(SOURCE_FETCH_OBSERVATIONS_ATTRIBUTE, outcome.observations.length);
        } else if (name !== "stopped") {
          span.setAttribute("error.type", name);
          span.setStatus({ code: SpanStatusCode.ERROR, message: name });
        }
        durations.record((performance.now() - start) / 1000, { [REQUEST_SOURCE_ATTRIBUTE]: source, [SOURCE_FETCH_OUTCOME_ATTRIBUTE]: name });
        return outcome;
      } finally {
        span.end();
      }
    });
}
