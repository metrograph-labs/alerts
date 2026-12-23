/**
 * This module holds the metrics of the memory of the host of this copy (AL-312). The memory status file holds only the
 * last write. These metrics give the history of the free memory and of the swap. A later step sets the floor from the
 * measured base and spread.
 *
 * - The gauges are on a meter of a meter provider of this module. The provider is not the global provider, and it
 *   sends nothing.
 * - The same gauges are also on the global meter provider. With the export of the metrics (`runtimeExport`), they go to the
 *   sink of the telemetry. Without the export, they cost nothing.
 * - With an address of that sink (`metricQueryOf`), the store of the readings does not get the series (`keepHostHistory`).
 *   Then the floor comes from the sink (`host-sink.ts`).
 * - The values come from the read of `/proc` of each write of the memory status file (the hook `onHost`).
 * - A `PullMetricReader` of `@mark1russell7/otel-ts/pull` collects the gauges after each write.
 * - The function `hostReadings` maps each metric reading to an indicator reading. The store of the readings keeps them.
 * - A host with no `/proc` gives no value to the gauges, thus no reading.
 * - The function `hostMemoryFloor` gives the floor of the free memory from the series of the copy. The answer of the
 *   exchange tells the floor and the last free memory to the other copies.
 */
import { observationId, type Duration, type Instant, type Reading, type SourceId } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader, type MetricReading } from "@mark1russell7/otel-ts/pull";
import { noiseFloor, quantile } from "@mark1russell7/rigor-statistics";
import { metrics, type Attributes, type Meter } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import type { HostMemory } from "./memory-status.ts";
import type { ReadingStore } from "./readings.ts";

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

/** The measure of the free memory of the host: the field `MemAvailable` in bytes. */
export const HOST_AVAILABLE_MEASURE = "memory-available-bytes";

/**
 * The measure of the reading of each gauge. The unit is part of each id.
 *
 * - `memory-available-bytes` is the field `MemAvailable` of `/proc/meminfo` in bytes.
 * - `swap-in-pages-per-s` and `swap-out-pages-per-s` are the pages of swap in and of swap out in each second since the last write.
 */
export const HOST_MEASURES: Readonly<Record<string, string>> = {
  [HOST_METRICS.available]: HOST_AVAILABLE_MEASURE,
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
  /** This function gives the memory of the host of the last note, and the time of the note. With no note, it gives `undefined`. */
  last(): { readonly host: HostMemory; readonly at: Instant } | undefined;
}

/** The attribute of the gauges of the export with the id of the copy. Two copies can send their gauges to one sink. */
export const HOST_COPY_ATTRIBUTE = "alerts.copy";

/**
 * This function puts the readings of the last note into the store of the readings. With `sink`, the export keeps the history of
 * the host, thus the store gets nothing.
 */
export async function keepHostHistory(host: Pick<HostMetrics, "collect">, store: Pick<ReadingStore, "add">, sink: boolean): Promise<void> {
  if (sink) return;
  const added = await host.collect();
  if (added.length > 0) store.add(added);
}

/**
 * This function makes the gauges of the memory of the host of the copy `copy` on a meter provider with a pull reader.
 * A rate of swap needs two notes. Thus the first note gives no rate.
 *
 * The same gauges are on `shared`, the meter of the export. The default is the meter of the global provider. Its points
 * have the time of the export, and they hold the last note until the next one. They have the attribute `HOST_COPY_ATTRIBUTE`.
 */
export function hostMetrics(copy: string, shared: Meter = metrics.getMeter(HOST_METER)): HostMetrics {
  const reader = new PullMetricReader();
  let last: HostNote | undefined;
  let fresh = false;
  hostGauges(new MeterProvider({ readers: [reader] }).getMeter(HOST_METER), () => last);
  hostGauges(shared, () => last, { [HOST_COPY_ATTRIBUTE]: copy });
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
    last: () => (last === undefined ? undefined : { host: last.host, at: last.at }),
  };
}

/** The name of the meter of the gauges of the host. */
const HOST_METER = "alerts-runtime-host";

// The memory of the host of one write, its time, and the seconds since the write before it.
interface HostNote {
  readonly host: HostMemory;
  readonly at: Instant;
  readonly seconds?: number;
}

