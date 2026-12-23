import { checkWith, readingSchema, type ObservationId, type Reading } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { noiseFloor, quantile } from "@mark1russell7/rigor-statistics";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { describe, expect, it } from "vitest";
import { blockTally } from "./block-watch.ts";
import {
  HOST_AVAILABLE_MEASURE,
  HOST_FLOOR_EVERY,
  HOST_FLOOR_HOLD,
  HOST_FLOOR_POINTS,
  HOST_FLOOR_QUANTILE,
  HOST_FLOOR_SPAN,
  HOST_FLOOR_WINDOW,
  HOST_MEASURES,
  HOST_METRICS,
  HOST_SOURCE,
  hostFloorCache,
  hostMemoryFloor,
  hostMetrics,
  hostReadings,
  keepHostHistory,
} from "./host-metrics.ts";
import { MEMINFO_PATH, memoryStatusReader, VMSTAT_PATH } from "./memory-status.ts";
import { READING_RETENTION } from "./readings.ts";

const KIB = 1024;
const AT = Date.UTC(2026, 10, 30, 12);
const ISO = new Date(AT).toISOString();
const CHILD = { rss: 1, heapUsed: 1, heapTotal: 1, external: 1, arrayBuffers: 1 };

// Made-up round numbers. They are not the memory of a real host.
const meminfo = (available: number): string => ["MemTotal:        1000000 kB", `MemAvailable:     ${String(available)} kB`, "SwapTotal:       2000000 kB", "SwapFree:        1500000 kB", ""].join("\n");
const vmstat = (pswpin: number, pswpout: number): string => [`pswpin ${String(pswpin)}`, `pswpout ${String(pswpout)}`, "oom_kill 0", ""].join("\n");

