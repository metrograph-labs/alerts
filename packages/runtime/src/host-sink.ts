/**
 * This module gives the floor of the free memory of the host from the metric store of the telemetry. The gauges of
 * `host-metrics.ts` go there with the export of the metrics. Thus the store of the readings does not keep the same series.
 *
 * - The runtime loads this module only with an address in `OTEL_METRIC_QUERY_URL` (`metricQueryOf`).
 * - The read uses the range query of the Prometheus HTTP API, as `@mark1russell7/otel-sink` serves it.
 * - One answer of that sink has at most 1,000 points for each series. Thus the read of 7 days has parts.
 * - The store must keep the metric points for 9 days or more. A shorter history gives no floor.
 */
import { observationId, type Duration, type Instant, type Reading } from "@mark1russell7/alerts";
import { withoutEndSlash } from "@mark1russell7/files/url-path";
import { errorMessage } from "@mark1russell7/text";
import { SpanStatusCode, trace, type Tracer } from "@opentelemetry/api";
import { send, statusLine, type Pace, type Transport } from "polite-crawler/api";
import { z } from "zod";
import { HOST_AVAILABLE_MEASURE, HOST_FLOOR_EVERY, HOST_FLOOR_HOLD, HOST_FLOOR_WINDOW, HOST_METRICS, HOST_SOURCE, hostMemoryFloor } from "./host-metrics.ts";
import { SERVICE_NAME } from "./telemetry.ts";

/** The time between two points of the read. The sink gives the newest point of the 5 minutes before each step. */
export const HOST_SINK_STEP: Duration = 5 * 60_000;

/** The most points of one part of the read. The sink makes the step larger above this count. */
export const HOST_SINK_POINTS = 1_000;

/** The time limit of one read of the floor, with all its parts. */
export const HOST_SINK_LIMIT: Duration = 30_000;

/** The name of the span of one read of the history. */
export const HOST_SINK_SPAN = "alerts.host.memory.history";

const answerSchema = z.object({
  status: z.literal("success"),
  data: z.object({ resultType: z.literal("matrix"), result: z.array(z.object({ values: z.array(z.tuple([z.number(), z.string()])) })) }),
});

/** The history of the free memory of one copy in the metric store. */
export interface HostSink {
  /** The address of the metric store, for example `http://127.0.0.1:4328`. The path of the query goes after it. */
  readonly address: string;
  /** The id of this copy: the attribute `alerts.copy` of its gauges. */
  readonly copy: string;
  readonly pace: Pace;
  readonly transport: Transport;
  readonly tracer?: Tracer;
}

/** This function gives the addresses of the parts of the read from `from` to `to`. Each part has at most `HOST_SINK_POINTS` points, and no point is in two parts. */
export function hostSinkQueries(address: string, copy: string, from: Instant, to: Instant): readonly string[] {
  // JSON.stringify makes the text of a label: a quote in the id cannot end the selector.
  const query = `{__name__=${JSON.stringify(HOST_METRICS.available)},alerts_copy=${JSON.stringify(copy)}}`;
  const urls: string[] = [];
  for (let start = from; start <= to; start += HOST_SINK_POINTS * HOST_SINK_STEP) {
    const end = Math.min(to, start + (HOST_SINK_POINTS - 1) * HOST_SINK_STEP);
    const search = new URLSearchParams({ query, start: String(start / 1000), end: String(end / 1000), step: String(HOST_SINK_STEP / 1000) });
    urls.push(`${withoutEndSlash(address)}/api/v1/query_range?${search.toString()}`);
  }
  return urls;
}

/**
 * This function reads the free memory of the copy that can teach the floor at the time `at`. It rejects when one part fails,
 * because a floor from a part of the history can be too high. The error has no address.
 */
export function hostSinkReadings(sink: HostSink, at: Instant, signal?: AbortSignal): Promise<Reading[]> {
  const { address, copy, pace, transport, tracer = trace.getTracer(SERVICE_NAME) } = sink;
  return tracer.startActiveSpan(HOST_SINK_SPAN, async (span) => {
    const what = "The read of the host memory from the metric store";
    try {
      const readings: Reading[] = [];
      for (const url of hostSinkQueries(address, copy, at - HOST_FLOOR_WINDOW, at - HOST_FLOOR_HOLD)) {
        const exchange = { method: "GET", url, headers: { accept: "application/json" }, body: null } as const;
        const { reply } = await send(pace, transport, { source: "the metric store", host: new URL(url).host, what, exchange }, signal);
        if (reply.status !== 200) throw new Error(`${what} gave ${statusLine(reply)}.`);
        const answer = answerSchema.safeParse(jsonOf(reply.body));
        if (!answer.success) throw new Error(`${what} gave an answer that is not a matrix.`);
        const observation = observationId({ source: HOST_SOURCE, contentType: "application/json", body: reply.body });
        for (const { values } of answer.data.data.result) {
          for (const [seconds, value] of values) readings.push({ source: HOST_SOURCE, measure: HOST_AVAILABLE_MEASURE, series: copy, at: seconds * 1000, value: Number(value), area: { type: "world" }, observation });
        }
      }
      span.setAttribute("alerts.host.memory.points", readings.length);
      return readings;
    } catch (error) {
      span.setAttribute("error.type", error instanceof Error ? error.name : "unknown");
      span.setStatus({ code: SpanStatusCode.ERROR, message: errorMessage(error) });
      throw error;
    } finally {
      span.end();
    }
  });
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The options of `hostSinkFloor`. */
export interface HostSinkFloorOptions {
  /** This function reads the history of the free memory at a time (`hostSinkReadings`). */
  readonly read: (at: Instant, signal: AbortSignal) => Promise<readonly Reading[]>;
  readonly now: () => Instant;
  /** The floor of the store of the readings. It holds while the metric store has fewer than 7 days of the history. */
  readonly fallback: () => number | undefined;
  /** The time between two reads. The default is `HOST_FLOOR_EVERY`. */
  readonly every?: Duration;
  /** This function gets a failed read. The last floor then holds until the next read. */
  readonly onError?: (error: unknown) => void;
}

/**
 * This function gives a function that gives the floor of the free memory of the host, or `undefined`. A caller does not wait:
 * the function gives the last floor, and it starts a read when that floor is older than `every`. Only one read runs at a time.
 */
export function hostSinkFloor(options: HostSinkFloorOptions): () => number | undefined {
  const every = options.every ?? HOST_FLOOR_EVERY;
  let floor: number | undefined;
  let readAt: Instant | undefined;
  let running = false;
  const refresh = async (at: Instant): Promise<void> => {
    running = true;
    readAt = at;
    try {
      floor = hostMemoryFloor(await options.read(at, AbortSignal.timeout(HOST_SINK_LIMIT)), at);
    } catch (error) {
      options.onError?.(error);
    } finally {
      running = false;
    }
  };
  return () => {
    const at = options.now();
    if (!running && (readAt === undefined || at < readAt || at - readAt >= every)) void refresh(at);
    return floor ?? options.fallback();
  };
}
