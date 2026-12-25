import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { expect, it } from "vitest";
import { createGapLedger, UPTIME_GAPS_COUNT_ATTRIBUTE, UPTIME_GAPS_KEY, UPTIME_GAPS_OUTCOME_ATTRIBUTE, UPTIME_GAPS_UNKNOWN_ATTRIBUTE } from "./gap-ledger-call.ts";
import type { Gap, GapLedger } from "./gap-ledger.ts";
import { CALL_DURATION_METRIC } from "./procedure-signals.ts";
import { startTelemetry } from "./telemetry.ts";

// This test has its own file: the first logger of a process keeps its provider.
const T0 = Date.UTC(2026, 3, 8, 17, 0, 0);
const GAP: Gap = { check: "secret-copy", start: T0 - 10, end: T0 - 5, open: false, cause: "stopped", explained: 5, causes: [{ cause: "stopped", covers: 5 }] };
const LEDGER: GapLedger = { copy: "secret-copy", from: T0 - 100, to: T0, checks: [], gaps: [GAP, { ...GAP, cause: "unknown", explained: 0, causes: [] }, GAP] };

it("gives a span, a log record in the trace of the span and the histogram for each read, with counts and no name", async () => {
  const capture = captureTelemetry({ sdk: "external" });
  const records = new InMemoryLogRecordExporter();
  const context = startTelemetry({
    version: "0.0.0-test",
    copy: "copy-a",
    spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
    loggerProvider: (resource) => new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: records })] }),
    env: {},
  });
  const reader = new PullMetricReader();
  const meter = new MeterProvider({ readers: [reader] }).getMeter("test");
  try {
    let fault: Error | undefined;
    const ledger = createGapLedger({
      meter,
      now: () => T0,
      read: async () => {
        if (fault !== undefined) throw fault;
        return LEDGER;
      },
    });
    expect(await ledger.gaps(undefined)).toMatchObject({ ok: true, copy: "secret-copy" });
    expect(await ledger.gaps({ days: "secret-input" })).toMatchObject({ ok: false, reason: "invalid" });
    fault = new TypeError("the file secret-path is locked");
    await expect(ledger.gaps({})).rejects.toThrow(TypeError);

    const spans = (await capture.spans()).filter((span) => span.name === UPTIME_GAPS_KEY);
    const read = { [UPTIME_GAPS_OUTCOME_ATTRIBUTE]: "read", [UPTIME_GAPS_COUNT_ATTRIBUTE]: 3, [UPTIME_GAPS_UNKNOWN_ATTRIBUTE]: 1 };
    expect(spans.map((span) => span.attributes)).toEqual([
      { "rpc.method": UPTIME_GAPS_KEY, ...read },
      { "rpc.method": UPTIME_GAPS_KEY, [UPTIME_GAPS_OUTCOME_ATTRIBUTE]: "invalid" },
      { "rpc.method": UPTIME_GAPS_KEY, "error.type": "TypeError" },
    ]);
    expect(spans.map((span) => span.status.code)).toEqual([SpanStatusCode.UNSET, SpanStatusCode.UNSET, SpanStatusCode.ERROR]);

    const logged = records.getFinishedLogRecords();
    expect(logged.map((record) => [record.eventName, record.severityText])).toEqual([[UPTIME_GAPS_KEY, "INFO"], [UPTIME_GAPS_KEY, "WARN"], [UPTIME_GAPS_KEY, "ERROR"]]);
    expect(logged[0]!.attributes).toEqual(read);
    const ids = (await capture.spanExporter.getFinishedSpans()).filter((span) => span.name === UPTIME_GAPS_KEY).map((span) => span.spanContext().spanId);
    expect(logged.map((record) => record.spanContext?.spanId)).toEqual(ids);

    const text = JSON.stringify((await collectReadings(reader, T0)).readings);
    for (const part of [CALL_DURATION_METRIC, UPTIME_GAPS_KEY, "read", "invalid", "TypeError"]) expect(text).toContain(part);
    for (const signal of [text, JSON.stringify(spans.map((span) => [span.attributes, span.status, span.events])), JSON.stringify(logged.map((record) => [record.body, record.attributes]))]) expect(signal).not.toContain("secret-");
  } finally {
    await context.shutdown();
  }
});