describe("the readings of the metrics of the host memory (AL-312)", () => {
  it("maps each metric reading of a known gauge to a reading of the copy, with one observation", () => {
    const readings = hostReadings(
      [
        { series: HOST_METRICS.available, at: ISO, value: 200_000 * KIB },
        { series: HOST_METRICS.swapIn, at: ISO, value: 0.5 },
        { series: HOST_METRICS.swapOut, at: ISO, value: 0 },
        { series: "alerts.other", at: ISO, value: 3 },
      ],
      "home",
    );
    expect(readings.map((reading) => [reading.measure, reading.value])).toEqual([
      ["memory-available-bytes", 200_000 * KIB],
      ["swap-in-pages-per-s", 0.5],
      ["swap-out-pages-per-s", 0],
    ]);
    for (const reading of readings) {
      expect(checkWith(readingSchema, reading).tag).toBe("ok");
      expect(reading).toMatchObject({ source: HOST_SOURCE, series: "home", at: AT, area: { type: "world" } });
      expect(reading.version).toBeUndefined();
    }
    expect(new Set(readings.map((reading) => reading.observation)).size).toBe(1);
    // An other copy gives an other observation.
    expect(hostReadings([{ series: HOST_METRICS.available, at: ISO, value: 200_000 * KIB }], "cloud")[0]?.observation).not.toBe(readings[0]?.observation);
  });

  it("gives no reading for an unknown gauge, a bad time or a value that is not finite", () => {
    expect(hostReadings([], "home")).toEqual([]);
    expect(hostReadings([{ series: "alerts.other", at: ISO, value: 1 }], "home")).toEqual([]);
    expect(hostReadings([{ series: HOST_METRICS.available, at: "no time", value: 1 }], "home")).toEqual([]);
    expect(hostReadings([{ series: HOST_METRICS.available, at: ISO, value: Number.NaN }], "home")).toEqual([]);
  });

  it("names a measure for each gauge", () => {
    expect(Object.keys(HOST_MEASURES).sort()).toEqual(Object.values(HOST_METRICS).sort());
  });

  it("collects the gauges with a pull reader from the read of /proc of each write", async () => {
    let wall = AT;
    let mem = meminfo(200_000);
    let swap = vmstat(1_000, 2_000);
    const metrics = hostMetrics("home");
    const read = memoryStatusReader({
      read: (path) => (path === MEMINFO_PATH ? mem : path === VMSTAT_PATH ? swap : undefined),
      usage: () => CHILD,
      heapLimit: () => 1,
      wall: () => wall,
      startedAt: AT - 60_000,
      readyAt: () => undefined,
      blocks: blockTally(),
      onHost: (host, at) => metrics.note(host, at),
    });
    expect(await metrics.collect()).toEqual([]);
    swap = vmstat(1_030, 2_000);
    read();
    // The first note gives no rate of swap: it has no time of an earlier write.
    const first = await metrics.collect();
    expect(first.map((reading) => [reading.measure, reading.value, reading.at])).toEqual([["memory-available-bytes", 200_000 * KIB, AT]]);
    // No note after the last collection gives no reading.
    expect(await metrics.collect()).toEqual([]);
    wall = AT + 60_000;
    mem = meminfo(150_000);
    swap = vmstat(1_150, 2_060);
    read();
    const second = await metrics.collect();
    expect(second.map((reading) => [reading.measure, reading.value, reading.at])).toEqual([
      ["memory-available-bytes", 150_000 * KIB, AT + 60_000],
      ["swap-in-pages-per-s", 2, AT + 60_000],
      ["swap-out-pages-per-s", 1, AT + 60_000],
    ]);
    for (const reading of second) expect(checkWith(readingSchema, reading).tag).toBe("ok");
  });

  it("gives the last note to the meter of the export, and the same values to the readings", async () => {
    const reader = new PullMetricReader();
    const metrics = hostMetrics("home", new MeterProvider({ readers: [reader] }).getMeter("export"));
    const sent = async (at: number): Promise<[string, number][]> => (await collectReadings(reader, at)).readings.map((reading) => [reading.series, reading.value]);
    // Each series of the export names the copy.
    const own = (name: string): string => `${name}{alerts.copy="home"}`;
    expect(await sent(AT)).toEqual([]);
    metrics.note({ MemAvailable: 200, swapInPages: 5, swapOutPages: 7 }, AT);
    expect(await sent(AT)).toEqual([[own(HOST_METRICS.available), 200]]);
    // An export between two notes gives the last note again. The readings of the store do not depend on it.
    expect(await sent(AT + 30_000)).toEqual([[own(HOST_METRICS.available), 200]]);
    expect(await metrics.collect()).toHaveLength(1);
    metrics.note({ MemAvailable: 100, swapInPages: 120, swapOutPages: 60 }, AT + 60_000);
    expect(await metrics.collect()).toHaveLength(3);
    expect(await sent(AT + 60_000)).toEqual([[own(HOST_METRICS.available), 100], [own(HOST_METRICS.swapIn), 2], [own(HOST_METRICS.swapOut), 1]]);
  });

  it("puts the gauges on the global meter provider by default", async () => {
    const capture = captureTelemetry();
    const remove = capture.register();
    try {
      const metrics = hostMetrics("home");
      metrics.note({ MemAvailable: 300 }, AT);
      // The id of the copy keeps two copies apart in one sink.
      expect(await capture.metricPoints()).toMatchObject([{ name: HOST_METRICS.available, attributes: { "alerts.copy": "home" } }]);
    } finally {
      remove();
      await capture.shutdown();
    }
  });

  it("puts the readings into the store only when no metric store keeps the history", async () => {
    const kept: Reading[] = [];
    const store = { add: (readings: readonly Reading[]) => void kept.push(...readings) };
    const metrics = hostMetrics("home");
    metrics.note({ MemAvailable: 300 }, AT);
    await keepHostHistory(metrics, store as never, true);
    expect(kept).toEqual([]);
    metrics.note({ MemAvailable: 200 }, AT + 60_000);
    await keepHostHistory(metrics, store as never, false);
    expect(kept.map((reading) => reading.value)).toEqual([200]);
  });

  it("gives no reading on a host with no /proc", async () => {
    const metrics = hostMetrics("home");
    const read = memoryStatusReader({ read: () => undefined, usage: () => CHILD, heapLimit: () => 1, wall: () => AT, startedAt: AT, readyAt: () => undefined, blocks: blockTally(), onHost: (host, at) => metrics.note(host, at) });
    read();
    expect(await metrics.collect()).toEqual([]);
  });

  it("keeps at least 7 days of readings in the store", () => {
    expect(READING_RETENTION).toBeGreaterThanOrEqual(7 * 86_400_000);
  });
});

