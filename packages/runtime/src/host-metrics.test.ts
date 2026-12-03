import { checkWith, readingSchema } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { blockTally } from "./block-watch.ts";
import { HOST_MEASURES, HOST_METRICS, HOST_SOURCE, hostMetrics, hostReadings } from "./host-metrics.ts";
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
