import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { createSource, type FetchOutcome, type FetchSignal, type ObservationId, type PlaceId, type SourceDescriptor, type SourceId, type SourceProcedures } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { metrics, SpanStatusCode, trace } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { expect, it } from "vitest";
import { openRuntimeLog } from "./log.ts";
import { openRuntime } from "./runtime.ts";
import { SOURCE_FETCH_METRIC, SOURCE_FETCH_SPAN } from "./source-span.ts";
import { startTelemetry } from "./telemetry.ts";

const T0 = Date.UTC(2026, 3, 1, 18, 0, 0);
const MINUTE = 60_000;

const descriptor = (id: string): SourceDescriptor => ({
  id: id as SourceId,
  title: `The source ${id}`,
  origins: ["nws"],
  dependsOn: [`provider:${id}`],
  uses: ["internet"],
  kinds: ["met"],
  coverage: [{ type: "code", system: "ugc", code: "KSZ083" }],
  transport: "poll",
  interval: MINUTE,
  slowAfter: 10_000,
  auth: "none",
});

const sourceOf = (id: string, fetch: (signal?: FetchSignal) => Promise<FetchOutcome>): SourceProcedures =>
  createSource({ descriptor: descriptor(id), fetch: (_input, signal) => fetch(signal), map: () => ({ reports: [], problems: [] }) });

it("gives one span and one time for each fetch of a source in the pass, with the outcome, and with no text of a failure", async () => {
  const capture = captureTelemetry({ sdk: "external" });
  const context = startTelemetry({ version: "0.0.0-test", copy: "copy-a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
  const reader = new PullMetricReader();
  metrics.disable();
  metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
  const log = openRuntimeLog(":memory:");
  const stop = new AbortController();
  const tracer = trace.getTracer("test");
  const body = { source: "good" as SourceId, fetched: T0, contentType: "text/plain", body: "secret-body", transport: { latency: 0 } };
  try {
    const runtime = openRuntime({
      log,
      clock: fakeWallClock(T0),
      sources: [
        sourceOf("good", async () => {
          tracer.startSpan("request").end();
          return { ok: true, complete: true, observations: [{ ...body, id: "good:1" as ObservationId }, { ...body, id: "good:2" as ObservationId }] };
        }),
        sourceOf("refused", async () => ({ ok: false, failure: { kind: "refused", message: "the key secret-key is not good" } })),
        sourceOf("thrown", () => {
          throw new Error("secret-path");
        }),
      ],
      watch: () => ({ places: [], kinds: ["met"] }),
      view: { places: [{ id: "place:a" as PlaceId, codes: [{ system: "ugc", code: "KSZ083" }], bufferKm: 0 }], kinds: ["met"], expectations: [], delay: { quantile: 0.9, level: 0.9 } },
      run: "run-0",
    });
    await tracer.startActiveSpan("pass", async (span) => {
      await runtime.pass();
      span.end();
    });
    await runtime.close();

    const spans = await capture.spans();
    const fetches = spans.filter((span) => span.name === SOURCE_FETCH_SPAN);
    expect(fetches.map((span) => [span.attributes, span.status.code]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([
      [{ "alerts.source": "good", "alerts.source.fetch.outcome": "read", "alerts.source.fetch.observations": 2 }, SpanStatusCode.UNSET],
      [{ "alerts.source": "refused", "alerts.source.fetch.outcome": "refused", "error.type": "refused" }, SpanStatusCode.ERROR],
      [{ "alerts.source": "thrown", "alerts.source.fetch.outcome": "network", "error.type": "network" }, SpanStatusCode.ERROR],
    ]);
    // Each span is in the pass, and the request of a source is in the span of its fetch.
    const pass = spans.find((span) => span.name === "pass")!;
    expect(fetches.map((span) => span.parentSpanContext?.spanId)).toEqual(fetches.map(() => pass.spanContext().spanId));
    const good = fetches.find((span) => span.attributes["alerts.source"] === "good")!;
    expect(spans.find((span) => span.name === "request")!.parentSpanContext?.spanId).toBe(good.spanContext().spanId);
    expect(JSON.stringify(fetches.map((span) => [span.attributes, span.status, span.events]))).not.toContain("secret");

    const { readings } = await collectReadings(reader, T0);
    const times = JSON.stringify(readings.filter((reading) => JSON.stringify(reading).includes(SOURCE_FETCH_METRIC)));
    for (const part of ["good", "read", "refused", "thrown", "network"]) expect(times).toContain(part);
    expect(times).not.toContain("secret");

    // The stop of the runtime is not a fault of the source.
    const stopLog = openRuntimeLog(":memory:");
    const stopping = openRuntime({
      log: stopLog,
      clock: fakeWallClock(T0),
      sources: [sourceOf("cut", (signal) => new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("cut")), { once: true })))],
      watch: () => ({ places: [], kinds: ["met"] }),
      view: { places: [], kinds: ["met"], expectations: [], delay: { quantile: 0.9, level: 0.9 } },
      run: "run-1",
    });
    const passed = stopping.pass(stop.signal);
    await new Promise((resolve) => setImmediate(resolve));
    stop.abort();
    await passed.catch(() => undefined);
    await stopping.close();
    stopLog.close();
    const cut = (await capture.spans()).find((span) => span.attributes["alerts.source"] === "cut")!;
    expect([cut.attributes, cut.status.code]).toEqual([{ "alerts.source": "cut", "alerts.source.fetch.outcome": "stopped" }, SpanStatusCode.UNSET]);
  } finally {
    log.close();
    metrics.disable();
    await context.shutdown();
  }
});
