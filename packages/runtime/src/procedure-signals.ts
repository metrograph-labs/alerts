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

/** The work of one call: its answer, and what the call tells to its signals. */
export type CallResult<T> = readonly [answer: T, signals: CallSignals];

// The end of the signals of one call. A call ends with one of the two functions.
interface CallEnd {
  readonly passed: (signals: CallSignals) => void;
  readonly threw: (error: unknown) => void;
}

// The signals of the procedure `key`. The work gets the end of its call and runs in the span. An error has the text `failed`.
function callsOf(key: string, failed: string, sources: SignalSources): <R>(work: (end: CallEnd) => R) => R {
  const calls = (sources.meter ?? metrics.getMeter(SERVICE_NAME)).createHistogram(CALL_DURATION_METRIC, {
    unit: "s",
    description: "The duration of each call of the procedure.",
    advice: { explicitBucketBoundaries: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10] },
  });
  const tracer = sources.tracer ?? trace.getTracer(SERVICE_NAME);
  const logger = sources.logger ?? logs.getLogger(SERVICE_NAME);
  return (work) =>
    tracer.startActiveSpan(key, { kind: SpanKind.SERVER, attributes: { "rpc.method": key } }, (span) => {
      const began = performance.now();
      const end = (severity: "INFO" | "WARN" | "ERROR", body: string, counted: Attributes, named: Attributes = {}): void => {
        const attributes = { ...counted, ...named };
        logger.emit({ eventName: key, severityNumber: SeverityNumber[severity], severityText: severity, body, attributes });
        span.setAttributes(attributes);
        span.end();
        calls.record((performance.now() - began) / 1000, { "rpc.method": key, ...counted });
      };
      return work({
        passed: ({ severity, body, counted, named }) => {
          end(severity, body, counted, named);
        },
        threw: (error) => {
          const name = error instanceof Error ? error.name : typeof error;
          span.setStatus({ code: SpanStatusCode.ERROR, message: name });
          end("ERROR", failed, { "error.type": name });
        },
      });
    });
}

/**
 * This function gives the signals of the procedure `key`. The function that it gives does one call: the work gives the
 * answer and what the signals tell. An error of the work goes to the caller after its signals, and its log record has the text `failed`.
 */
export function procedureSignals(key: string, failed: string, sources: SignalSources = {}): <T>(work: () => CallResult<T>) => T {
  const call = callsOf(key, failed, sources);
  return <T>(work: () => CallResult<T>): T =>
    call((end) => {
      let result: CallResult<T>;
      try {
        result = work();
      } catch (error) {
        end.threw(error);
        throw error;
      }
      end.passed(result[1]);
      return result[0];
    });
}

/**
 * This function gives the signals of a procedure whose work is asynchronous, for example the load of a module at the first call.
 * The rules are the rules of `procedureSignals`. The span and the time of a call end when its promise ends.
 */
export function asyncProcedureSignals(key: string, failed: string, sources: SignalSources = {}): <T>(work: () => Promise<CallResult<T>>) => Promise<T> {
  const call = callsOf(key, failed, sources);
  return <T>(work: () => Promise<CallResult<T>>): Promise<T> =>
    call(async (end) => {
      let result: CallResult<T>;
      try {
        result = await work();
      } catch (error) {
        end.threw(error);
        throw error;
      }
      end.passed(result[1]);
      return result[0];
    });
}
