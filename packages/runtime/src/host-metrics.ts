/**
 * This module holds the metrics of the memory of the host of this copy (AL-312). The memory status file holds only the
 * last write. These metrics give the history of the free memory and of the swap. A later step sets the floor from the
 * measured base and spread.
 *
 * - The gauges are on a meter of a meter provider of this module. The provider is not the global provider, and it
 *   sends nothing.
 * - The values come from the read of `/proc` of each write of the memory status file (the hook `onHost`).
 * - A `PullMetricReader` of `@mark1russell7/otel-ts/pull` collects the gauges after each write.
 * - The function `hostReadings` maps each metric reading to an indicator reading. The store of the readings keeps them.
 * - A host with no `/proc` gives no value to the gauges, thus no reading.
 */
import { observationId, type Instant, type Reading, type SourceId } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader, type MetricReading } from "@mark1russell7/otel-ts/pull";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import type { HostMemory } from "./memory-status.ts";

/**
 * The source of the readings of the memory of the host. The runtime gives these readings itself. No descriptor declares
 * the source, thus its series give no signal to the reads of the indicators.
 */
export const HOST_SOURCE = "host" as SourceId;

/** The names of the gauges of the memory of the host. */
export const HOST_METRICS = {
  available: "alerts.host.memory.available",
  swapIn: "alerts.host.swap.in.rate",
  swapOut: "alerts.host.swap.out.rate",
} as const;

/**
 * The measure of the reading of each gauge. The unit is part of each id.
 *
 * - `memory-available-bytes` is the field `MemAvailable` of `/proc/meminfo` in bytes.
 * - `swap-in-pages-per-s` and `swap-out-pages-per-s` are the pages of swap in and of swap out in each second since the last write.
 */
export const HOST_MEASURES: Readonly<Record<string, string>> = {
  [HOST_METRICS.available]: "memory-available-bytes",
  [HOST_METRICS.swapIn]: "swap-in-pages-per-s",
  [HOST_METRICS.swapOut]: "swap-out-pages-per-s",
};

/**
 * This function maps the metric readings of one collection to the indicator readings of the copy `copy`. The series of
 * each reading is the name of the copy. The readings of one collection have one observation. A metric with no measure in
 * `HOST_MEASURES`, a time that does not parse or a value that is not finite gives no reading.
 */
export function hostReadings(metrics: readonly MetricReading[], copy: string): Reading[] {
  const given = metrics.flatMap((metric) => {
    const measure = HOST_MEASURES[metric.series];
    const at = Date.parse(metric.at);
    return measure === undefined || !Number.isFinite(at) || !Number.isFinite(metric.value) ? [] : [{ measure, at, value: metric.value }];
  });
  if (given.length === 0) return [];
  const observation = observationId({ source: HOST_SOURCE, contentType: "application/json", body: JSON.stringify({ copy, given }) });
  return given.map(({ measure, at, value }) => ({ source: HOST_SOURCE, measure, series: copy, at, value, area: { type: "world" }, observation }));
}

/** The gauges of the memory of the host, with their reader. */
export interface HostMetrics {
  /** This function gives the memory of the host of one write of the memory status file, and the time of the write. */
  note(host: HostMemory, at: Instant): void;
  /**
   * This function collects the gauges at the time of the last note, and gives the indicator readings. With no note after
   * the last collection, the function gives no reading. Thus an old value does not go to the store again.
   */
  collect(): Promise<Reading[]>;
}

/**
 * This function makes the gauges of the memory of the host of the copy `copy` on a meter provider with a pull reader.
 * A rate of swap needs two notes. Thus the first note gives no rate.
 */
export function hostMetrics(copy: string): HostMetrics {
  const reader = new PullMetricReader();
  const meter = new MeterProvider({ readers: [reader] }).getMeter("alerts-runtime-host");
  const available = meter.createObservableGauge(HOST_METRICS.available, { unit: "By", description: "The field MemAvailable of the host." });
  const swapIn = meter.createObservableGauge(HOST_METRICS.swapIn, { unit: "{page}/s", description: "The pages of swap in of each second since the last write." });
  const swapOut = meter.createObservableGauge(HOST_METRICS.swapOut, { unit: "{page}/s", description: "The pages of swap out of each second since the last write." });
  let last: { readonly host: HostMemory; readonly at: Instant; readonly seconds?: number } | undefined;
  let fresh = false;
  meter.addBatchObservableCallback(
    (result) => {
      if (last === undefined) return;
      const { host, seconds } = last;
      if (host.MemAvailable !== undefined) result.observe(available, host.MemAvailable);
      if (seconds === undefined) return;
      if (host.swapInPages !== undefined) result.observe(swapIn, host.swapInPages / seconds);
      if (host.swapOutPages !== undefined) result.observe(swapOut, host.swapOutPages / seconds);
    },
    [available, swapIn, swapOut],
  );
  return {
    note(host, at) {
      const seconds = last === undefined || at <= last.at ? undefined : (at - last.at) / 1000;
      last = { host, at, ...(seconds === undefined ? {} : { seconds }) };
      fresh = true;
    },
    async collect() {
      if (!fresh || last === undefined) return [];
      fresh = false;
      const { readings } = await collectReadings(reader, last.at);
      return hostReadings(readings, copy);
    },
  };
}
