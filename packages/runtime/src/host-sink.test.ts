import { checkWith, readingSchema, type Reading } from "@mark1russell7/alerts";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { SpanStatusCode } from "@opentelemetry/api";
import { HostScheduler } from "polite-crawler/politeness";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HOST_FLOOR_EVERY, HOST_FLOOR_HOLD, HOST_FLOOR_WINDOW, HOST_METRICS, hostMemoryFloor } from "./host-metrics.ts";
import { HOST_SINK_POINTS, HOST_SINK_SPAN, HOST_SINK_STEP, hostSinkFloor, hostSinkQueries, hostSinkReadings, type HostSink } from "./host-sink.ts";
import { startTelemetry } from "./telemetry.ts";

const MIB = 1024 * 1024;
const AT = Date.UTC(2026, 10, 30, 12);
const FROM = AT - HOST_FLOOR_WINDOW;
const TO = AT - HOST_FLOOR_HOLD;
const ADDRESS = "http://127.0.0.1:9";

// A made-up memory of a host at a time. It is not the memory of a real host.
const memory = (at: number): number => Math.round((400 + 100 * Math.sin(at / 9_000_000)) * MIB);

/** A transport that answers as the range query of the sink: the points of the steps from `start` to `end`. */
function sinkTransport(asked: URL[], reply?: (url: URL) => Partial<Reply>): Transport {
  return async (exchange: Exchange) => {
    const url = new URL(exchange.url);
    asked.push(url);
    const [start, end, step] = ["start", "end", "step"].map((name) => Number(url.searchParams.get(name))) as [number, number, number];
    const values: [number, string][] = [];
    for (let at = start; at <= end; at += step) values.push([at, String(memory(at * 1000))]);
    const body = JSON.stringify({ status: "success", data: { resultType: "matrix", result: [{ metric: { __name__: HOST_METRICS.available, alerts_copy: "a" }, values }] } });
    return { status: 200, statusText: "OK", headers: new Headers({ "content-type": "application/json" }), body, ...reply?.(url) } as Reply;
  };
}
const clock = { now: () => AT, sleep: () => Promise.resolve() };
const sink = (transport: Transport): HostSink => ({ address: ADDRESS, copy: "a", pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport });

describe("the history of the host memory in the metric store", () => {
  it("asks for the window in parts that hold each step one time", () => {
    const urls = hostSinkQueries(`${ADDRESS}/sink/`, "a", FROM, TO).map((url) => new URL(url));
    const steps = urls.flatMap((url) => {
      const start = Number(url.searchParams.get("start")) * 1000;
      const count = (Number(url.searchParams.get("end")) * 1000 - start) / HOST_SINK_STEP + 1;
      expect(count).toBeLessThanOrEqual(HOST_SINK_POINTS);
      return Array.from({ length: count }, (_, index) => start + index * HOST_SINK_STEP);
    });
    expect(steps).toEqual(Array.from({ length: (TO - FROM) / HOST_SINK_STEP + 1 }, (_, index) => FROM + index * HOST_SINK_STEP));
    expect(urls.every((url) => url.pathname === "/sink/api/v1/query_range")).toBe(true);
  });

  it("keeps the id of the copy in its label", () => {
    const [url] = hostSinkQueries(ADDRESS, 'a"} or {x="', FROM, FROM);
    expect(new URL(url!).searchParams.get("query")).toBe(`{__name__="${HOST_METRICS.available}",alerts_copy="a\\"} or {x=\\""}`);
  });

  it("gives readings of the free memory that give the floor of the same values", async () => {
    const asked: URL[] = [];
    const readings = await hostSinkReadings(sink(sinkTransport(asked)), AT);
    expect(asked.length).toBe(3);
    expect(readings).toHaveLength((TO - FROM) / HOST_SINK_STEP + 1);
    expect(checkWith(readingSchema, readings[0]).tag).toBe("ok");
    expect(readings.every((reading) => reading.value === memory(reading.at))).toBe(true);
    expect(hostMemoryFloor(readings, AT)).toBeGreaterThan(0);
  });

  it.each([
    ["a status that is not 200", { status: 503, statusText: "Service Unavailable" }],
    ["a text that is not JSON", { body: "<html>" }],
    ["an answer with no matrix", { body: JSON.stringify({ status: "success", data: { resultType: "vector", result: [] } }) }],
  ])("rejects a read with %s in one part, and its span has the error", async (_name, bad) => {
    const capture = captureTelemetry({ sdk: "external" });
    const context = startTelemetry({ version: "0.0.0-test", copy: "a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    try {
      const asked: URL[] = [];
      await expect(hostSinkReadings(sink(sinkTransport(asked, () => (asked.length === 2 ? bad : {}))), AT)).rejects.toThrow("The read of the host memory from the metric store gave");
      const span = (await capture.spans()).find((one) => one.name === HOST_SINK_SPAN);
      expect(span?.status.code).toBe(SpanStatusCode.ERROR);
      expect(span?.attributes["error.type"]).toBe("Error");
    } finally {
      await context.shutdown();
    }
  });
});

describe("the floor of the host memory from the metric store", () => {
  afterEach(() => vi.useRealTimers());
  const history = (): Promise<Reading[]> => hostSinkReadings(sink(sinkTransport([])), AT);

  it("gives the floor of the fallback until the first read ends, then the floor of the metric store", async () => {
    const readings = await history();
    const floor = hostSinkFloor({ read: async () => readings, now: () => AT, fallback: () => 7 });
    expect(floor()).toBe(7);
    await vi.waitFor(() => expect(floor()).toBe(hostMemoryFloor(readings, AT)));
  });

  it("keeps the fallback while the history of the metric store is too short", async () => {
    let reads = 0;
    const floor = hostSinkFloor({ read: async () => (reads++, []), now: () => AT, fallback: () => 7 });
    floor();
    await vi.waitFor(() => expect(reads).toBe(1));
    expect(floor()).toBe(7);
  });

  it("reads at most once in each period, one read at a time, and keeps the last floor after a failed read", async () => {
    const readings = await history();
    const errors: unknown[] = [];
    let now = AT;
    let reads = 0;
    let answer: () => Promise<Reading[]> = async () => readings;
    const floor = hostSinkFloor({ read: () => ((reads += 1), answer()), now: () => now, fallback: () => undefined, onError: (error) => errors.push(error) });
    floor();
    await vi.waitFor(() => expect(floor()).toBeDefined());
    const first = floor();
    now = AT + HOST_FLOOR_EVERY - 1;
    floor();
    expect(reads).toBe(1);
    // A read that hangs does not start another one.
    now = AT + HOST_FLOOR_EVERY;
    let fail: (error: Error) => void = () => undefined;
    answer = () => new Promise((_resolve, reject) => (fail = reject));
    floor();
    now += 2 * HOST_FLOOR_EVERY;
    expect(floor()).toBe(first);
    expect(reads).toBe(2);
    fail(new Error("The store stopped."));
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    answer = async () => readings;
    expect(floor()).toBe(first);
    expect(reads).toBe(3);
  });
});
