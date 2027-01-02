/**
 * This module keeps the measured times of the requests of each source, and gives the time limit of each request from them.
 * The times are in a window of values (`openValueWindow`): a small file in the private folder keeps them across starts.
 *
 * It also gives the signals of the requests (`requestSignals`). Each request goes into a counter and two histograms with its
 * outcome: its time and its wait. A gauge has the limit in force. The labels are the source, the outcome and two flags, and the
 * count of the sources is small. No signal holds a URL.
 */
import { logs, metrics, SeverityNumber, type Logger, type Meter } from "@opentelemetry/api";
import type { Duration, Instant, SourceId } from "@mark1russell7/alerts";
import { liveRequestLimit, REQUEST_TIME_WINDOW, type MeasuredTime, type RequestLimits, type RequestObserver } from "@mark1russell7/alerts-fetch";
import { errorMessage } from "@mark1russell7/text";
import { z } from "zod";
import { SERVICE_NAME } from "./telemetry.ts";
import { openValueWindow, type ValueWindowOptions } from "./value-window.ts";

/** The name of the file of the request times in the private folder. */
export const REQUEST_TIMES_FILE = "request-times.json";

/** The format of the file of the request times. A time is a count of milliseconds, or `null` for a request with no answer. */
export const REQUEST_TIMES_FORMAT = "alerts-request-times/1";

/** The time that a fetch keeps for its work after the longest measured limit of a request. */
export const REQUEST_LIMIT_RESERVE: Duration = 5000;

/**
 * The time limit of the transport of the sources. It is above the longest limit of a source, the 60 s of the read of the
 * transit catalog. Thus each request ends at its own limit, and no limit of the transport cuts it before.
 */
export const SOURCE_TRANSPORT_LIMIT: Duration = 65_000;

/** The counter of the requests of the sources: each one that ended, also one that did not go to its server. */
export const REQUEST_COUNT_METRIC = "alerts.source.requests";

/** The histogram of the time of each request that went to its server, in seconds. */
export const REQUEST_DURATION_METRIC = "alerts.source.request.duration";

/** The histogram of the wait of each request before its send or its end, in seconds: the pace and the rest of its host. */
export const REQUEST_WAIT_METRIC = "alerts.source.request.wait";

/** The name of the log record of a fault in a function of the requests. */
export const REQUEST_FAULT_EVENT = "alerts.source.request.fault";

/** The gauge of the time limit in force of the requests of a source, in seconds. */
export const REQUEST_LIMIT_METRIC = "alerts.source.request.limit";

/** The attribute with the id of the source. */
export const REQUEST_SOURCE_ATTRIBUTE = "alerts.source";

/** The attribute with the outcome of a request: `ok`, `aborted`, or the kind of its failure, for example `timeout`. */
export const REQUEST_OUTCOME_ATTRIBUTE = "alerts.request.outcome";

/** The attribute that tells if the request went to its server. A request of a host that rests does not. */
export const REQUEST_SENT_ATTRIBUTE = "alerts.request.sent";

/** The attribute that tells if the fetch can pass without the request. */
export const REQUEST_OPTIONAL_ATTRIBUTE = "alerts.request.optional";

/** The limits of the buckets of a time of a request, in seconds. */
const SECONDS: readonly number[] = [0.1, 0.25, 0.5, 1, 2.5, 5, 7.5, 10, 15, 20, 30, 45, 60];

/** The measured times of the requests of each source. */
export interface RequestTimes {
  /** This function gives the times of one source, the oldest first. */
  readonly times: (source: SourceId) => readonly MeasuredTime[];
  /** This function adds the time of one request. Past the window, the oldest time goes out. */
  readonly note: (source: SourceId, time: MeasuredTime, at: Instant) => void;
  /** This function writes the file when it has new times. */
  readonly close: () => void;
}

/**
 * This function opens the request times of the file at `path`. A file that is not there gives no times. A broken file gives
 * no times, and the next write replaces it. Without a path, the store keeps the times in memory only.
 */
