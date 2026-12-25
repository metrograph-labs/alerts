/**
 * This module holds the signals of a call of a procedure of the runtime. Each call has one span, one log record in the trace
 * of the span and one entry of the histogram `rpc.server.call.duration`. The names are the names of the semantic conventions
 * of OpenTelemetry. A call that fails gets the name of its error only, because the message of an error can quote a value.
 */
import { logs, metrics, SeverityNumber, SpanKind, SpanStatusCode, trace, type Attributes, type Logger, type Meter, type Tracer } from "@opentelemetry/api";
import { SERVICE_NAME } from "./telemetry.ts";

/** The histogram of the calls of the procedures, with the name of the semantic conventions of OpenTelemetry. */
export const CALL_DURATION_METRIC = "rpc.server.call.duration";

/** The sources of the signals. Each default is the global provider at the call of `procedureSignals`. */
export interface SignalSources {
  readonly meter?: Meter;
  readonly tracer?: Tracer;
  readonly logger?: Logger;
}

/** What a call tells to its signals. */
export interface CallSignals {
  readonly severity: "INFO" | "WARN";
  readonly body: string;
  /** The attributes of the span, the log record and the histogram. Each one has few values, for example an outcome. */
  readonly counted: Attributes;
  /** The attributes of the span and the log record only, for example an id or a count. */
  readonly named?: Attributes;
}

/**
 * This function gives the signals of the procedure `key`. The function that it gives does one call: the work gives the
 * answer and what the signals tell. An error of the work goes to the caller after its signals, and its log record has the text `failed`.
 */
export function procedureSignals(key: string, failed: string, sources: SignalSources = {}): <T>(work: () => readonly [answer: T, signals: CallSignals]) => T {
  const calls = (sources.meter ?? metrics.getMeter(SERVICE_NAME)).createHistogram(CALL_DURATION_METRIC, {
    unit: "s",
    description: "The duration of each call of the procedure.",
    advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10] },
  });
  const tracer = sources.tracer ?? trace.getTracer(SERVICE_NAME);
  const logger = sources.logger ?? logs.getLogger(SERVICE_NAME);
  const emit = (severity: "INFO" | "WARN" | "ERROR", body: string, attributes: Attributes): void => {
    logger.emit({ eventName: key, severityNumber: SeverityNumber[severity], severityText: severity, body, attributes: { ...attributes } });
  };
  return <T>(work: () => readonly [answer: T, signals: CallSignals]): T =>
    tracer.startActiveSpan(key, { kind: SpanKind.SERVER, attributes: { "rpc.method": key } }, (span): T => {
      const began = performance.now();
      let counted: Attributes = {};
      let named: Attributes = {};
      try {
        const [answer, signals] = work();
        counted = signals.counted;
        named = signals.named ?? {};
        emit(signals.severity, signals.body, { ...counted, ...named });
        return answer;
      } catch (error) {
        const name = error instanceof Error ? error.name : typeof error;
        counted = { "error.type": name };
        span.setStatus({ code: SpanStatusCode.ERROR, message: name });
        emit("ERROR", failed, counted);
        throw error;
      } finally {
        span.setAttributes({ ...counted, ...named });
        span.end();
        calls.record((performance.now() - began) / 1000, { "rpc.method": key, ...counted });
      }
    });
}
