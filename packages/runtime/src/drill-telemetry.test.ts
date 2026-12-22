import type { DrillConfig } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { expect, it } from "vitest";
import { createDrillIntake, DRILL_ID_ATTRIBUTE, DRILL_START_DURATION_METRIC, DRILL_START_KEY, DRILL_START_OUTCOME_ATTRIBUTE } from "./drill-intake.ts";
import type { DrillDemand } from "./drills.ts";
import { envelope } from "./events.ts";
import { startTelemetry } from "./telemetry.ts";

// This test has its own file: the first logger of a process keeps its provider.
const T0 = Date.UTC(2026, 3, 8, 17, 0, 0);
const DRILL: DrillConfig["id"] = "push-weekly";

it("gives a span, a log record in the trace of the span and the histogram for each call, with no text of the caller", async () => {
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
    const started: DrillDemand = { outcome: "started", event: { ...envelope("drill-demand", "drill-demand:1", T0), drill: DRILL, copy: "copy-a" }, until: T0 + 1 };
    const answers: (DrillDemand | Error)[] = [started, { outcome: "quiet" }, { outcome: "unknown" }, new TypeError("the log of secret-id is closed")];
    const intake = createDrillIntake({
      meter,
      start: () => {
        const answer = answers.shift()!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    expect(intake.start({ drill: DRILL })).toEqual({ ok: true, at: T0, until: T0 + 1 });
    expect(intake.start({ drill: DRILL })).toMatchObject({ ok: false, reason: "quiet" });
    expect(intake.start({ drill: "secret-id" })).toMatchObject({ ok: false, reason: "unknown" });
    expect(intake.start({ drill: ["secret-id"] })).toMatchObject({ ok: false, reason: "invalid" });
    expect(() => intake.start({ drill: "secret-id" })).toThrow(TypeError);

    const spans = (await capture.spans()).filter((span) => span.name === DRILL_START_KEY);
    const outcomes = ["started", "quiet", "unknown", "invalid", undefined];
    const drills = [DRILL, DRILL, undefined, undefined, undefined];
    expect(spans.map((span) => span.attributes[DRILL_START_OUTCOME_ATTRIBUTE])).toEqual(outcomes);
    expect(spans.map((span) => span.attributes[DRILL_ID_ATTRIBUTE])).toEqual(drills);
    expect(spans.map((span) => span.status.code)).toEqual([...Array.from({ length: 4 }, () => SpanStatusCode.UNSET), SpanStatusCode.ERROR]);
    expect(spans[4]!.status.message).toBe("TypeError");

    const logged = records.getFinishedLogRecords();
    expect(logged.map((record) => record.eventName)).toEqual(Array.from({ length: 5 }, () => DRILL_START_KEY));
    expect(logged.map((record) => record.severityText)).toEqual(["INFO", "WARN", "WARN", "WARN", "ERROR"]);
    expect(logged.map((record) => record.attributes[DRILL_START_OUTCOME_ATTRIBUTE])).toEqual(outcomes);
    expect(logged.map((record) => record.attributes[DRILL_ID_ATTRIBUTE])).toEqual(drills);
    expect(logged[4]!.attributes["error.type"]).toBe("TypeError");
    // Each record is in the trace of the span of its call.
    const ids = (await capture.spanExporter.getFinishedSpans()).filter((span) => span.name === DRILL_START_KEY).map((span) => span.spanContext().spanId);
    expect(logged.map((record) => record.spanContext?.spanId)).toEqual(ids);

    const { readings } = await collectReadings(reader, T0);
    const text = JSON.stringify(readings);
    for (const part of [DRILL_START_DURATION_METRIC, DRILL_START_KEY, "started", "quiet", "unknown", "invalid", "TypeError"]) expect(text).toContain(part);
    // The id of a drill is not an attribute of the histogram, and no signal holds an id that the copy does not have.
    expect(text).not.toContain(DRILL);
    for (const signal of [text, JSON.stringify(spans.map((span) => [span.attributes, span.status, span.events])), JSON.stringify(logged.map((record) => [record.body, record.attributes]))]) expect(signal).not.toContain("secret-id");
  } finally {
    await context.shutdown();
  }
});