export function openRequestTimes(path: string | undefined, options: ValueWindowOptions = {}): RequestTimes {
  const { values, note, close } = openValueWindow<MeasuredTime>(path, { file: REQUEST_TIMES_FILE, format: REQUEST_TIMES_FORMAT, field: "times", value: z.number().nonnegative().nullable(), window: REQUEST_TIME_WINDOW }, options);
  return { times: values, note, close };
}

/** The options of `measuredLimits`. */
export interface MeasuredLimitOptions {
  /** The time of the wall clock, for the save of the file. */
  readonly now: () => Instant;
  /**
   * The time limit of a full fetch. A measured limit ends `REQUEST_LIMIT_RESERVE` before it. Thus the request ends with
   * its own failure, and the abort of the fetch does not lose the measured time.
   */
  readonly fetchLimit: Duration;
  /** The meter of the metrics. The default is the meter of the global provider at the call of `measuredLimits`. */
  readonly meter?: Meter | undefined;
}

/** This function gives the limits of the requests from the store of the measured times (`liveRequestLimit`). */
export function measuredLimits(store: RequestTimes, options: MeasuredLimitOptions): RequestLimits {
  const meter = options.meter ?? metrics.getMeter(SERVICE_NAME);
  const limits = meter.createGauge(REQUEST_LIMIT_METRIC, { unit: "s", description: "The time limit in force of the requests of a source." });
  const most = options.fetchLimit - REQUEST_LIMIT_RESERVE;
  return {
    limit: (source, hand) => {
      const limit = liveRequestLimit(store.times(source), hand, { most });
      limits.record(limit / 1000, { [REQUEST_SOURCE_ATTRIBUTE]: source });
      return limit;
    },
    note: (source, { ms, answered }) => store.note(source, answered ? ms : null, options.now()),
  };
}

/** The sources of the signals of the requests. Each default is the global provider at the call of `requestSignals`. */
export interface RequestSignalSources {
  readonly meter?: Meter | undefined;
  readonly logger?: Logger | undefined;
}

/**
 * This function gives the observer of the requests of all sources. Each end of a request goes into the counter and the
 * histogram of the wait. A request that went to its server also goes into the histogram of the time. A fault in a function of the requests is one log record.
 */
export function requestSignals(sources: RequestSignalSources = {}): RequestObserver {
  const meter = sources.meter ?? metrics.getMeter(SERVICE_NAME);
  const logger = sources.logger ?? logs.getLogger(SERVICE_NAME);
  const advice = { explicitBucketBoundaries: [...SECONDS] };
  const count = meter.createCounter(REQUEST_COUNT_METRIC, { unit: "{request}", description: "The requests of a source that ended, by outcome." });
  const durations = meter.createHistogram(REQUEST_DURATION_METRIC, { unit: "s", description: "The time of each request of a source that went to its server.", advice });
  const waits = meter.createHistogram(REQUEST_WAIT_METRIC, { unit: "s", description: "The wait of each request of a source for the pace and the rest of its host.", advice });
  return {
    onRequest: ({ source, kind, sent, ms, waitedMs, optional }) => {
      const outcome = { [REQUEST_SOURCE_ATTRIBUTE]: source, [REQUEST_OUTCOME_ATTRIBUTE]: kind };
      count.add(1, { ...outcome, [REQUEST_SENT_ATTRIBUTE]: sent, [REQUEST_OPTIONAL_ATTRIBUTE]: optional });
      waits.record(waitedMs / 1000, outcome);
      if (sent) durations.record(ms / 1000, outcome);
    },
    onFault: ({ source, at, error }) => {
      logger.emit({
        eventName: REQUEST_FAULT_EVENT,
        severityNumber: SeverityNumber.WARN,
        severityText: "WARN",
        body: `The function ${at} of the requests of ${source} threw, and the requests go on without it: ${errorMessage(error)}`,
        attributes: { [REQUEST_SOURCE_ATTRIBUTE]: source, "code.function.name": at },
        // The SDK writes the type, the message and the stack of the error as the attributes `exception.*`.
        exception: error,
      });
    },
  };
}
