/**
 * This module keeps the measured times of the requests of each source, and gives the time limit of each request from them.
 * The times are in a window of values (`openValueWindow`): a small file in the private folder keeps them across starts.
 *
 * Each request goes into a histogram with its outcome, and a gauge has the limit in force. The attribute of the source is
 * the only label, and the count of the sources is small. No signal holds a URL.
 */
import { metrics, type Meter } from "@opentelemetry/api";
import type { Duration, Instant, SourceId } from "@mark1russell7/alerts";
import { liveRequestLimit, REQUEST_TIME_WINDOW, type MeasuredTime, type RequestLimits } from "@mark1russell7/alerts-fetch";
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

/** The histogram of the time of each request of a source, in seconds. */
export const REQUEST_DURATION_METRIC = "alerts.source.request.duration";

/** The gauge of the time limit in force of the requests of a source, in seconds. */
export const REQUEST_LIMIT_METRIC = "alerts.source.request.limit";

/** The attribute with the id of the source. */
export const REQUEST_SOURCE_ATTRIBUTE = "alerts.source";

/** The attribute with the outcome of a request: `answer`, or `timeout` for no answer in the limit. */
export const REQUEST_OUTCOME_ATTRIBUTE = "alerts.request.outcome";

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
  const durations = meter.createHistogram(REQUEST_DURATION_METRIC, {
    unit: "s",
    description: "The time of each request of a source, to its answer or to its time limit.",
    advice: { explicitBucketBoundaries: [0.1, 0.25, 0.5, 1, 2.5, 5, 7.5, 10, 15, 20, 30, 45, 60] },
  });
  const limits = meter.createGauge(REQUEST_LIMIT_METRIC, { unit: "s", description: "The time limit in force of the requests of a source." });
  const most = options.fetchLimit - REQUEST_LIMIT_RESERVE;
  return {
    limit: (source, hand) => {
      const limit = liveRequestLimit(store.times(source), hand, { most });
      limits.record(limit / 1000, { [REQUEST_SOURCE_ATTRIBUTE]: source });
      return limit;
    },
    note: (source, { ms, answered }) => {
      store.note(source, answered ? ms : null, options.now());
      durations.record(ms / 1000, { [REQUEST_SOURCE_ATTRIBUTE]: source, [REQUEST_OUTCOME_ATTRIBUTE]: answered ? "answer" : "timeout" });
    },
  };
}
