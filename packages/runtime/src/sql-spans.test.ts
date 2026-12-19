import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openShapeCache } from "@mark1russell7/alerts-shapes-nws";
import { captureTelemetry, type TelemetryCapture } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind, trace } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterEach, describe, expect, it } from "vitest";
import { openRuntimeLog } from "./log.ts";
import { openReadingStore } from "./readings.ts";
import { openStartSnapshot } from "./start-snapshot.ts";
import { startTelemetry } from "./telemetry.ts";

// The SQLite spans of the stores of the runtime. From `@mark1russell7/sqlite` 0.9.0, a statement that a store prepares
// before the telemetry starts gets no span at any time. The stores that the runtime opens are in this file.

const stops: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

/** This function makes a scratch folder, and removes it after the test. */
function scratch(): string {
  const folder = mkdtempSync(join(tmpdir(), "alerts-sql-spans-"));
  stops.push(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** This function starts the context of the traces of the runtime with the exporter of a capture, as `main.ts` does. */
function capturedContext(): TelemetryCapture {
  const capture = captureTelemetry({ sdk: "external" });
  const context = startTelemetry({ version: "0.0.0-test", copy: "copy-a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
  stops.push(() => context.shutdown());
  return capture;
}

/** A span of a capture. */
type CapturedSpan = Awaited<ReturnType<TelemetryCapture["spans"]>>[number];

/** This function gives the names of the parent of `span`, of the parent of that parent, and so on to the root. */
function ancestors(spans: readonly CapturedSpan[], span: CapturedSpan | undefined): string[] {
  const byId = new Map(spans.map((each) => [each.spanContext().spanId, each]));
  const names: string[] = [];
  let parent = byId.get(span?.parentSpanContext?.spanId ?? "");
  while (parent !== undefined && names.length < spans.length) {
    names.push(parent.name);
    parent = byId.get(parent.parentSpanContext?.spanId ?? "");
  }
  return names;
}

/** This function runs `work` in the span `request`, and gives the captured statement spans of the store `namespace`. */
async function statementsIn(capture: TelemetryCapture, namespace: string, work: () => unknown): Promise<{ spans: readonly CapturedSpan[]; all: readonly CapturedSpan[] }> {
  trace.getTracer("test").startActiveSpan("request", (request) => {
    try {
      work();
    } finally {
      request.end();
    }
  });
  const all = await capture.spans();
  return { spans: all.filter((span) => span.attributes["db.namespace"] === namespace), all };
}

describe("the SQLite spans of the stores of the runtime", () => {
  it("gives a statement span to the readings store that opened before the telemetry started", async () => {
    expect(trace.getTracer("test").startSpan("no SDK").isRecording()).toBe(false);
    const store = openReadingStore(join(scratch(), "readings.sqlite"));
    stops.push(() => store.close());
    const capture = capturedContext();

    const { spans, all } = await statementsIn(capture, "readings", () => store.count());
    const count = spans.find((span) => span.name === "SELECT readings");
    expect(count?.kind).toBe(SpanKind.CLIENT);
    expect(count?.attributes).toMatchObject({ "db.system.name": "sqlite", "db.collection.name": "readings" });
    expect(ancestors(all, count)).toEqual(["request"]);
  });

  it("gives a statement span to the shape cache that opened before the telemetry started", async () => {
    expect(trace.getTracer("test").startSpan("no SDK").isRecording()).toBe(false);
    const cache = openShapeCache(join(scratch(), "shapes.sqlite"));
    stops.push(() => cache.close());
    const capture = capturedContext();

    const { spans, all } = await statementsIn(capture, "shapes", () => cache.outline({ kind: "county", id: "TXC001" }));
    const read = spans.find((span) => span.name === "SELECT zones");
    expect(read?.attributes).toMatchObject({ "db.system.name": "sqlite", "db.collection.name": "zones" });
    expect(ancestors(all, read)).toEqual(["request"]);
  });

  it("gives a statement span to the event log that opens after the telemetry starts, as in main.ts", async () => {
    const capture = capturedContext();
    const log = openRuntimeLog(":memory:");
    stops.push(() => log.close());

    const { spans, all } = await statementsIn(capture, "log", () => log.has("an-id"));
    expect(spans.length).toBeGreaterThan(0);
    expect(spans.every((span) => ancestors(all, span).at(-1) === "request")).toBe(true);
  });

  it("gives a statement span to the snapshot file that opens after the telemetry starts, as in main.ts", async () => {
    const capture = capturedContext();
    const { store } = openStartSnapshot(join(scratch(), "snapshot.sqlite"));
    stops.push(() => store?.close());

    const { spans, all } = await statementsIn(capture, "snapshots", () => store?.read({ version: 1, key: "k" }, { get: () => undefined }, () => 0));
    expect(spans.length).toBeGreaterThan(0);
    expect(spans.every((span) => ancestors(all, span).at(-1) === "request")).toBe(true);
  });

  it("gives no span for each row of the write of a snapshot", async () => {
    // A write inserts one row at a time. A span for each row makes thousands of spans for one snapshot.
    const capture = capturedContext();
    const { store } = openStartSnapshot(join(scratch(), "snapshot.sqlite"));
    stops.push(() => store?.close());
    const rows = Array.from({ length: 50 }, (_, n) => ({ part: "p", value: String(n) }));

    await trace.getTracer("test").startActiveSpan("request", async (request) => {
      try {
        store?.write({ version: 1, key: "a" }, { seq: 1, id: "e1" }, rows);
        await store?.writeInChunks({ version: 1, key: "b" }, { seq: 2, id: "e2" }, rows, { rows: 10 });
      } finally {
        request.end();
      }
    });
    const all = await capture.spans();
    expect(all.map((span) => span.name)).toContain("request");
    expect(all.filter((span) => span.attributes["db.namespace"] === "snapshots" || span.attributes["db.system.name"] === "sqlite")).toEqual([]);
  });
});
