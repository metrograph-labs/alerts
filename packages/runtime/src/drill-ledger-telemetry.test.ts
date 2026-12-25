import type { ChannelId } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { expect, it } from "vitest";
import { createDrillLedger, DRILL_RUNS_KEY, DRILL_RUNS_OUTCOME_ATTRIBUTE } from "./drill-ledger-call.ts";
import type { DrillLedger } from "./drill-ledger.ts";
import { CALL_DURATION_METRIC } from "./procedure-signals.ts";
import { startTelemetry } from "./telemetry.ts";

// This test has its own file: the first logger of a process keeps its provider.
const T0 = Date.UTC(2026, 3, 8, 17, 0, 0);
const LEDGER: DrillLedger = {
  copy: "home",
  from: T0 - 1,
  to: T0,
  paths: [
    { drill: "secret-drill", channel: "pushover" as ChannelId, passed: 3, failed: 1, pending: 0 },
    { drill: "secret-call", channel: "twilio-voice" as ChannelId, passed: 1, failed: 0, pending: 1 },
  ],
  runs: [],
};

it("gives a span, a log record in the trace of the span and the histogram for each read, with counts and no id", async () => {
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
    const ledger = createDrillLedger({
      meter,
      now: () => T0,
      read: async () => {
        if (fault !== undefined) throw fault;
        return LEDGER;
      },
    });
    expect(await ledger.runs(undefined)).toMatchObject({ ok: true, copy: "home" });
    expect(await ledger.runs({ days: "secret-input" })).toMatchObject({ ok: false, reason: "invalid" });
    fault = new TypeError("the file secret-path is locked");
    await expect(ledger.runs({})).rejects.toThrow(TypeError);

    const spans = (await capture.spans()).filter((span) => span.name === DRILL_RUNS_KEY);
    const counts = { "alerts.drill.runs.passed": 4, "alerts.drill.runs.failed": 1, "alerts.drill.runs.pending": 1 };
    expect(spans.map((span) => span.attributes)).toEqual([
      { "rpc.method": DRILL_RUNS_KEY, [DRILL_RUNS_OUTCOME_ATTRIBUTE]: "read", ...counts },
      { "rpc.method": DRILL_RUNS_KEY, [DRILL_RUNS_OUTCOME_ATTRIBUTE]: "invalid" },
      { "rpc.method": DRILL_RUNS_KEY, "error.type": "TypeError" },
    ]);
    expect(spans.map((span) => [span.status.code, span.status.message])).toEqual([[SpanStatusCode.UNSET, undefined], [SpanStatusCode.UNSET, undefined], [SpanStatusCode.ERROR, "TypeError"]]);

    const logged = records.getFinishedLogRecords();
    expect(logged.map((record) => [record.eventName, record.severityText])).toEqual([[DRILL_RUNS_KEY, "INFO"], [DRILL_RUNS_KEY, "WARN"], [DRILL_RUNS_KEY, "ERROR"]]);
    expect(logged[0]!.attributes).toEqual({ [DRILL_RUNS_OUTCOME_ATTRIBUTE]: "read", ...counts });
    const ids = (await capture.spanExporter.getFinishedSpans()).filter((span) => span.name === DRILL_RUNS_KEY).map((span) => span.spanContext().spanId);
    expect(logged.map((record) => record.spanContext?.spanId)).toEqual(ids);

    const text = JSON.stringify((await collectReadings(reader, T0)).readings);
    for (const part of [CALL_DURATION_METRIC, DRILL_RUNS_KEY, "read", "invalid", "TypeError"]) expect(text).toContain(part);
    for (const signal of [text, JSON.stringify(spans.map((span) => [span.attributes, span.status, span.events])), JSON.stringify(logged.map((record) => [record.body, record.attributes]))]) expect(signal).not.toContain("secret-");
  } finally {
    await context.shutdown();
  }
});
