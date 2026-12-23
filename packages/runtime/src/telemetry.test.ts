import { fakeClock, type WallClock } from "@mark1russell7/algebra/clock";
import { startScriptedServer, type ScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { captureTelemetry, type TelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { detachedLifecycle } from "@mark1russell7/service/testing";
import { SeverityNumber, SpanStatusCode } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider, MetricReader } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { fetchTransport } from "polite-crawler/api";
import { afterEach, describe, expect, it } from "vitest";
import { createLoop, type LoopTimes } from "./loop.ts";
import { exportedLogger, exportLogger, OUTPUT_LINE_EVENT, outputOf, timedLogger } from "./output.ts";
import type { Pass } from "./runtime.ts";
import type { FlipEvent, UptimeEvent } from "./events.ts";
import { emitUptime, METRIC_QUERY_VARIABLE, metricQueryOf, runtimeExport, runtimeVersion, SERVICE_NAME, startTelemetry, TRACE_VIEW_VARIABLE, traceViewOf, UPTIME_FLIP_EVENT, UPTIME_READ_MARK, UPTIME_WINDOW_EVENT, UPTIME_WINDOW_START_MARK, uptimeLogRecords } from "./telemetry.ts";

const SECOND = 1000;
const T0 = Date.UTC(2026, 3, 1, 18);
const TIMES: LoopTimes = { passLimit: 20 * SECOND, retryBase: 15 * SECOND, retryCap: 60 * SECOND };
const AGENT = "alerts-runtime-test";

/** One line of the console: the text and the fields that the logger gives with it. */
interface Line {
  readonly text: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

const stops: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

/** This function starts the context of the traces with the exporter of a capture, and stops it after the test. */
function capturedContext(): TelemetryCapture {
  const capture = captureTelemetry({ sdk: "external" });
  const context = startTelemetry({ version: "0.0.0-test", copy: "copy-a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
  stops.push(() => context.shutdown());
  return capture;
}

/** This function gives the output of the runtime, with each line in a list. */
function capturedOutput(wall: WallClock) {
  const lines: Line[] = [];
  const write = (text: unknown, fields?: unknown): void => {
    lines.push({ text: String(text), fields: (fields ?? {}) as Line["fields"] });
  };
  const out = outputOf(timedLogger({ wall, console: { debug: write, info: write, warn: write, error: write } }));
  return { out, lines };
}

/** This function starts a loop whose passes do `work`, and gives a promise of the end of the first pass. */
async function startLoop(work: () => Promise<Pass>) {
  const clock = fakeClock(T0);
  const wall: WallClock = { time: "wall", now: () => clock.now(), after: (ms, run) => clock.after(ms, run) };
  let ended: (value: unknown) => void = () => undefined;
  const firstPass = new Promise((resolve) => {
    ended = resolve;
  });
  const loop = createLoop({
    clock,
    wall,
    times: TIMES,
    random: () => 0,
    onError: () => undefined,
    pass: async () => {
      try {
        return await work();
      } finally {
        ended(undefined);
      }
    },
  });
  const signal = new AbortController().signal;
  await loop.worker.start(signal, detachedLifecycle(clock));
  stops.push(async () => {
    await loop.worker.stopIntake();
    await loop.worker.drain(clock.now() + TIMES.passLimit, signal);
    await loop.worker.close();
  });
  await clock.advance(0);
  // The span of the pass ends after the work of the pass. Thus the promise waits for the callbacks after the work.
  return { clock, wall, firstPass: firstPass.then(() => new Promise<void>((resolve) => setImmediate(resolve))) };
}

/** A pass of the test: only its time counts. */
const passAt = (at: number): Pass => ({ at, fetched: [], view: {} as Pass["view"], conflicts: [] });

describe("the context of the traces of the runtime", () => {
  it("makes each pass one span, gives its line the trace id of the span, and sends no traceparent to another server", async () => {
    const capture = capturedContext();
    const server: ScriptedServer = await startScriptedServer({ routes: [{ path: "/feed", replies: [{ body: "{}" }] }] });
    stops.push(() => server.close());
    const transport = fetchTransport({ userAgent: AGENT });
    const wall: WallClock = { time: "wall", now: () => T0, after: () => () => undefined };
    const { out, lines } = capturedOutput(wall);
    const { firstPass } = await startLoop(async () => {
      const reply = await transport({ method: "GET", url: `${server.url}/feed`, headers: {}, body: null }, undefined);
      out.log(`The feed gave ${String(reply.status)}.`);
      return passAt(T0);
    });
    await firstPass;

    const spans = await capture.spans();
    expect(spans.map((span) => span.name)).toEqual(["pass"]);
    const span = spans[0]!;
    expect(span.instrumentationScope.name).toBe(SERVICE_NAME);
    expect(span.resource.attributes).toMatchObject({ "service.name": SERVICE_NAME, "service.version": "0.0.0-test", "service.instance.id": "copy-a" });
    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);

    // The line of the pass has the trace id and the span id of the pass.
    const line = lines.find((each) => each.text.endsWith("The feed gave 200."));
    expect(line?.fields).toEqual({ trace_id: span.spanContext().traceId, span_id: span.spanContext().spanId });

    // The request went out with the User-Agent and with no header of a trace.
    expect(server.requests).toHaveLength(1);
    const fields = server.requests[0]!.fields;
    expect(fields["user-agent"]).toBe(AGENT);
    expect(fields).not.toHaveProperty("traceparent");
    expect(fields).not.toHaveProperty("tracestate");
    expect(fields).not.toHaveProperty("baggage");
  });

  it("gives a line out of a pass no trace id", async () => {
    capturedContext();
    const wall: WallClock = { time: "wall", now: () => T0, after: () => () => undefined };
    const { out, lines } = capturedOutput(wall);
    out.log("The runtime starts.");
    expect(lines).toEqual([{ text: `${new Date(T0).toISOString()} The runtime starts.`, fields: {} }]);
  });

  it("ends the span of a pass that throws with the status error and only the name of the error", async () => {
    const capture = capturedContext();
    const { firstPass } = await startLoop(() => Promise.reject(new TypeError("the value 1234 is not a feed")));
    await firstPass;
    const spans = await capture.spans();
    expect(spans.map((span) => span.name)).toEqual(["pass"]);
    expect(spans[0]!.status).toEqual({ code: SpanStatusCode.ERROR, message: "TypeError" });
  });

  it("gives the version of the runtime package", async () => {
    expect(await runtimeVersion()).toMatch(/^[0-9]+\.[0-9]+\.[0-9]+/);
  });
});

describe("the trace view of the runtime", () => {
  const ENDPOINT = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9" };
  const VIEW = "http://127.0.0.1:9/trace/{traceId}";

  it("gives the address of a copy that exports its spans", () => {
    expect(traceViewOf({ ...ENDPOINT, [TRACE_VIEW_VARIABLE]: VIEW })).toEqual({ address: VIEW });
  });

  it("gives no address with no variable, no endpoint or no export of the spans", () => {
    expect(traceViewOf(ENDPOINT)).toEqual({});
    expect(traceViewOf({ [TRACE_VIEW_VARIABLE]: VIEW })).toEqual({});
    expect(traceViewOf({ ...ENDPOINT, OTEL_TRACES_EXPORTER: "none", [TRACE_VIEW_VARIABLE]: VIEW })).toEqual({});
  });

  it.each([
    ["no {traceId}", "http://127.0.0.1:9/trace"],
    ["a scheme that a browser runs", "javascript:alert('{traceId}')"],
    ["no scheme", "traces.example/{traceId}"],
    ["a user part", "https://name:word@traces.example/{traceId}"],
  ])("gives a problem for an address with %s, and the problem does not quote it", (_name, template) => {
    const view = traceViewOf({ ...ENDPOINT, [TRACE_VIEW_VARIABLE]: template });
    expect(view.address).toBeUndefined();
    expect(view.problem).toContain(TRACE_VIEW_VARIABLE);
    expect(view.problem).not.toContain(template);
  });
});

describe("the address of the metric store", () => {
  const ENDPOINT = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9" };
  const STORE = "http://127.0.0.1:9/sink";

  it("gives the address only with an endpoint and the export of the metrics", () => {
    expect(metricQueryOf({ ...ENDPOINT, [METRIC_QUERY_VARIABLE]: STORE })).toEqual({ address: STORE });
    expect(metricQueryOf(ENDPOINT)).toEqual({});
    expect(metricQueryOf({ [METRIC_QUERY_VARIABLE]: STORE })).toEqual({});
    expect(metricQueryOf({ ...ENDPOINT, OTEL_METRICS_EXPORTER: "none", [METRIC_QUERY_VARIABLE]: STORE })).toEqual({});
  });

  it.each([
    ["another scheme", "file:///tmp/sink"],
    ["no scheme", "sink.example"],
    ["a user part", "https://name:word@sink.example"],
    ["a query", "https://sink.example/?token=word"],
  ])("gives a problem for an address with %s, and the problem does not quote it", (_name, address) => {
    const store = metricQueryOf({ ...ENDPOINT, [METRIC_QUERY_VARIABLE]: address });
    expect(store.address).toBeUndefined();
    expect(store.problem).toContain(METRIC_QUERY_VARIABLE);
    expect(store.problem).not.toContain(address);
  });
});

// The settings of the export (telemetry.ts): processors and a logger provider only with an endpoint.
// No test sends a span: the processors are made, then stopped.
describe("the export of the runtime", () => {
  it("gives no processor with no endpoint or with OTEL_TRACES_EXPORTER=none, and the processors of the export with an endpoint", async () => {
    expect(await runtimeExport({})).toEqual({});
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json" };
    const { spanProcessors = [], loggerProvider } = await runtimeExport(env);
    expect(spanProcessors.length).toBeGreaterThan(0);
    await Promise.all(spanProcessors.map((processor) => processor.shutdown()));
    expect(loggerProvider).toBeTypeOf("function");
    const none = await runtimeExport({ ...env, OTEL_TRACES_EXPORTER: "none", OTEL_LOGS_EXPORTER: "none" });
    expect(none.spanProcessors).toEqual([]);
    expect(none.loggerProvider).toBeUndefined();
  });

  it("gives the meter provider of the export with an endpoint, and none with OTEL_METRICS_EXPORTER=none", async () => {
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9", OTEL_EXPORTER_OTLP_PROTOCOL: "http/json", OTEL_TRACES_EXPORTER: "none" };
    expect((await runtimeExport(env)).meterProvider).toBeTypeOf("function");
    expect((await runtimeExport({ ...env, OTEL_METRICS_EXPORTER: "none" })).meterProvider).toBeUndefined();
  });

  it("records the metrics of the Node runtime with a meter provider, and its shutdown stops them", async () => {
    const reader = new TestReader();
    const telemetry = startTelemetry({
      version: "0.0.0-test",
      copy: "copy-a",
      meterProvider: (resource) => new MeterProvider({ resource, readers: [reader] }),
      env: {},
    });
    stops.push(() => telemetry.shutdown());
    // The runtime metrics start with `import()`, so collect again until they come, with a limit.
    let names: string[] = [];
    for (const limit = Date.now() + 5000; !names.includes("nodejs.eventloop.utilization") && Date.now() < limit; ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const { resourceMetrics } = await reader.collect();
      names = resourceMetrics.scopeMetrics.flatMap((scope) => scope.metrics.map((metric) => metric.descriptor.name));
    }
    expect(names).toContain("nodejs.eventloop.utilization");
  });
});

/** A reader that collects on demand, with no timer and no export. */
class TestReader extends MetricReader {
  protected override onShutdown(): Promise<void> {
    return Promise.resolve();
  }
  protected override onForceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

// The up time events in the log export (AL-262). The names and the attributes are those that the sink reads.
describe("the up time events in the log export", () => {
  const flipDown: FlipEvent = { id: "flip:joint:1000:down", at: new Date(T0).toISOString(), type: "flip", time: T0, check: "joint", up: false, flipAt: T0 - 60 * SECOND };
  const flipUp: FlipEvent = { ...flipDown, id: "flip:joint:2000:up", up: true, flipAt: T0 - 30 * SECOND };
  const shares: UptimeEvent = {
    id: "uptime:joint:3000",
    at: new Date(T0).toISOString(),
    type: "uptime",
    time: T0,
    check: "joint",
    limit: 600 * SECOND,
    windows: [
      { name: "24h", size: 86_400 * SECOND, down: 30 * SECOND, spans: 1, share: 0.99965 },
      { name: "7d", size: 7 * 86_400 * SECOND, down: 30 * SECOND, spans: 1, share: 0.99995 },
    ],
  };

  it("gives one record for each flip at its time, and one record for each window of the shares", () => {
    const records = uptimeLogRecords([flipDown, flipUp, shares]);
    expect(records.map((record) => record.eventName)).toEqual([UPTIME_FLIP_EVENT, UPTIME_FLIP_EVENT, UPTIME_WINDOW_EVENT, UPTIME_WINDOW_EVENT]);
    expect(records[0]).toMatchObject({ timestamp: T0 - 60 * SECOND, severityNumber: SeverityNumber.WARN, attributes: { "alerts.check": "joint", "alerts.uptime.state": "down" } });
    expect(records[1]).toMatchObject({ timestamp: T0 - 30 * SECOND, severityNumber: SeverityNumber.INFO, attributes: { "alerts.uptime.state": "up" } });
    expect(records[2]).toMatchObject({
      timestamp: T0,
      attributes: { "alerts.check": "joint", "alerts.uptime.window": "24h", "alerts.uptime.share": 0.99965, "alerts.uptime.down_ms": 30 * SECOND, "alerts.uptime.spans": 1, "alerts.uptime.limit_ms": 600 * SECOND },
    });
    expect(uptimeLogRecords([])).toEqual([]);
  });

  it("gives the record of a down flip at the start of its down span, with the time of the flip in an attribute", () => {
    const started = uptimeLogRecords([{ ...flipDown, spanStart: T0 - 90 * SECOND }, flipUp]);
    expect(started[0]).toMatchObject({ timestamp: T0 - 90 * SECOND, severityNumber: SeverityNumber.WARN, attributes: { "alerts.uptime.state": "down", "alerts.uptime.flip_at_ms": T0 - 60 * SECOND } });
    expect(started[1]).toMatchObject({ timestamp: T0 - 30 * SECOND, attributes: { "alerts.uptime.state": "up", "alerts.uptime.flip_at_ms": T0 - 30 * SECOND } });
    // An old event has no start of the span. Its record stays at the time of the flip.
    expect(uptimeLogRecords([flipDown])[0]?.timestamp).toBe(T0 - 60 * SECOND);
  });

  it("gives a flip record with the mark read at the time of the read, after the mark window-start (AL-319)", () => {
    const start = shares.time - 7 * 24 * 60 * 60_000;
    const records = uptimeLogRecords([{ ...shares, windowStart: { at: start, up: false }, readState: { at: shares.time, up: true } }]);
    expect(records.map((record) => [record.eventName, record.timestamp, record.attributes?.["alerts.uptime.mark"]])).toEqual([
      [UPTIME_FLIP_EVENT, start, UPTIME_WINDOW_START_MARK],
      [UPTIME_FLIP_EVENT, shares.time, UPTIME_READ_MARK],
      ...shares.windows.map(() => [UPTIME_WINDOW_EVENT, shares.time, undefined]),
    ]);
    expect(records[1]).toMatchObject({
      severityText: "INFO",
      body: "The check joint was up at the read.",
      attributes: { "alerts.check": "joint", "alerts.uptime.state": "up", "alerts.uptime.mark": "read" },
    });
  });

  it("gives a flip record with the mark window-start at the start of the window, before the records of the shares (AL-297)", () => {
    const start = T0 - 7 * 86_400 * SECOND;
    const down = uptimeLogRecords([{ ...shares, windowStart: { at: start, up: false } }]);
    expect(down.map((record) => record.eventName)).toEqual([UPTIME_FLIP_EVENT, UPTIME_WINDOW_EVENT, UPTIME_WINDOW_EVENT]);
    expect(down[0]).toEqual({
      eventName: UPTIME_FLIP_EVENT,
      timestamp: start,
      severityNumber: SeverityNumber.INFO,
      severityText: "INFO",
      body: "The check joint was down at the start of the window.",
      attributes: { "alerts.check": "joint", "alerts.uptime.state": "down", "alerts.uptime.mark": UPTIME_WINDOW_START_MARK },
    });
    const up = uptimeLogRecords([{ ...shares, windowStart: { at: start, up: true } }]);
    expect(up[0]?.attributes).toMatchObject({ "alerts.uptime.state": "up", "alerts.uptime.mark": "window-start" });
    // A real flip has no mark. Thus the sink tells the two kinds apart.
    expect(uptimeLogRecords([flipDown])[0]?.attributes).not.toHaveProperty("alerts.uptime.mark");
  });

  it("sends the records to the logger provider of the context, with the resource of the runtime", async () => {
    const exporter = new InMemoryLogRecordExporter();
    let provider: LoggerProvider | undefined;
    const context = startTelemetry({
      version: "0.0.0-test",
      copy: "copy-a",
      loggerProvider: (resource) => (provider = new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter })] })),
      env: {},
    });
    stops.push(() => context.shutdown());
    emitUptime([flipDown, shares]);
    // The simple processor exports after the async attributes of the resource. The flush waits for each export.
    await provider?.forceFlush();
    expect(provider).toBeDefined();
    const finished = exporter.getFinishedLogRecords();
    expect(finished.map((record) => record.eventName)).toEqual([UPTIME_FLIP_EVENT, UPTIME_WINDOW_EVENT, UPTIME_WINDOW_EVENT]);
    expect(finished[0]?.resource.attributes).toMatchObject({ "service.name": SERVICE_NAME, "service.instance.id": "copy-a" });
  });

  it("records nothing with no logger provider", () => {
    expect(() => emitUptime([flipDown, shares])).not.toThrow();
  });
});

describe("the lines of the output in the log export", () => {
  it("gives a line of a pass the trace of the pass, and sends no line from before the start", async () => {
    const exporter = new InMemoryLogRecordExporter();
    const capture = captureTelemetry({ sdk: "external" });
    let provider: LoggerProvider | undefined;
    const quiet = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const out = outputOf(exportedLogger(timedLogger({ console: quiet }), exportLogger(SERVICE_NAME)));
    out.log("A line before the start.");
    const context = startTelemetry({
      version: "0.0.0-test",
      copy: "copy-a",
      spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
      loggerProvider: (resource) => (provider = new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter })] })),
      env: {},
    });
    stops.push(() => context.shutdown());
    const { firstPass } = await startLoop(() => {
      out.warn("A source is late.");
      return Promise.resolve(passAt(T0));
    });
    await firstPass;
    await provider?.forceFlush();
    const span = (await capture.spans())[0]!.spanContext();
    expect(exporter.getFinishedLogRecords().map((record) => [record.eventName, record.severityText, record.body, record.spanContext?.traceId, record.spanContext?.spanId])).toEqual([
      [OUTPUT_LINE_EVENT, "WARN", "A source is late.", span.traceId, span.spanId],
    ]);
  });
});