describe("the floor of the free memory of the host (AL-312)", () => {
  const MIB = 1024 * 1024;
  const STEP = 5 * 60_000;
  const reading = (at: number, value: number, measure = HOST_AVAILABLE_MEASURE): Reading => ({
    source: HOST_SOURCE,
    measure,
    series: "a",
    at,
    value,
    area: { type: "world" },
    observation: `obs-${String(at)}` as ObservationId,
  });
  // A made-up series: one reading each 5 minutes from `from` to AT, with a daily wave and a few low values.
  const series = (from: number, value: (index: number) => number): Reading[] => {
    const readings: Reading[] = [];
    for (let at = from, index = 0; at <= AT; at += STEP, index += 1) readings.push(reading(at, value(index)));
    return readings;
  };
  const wave = (index: number): number => (400 + 100 * Math.sin(index / 50) - (index % 97 === 0 ? 150 : 0)) * MIB;

  it("gives the low quantile minus the noise floor of the values, from the same functions of rigor-statistics", () => {
    const readings = series(AT - HOST_FLOOR_SPAN - STEP, wave);
    const values = readings.filter((one) => one.at <= AT - HOST_FLOOR_HOLD).map((one) => one.value);
    const expected = quantile(values, HOST_FLOOR_QUANTILE) - noiseFloor(values);
    expect(expected).toBeGreaterThan(0);
    expect(hostMemoryFloor(readings, AT)).toBe(expected);
  });

  it("gives no floor with a history shorter than 7 days or with too few readings", () => {
    expect(hostMemoryFloor(series(AT - HOST_FLOOR_SPAN + STEP, wave), AT)).toBeUndefined();
    expect(hostMemoryFloor([], AT)).toBeUndefined();
    // Readings each 12 h over 8 days: the span is long enough, but the count is under the least count.
    const sparse = Array.from({ length: 17 }, (_, index) => reading(AT - index * 43_200_000, 400 * MIB));
    expect(sparse.length).toBeLessThan(HOST_FLOOR_POINTS);
    expect(hostMemoryFloor(sparse, AT)).toBeUndefined();
  });

  it("uses only the readings of the measure of the free memory in the window before the time", () => {
    const readings = series(AT - HOST_FLOOR_SPAN - STEP, wave);
    const base = hostMemoryFloor(readings, AT);
    const extra = [reading(AT - HOST_FLOOR_WINDOW - STEP, 0), reading(AT + STEP, 0), reading(AT - STEP / 2, 0, "swap-in-pages-per-s"), reading(AT - STEP / 3, Number.NaN), reading(AT - STEP / 4, -5)];
    expect(hostMemoryFloor([...readings, ...extra], AT)).toBe(base);
  });

  it("learns nothing from the readings of the last day, thus a low memory that lasts does not lower its own floor", () => {
    const readings = series(AT - HOST_FLOOR_SPAN - STEP, wave);
    const base = hostMemoryFloor(readings, AT);
    const low = readings.map((one) => (one.at > AT - HOST_FLOOR_HOLD ? { ...one, value: 10 * MIB } : one));
    expect(hostMemoryFloor(low, AT)).toBe(base);
    // Low readings before the last day teach the floor.
    const older = readings.map((one) => (one.at >= AT - HOST_FLOOR_HOLD - 100 * STEP ? { ...one, value: 10 * MIB } : one));
    expect(hostMemoryFloor(older, AT)).toBeLessThan(base!);
  });

  it("gives 0, not a negative floor, when the spread is larger than the low quantile", () => {
    const readings = series(AT - HOST_FLOOR_SPAN - STEP, (index) => (index % 2 === 0 ? 10 * MIB : 900 * MIB));
    const values = readings.filter((one) => one.at <= AT - HOST_FLOOR_HOLD).map((one) => one.value);
    expect(quantile(values, HOST_FLOOR_QUANTILE) - noiseFloor(values)).toBeLessThan(0);
    expect(hostMemoryFloor(readings, AT)).toBe(0);
  });

  it("reads the store at most once in each period, and keeps the last floor after a failed read", () => {
    const readings = series(AT - HOST_FLOOR_SPAN - STEP, wave);
    let now = AT;
    let reads = 0;
    let broken = false;
    const errors: unknown[] = [];
    const store = {
      series: (ref: { readonly source: string; readonly measure: string; readonly series: string }, since: number): Reading[] => {
        reads += 1;
        if (broken) throw new Error("The file is busy.");
        expect(ref).toEqual({ source: HOST_SOURCE, measure: HOST_AVAILABLE_MEASURE, series: "a" });
        expect(since).toBe(now - HOST_FLOOR_WINDOW);
        return readings.filter((one) => one.at <= now);
      },
    };
    const floor = hostFloorCache({ store, copy: "a", now: () => now, onError: (error) => errors.push(error) });
    const first = floor();
    expect(first).toBe(hostMemoryFloor(readings, AT));
    now = AT + HOST_FLOOR_EVERY - 1;
    expect(floor()).toBe(first);
    expect(reads).toBe(1);
    now = AT + HOST_FLOOR_EVERY;
    broken = true;
    expect(floor()).toBe(first);
    expect(reads).toBe(2);
    expect(errors).toHaveLength(1);
    // A step of the clock back reads again.
    broken = false;
    now = AT;
    expect(floor()).toBe(first);
    expect(reads).toBe(3);
  });
});