// The three gauges on one meter. Each collection of the meter reads the last note.
function hostGauges(meter: Meter, note: () => HostNote | undefined, attributes: Attributes = {}): void {
  const available = meter.createObservableGauge(HOST_METRICS.available, { unit: "By", description: "The field MemAvailable of the host." });
  const swapIn = meter.createObservableGauge(HOST_METRICS.swapIn, { unit: "{page}/s", description: "The pages of swap in of each second since the last write." });
  const swapOut = meter.createObservableGauge(HOST_METRICS.swapOut, { unit: "{page}/s", description: "The pages of swap out of each second since the last write." });
  meter.addBatchObservableCallback(
    (result) => {
      const last = note();
      if (last === undefined) return;
      const { host, seconds } = last;
      if (host.MemAvailable !== undefined) result.observe(available, host.MemAvailable, attributes);
      if (seconds === undefined) return;
      if (host.swapInPages !== undefined) result.observe(swapIn, host.swapInPages / seconds, attributes);
      if (host.swapOutPages !== undefined) result.observe(swapOut, host.swapOutPages / seconds, attributes);
    },
    [available, swapIn, swapOut],
  );
}

/** The shortest history of the free memory that gives a floor: 7 days. A shorter history does not hold the weekly jobs of the host. */
export const HOST_FLOOR_SPAN: Duration = 7 * 86_400_000;

/**
 * The time before a reading can teach the floor: one day. A low memory that lasts gives low readings, and these readings
 * must not lower the floor while the warning is open. A new normal level of the host teaches the floor after this time.
 */
export const HOST_FLOOR_HOLD: Duration = 86_400_000;

/** The history that the floor reads before its time: `HOST_FLOOR_SPAN` and `HOST_FLOOR_HOLD`. */
export const HOST_FLOOR_WINDOW: Duration = HOST_FLOOR_SPAN + HOST_FLOOR_HOLD;

/** The fewest readings of the free memory that give a floor. A write each minute gives this count in less than one day. */
export const HOST_FLOOR_POINTS = 1_000;

/** The quantile of the free memory that is the base of the floor. */
export const HOST_FLOOR_QUANTILE = 0.01;

/** The time between two calculations of the floor: one hour. */
export const HOST_FLOOR_EVERY: Duration = 3_600_000;

/**
 * This function gives the floor of the free memory of the host in bytes at the time `at`. The floor comes from the
 * readings of the measure `memory-available-bytes` of one copy in `HOST_FLOOR_WINDOW` before `at`, without the readings of the last `HOST_FLOOR_HOLD`.
 *
 * - The floor is the `HOST_FLOOR_QUANTILE` quantile of the values minus their noise floor (2 standard deviations), and 0 or more.
 * - With fewer than `HOST_FLOOR_POINTS` values, or with no value `HOST_FLOOR_SPAN` or more before `at`, the function gives `undefined`.
 * - A reading of another measure, a reading after `at` and a value that is not a finite number of 0 or more give nothing.
 */
export function hostMemoryFloor(readings: readonly Reading[], at: Instant): number | undefined {
  const values: number[] = [];
  let oldest = Infinity;
  for (const reading of readings) {
    if (reading.measure !== HOST_AVAILABLE_MEASURE || reading.at > at - HOST_FLOOR_HOLD || reading.at < at - HOST_FLOOR_WINDOW) continue;
    if (!(Number.isFinite(reading.value) && reading.value >= 0)) continue;
    values.push(reading.value);
    oldest = Math.min(oldest, reading.at);
  }
  if (values.length < HOST_FLOOR_POINTS || oldest > at - HOST_FLOOR_SPAN) return undefined;
  return Math.max(0, quantile(values, HOST_FLOOR_QUANTILE) - noiseFloor(values));
}

/** The options of `hostFloorCache`. */
export interface HostFloorOptions {
  /** The store of the readings. */
  readonly store: Pick<ReadingStore, "series">;
  /** The id of this copy: the series of its readings. */
  readonly copy: string;
  /** The clock of the times of the readings. */
  readonly now: () => Instant;
  /** The time between two calculations. The default is `HOST_FLOOR_EVERY`. */
  readonly every?: Duration;
  /** This function gets a failed read of the store. The cache then keeps its last floor until the next calculation. */
  readonly onError?: (error: unknown) => void;
}

/**
 * This function gives a function that gives the floor of the free memory of the host of the copy, or `undefined`. It
 * calculates the floor at its first use, and again only after `every`. A step of the clock back also starts a calculation.
 */
export function hostFloorCache(options: HostFloorOptions): () => number | undefined {
  const every = options.every ?? HOST_FLOOR_EVERY;
  const ref = { source: HOST_SOURCE, measure: HOST_AVAILABLE_MEASURE, series: options.copy };
  let kept: { readonly at: Instant; readonly floor: number | undefined } | undefined;
  return () => {
    const at = options.now();
    if (kept !== undefined && at >= kept.at && at - kept.at < every) return kept.floor;
    let floor = kept?.floor;
    try {
      floor = hostMemoryFloor(options.store.series(ref, at - HOST_FLOOR_WINDOW), at);
    } catch (error) {
      options.onError?.(error);
    }
    kept = { at, floor };
    return floor;
  };
}
