import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { expect, it } from "vitest";
import { startTelemetry } from "./telemetry.ts";
import type { TouchOutcome } from "./touch-answer.ts";
import { createTouchIntake, INTEREST_ANSWER_DURATION_METRIC, INTEREST_ANSWER_KEY, INTEREST_ANSWER_OUTCOME_ATTRIBUTE } from "./touch-intake.ts";

// This test has its own file: the first logger of a process keeps its provider.
const T0 = Date.UTC(2026, 11, 21, 15);

it("gives a span, a log record in the trace of the span and the histogram for each call, with no person and no incident", async () => {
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
    const results: (TouchOutcome | Error)[] = ["counted", "shared", new TypeError("the log of secret-person is closed")];
    const intake = createTouchIntake({
      meter,
      answer: () => {
        const result = results.shift()!;
        if (result instanceof Error) throw result;
        return result;
      },
    });
    const input = { person: "secret-person", incident: "secret-incident", touched: true };
    expect(intake.answer(input)).toEqual({ ok: true });
    expect(intake.answer(input)).toMatchObject({ ok: false, reason: "shared" });
    expect(intake.answer({ ...input, touched: "secret-answer" })).toMatchObject({ ok: false, reason: "invalid" });
    expect(() => intake.answer(input)).toThrow(TypeError);

    const spans = (await capture.spans()).filter((span) => span.name === INTEREST_ANSWER_KEY);
    const outcomes = ["counted", "shared", "invalid", undefined];
    expect(spans.map((span) => span.attributes[INTEREST_ANSWER_OUTCOME_ATTRIBUTE])).toEqual(outcomes);
    expect(spans.map((span) => span.status.code)).toEqual([SpanStatusCode.UNSET, SpanStatusCode.UNSET, SpanStatusCode.UNSET, SpanStatusCode.ERROR]);

    const logged = records.getFinishedLogRecords();
    expect(logged.map((record) => record.eventName)).toEqual(Array.from({ length: 4 }, () => INTEREST_ANSWER_KEY));
    expect(logged.map((record) => record.severityText)).toEqual(["INFO", "WARN", "WARN", "ERROR"]);
    expect(logged.map((record) => record.attributes[INTEREST_ANSWER_OUTCOME_ATTRIBUTE])).toEqual(outcomes);
    expect(logged[3]!.attributes["error.type"]).toBe("TypeError");
    // Each record is in the trace of the span of its call.
    const ids = (await capture.spanExporter.getFinishedSpans()).filter((span) => span.name === INTEREST_ANSWER_KEY).map((span) => span.spanContext().spanId);
    expect(logged.map((record) => record.spanContext?.spanId)).toEqual(ids);

    const text = JSON.stringify((await collectReadings(reader, T0)).readings);
    for (const part of [INTEREST_ANSWER_DURATION_METRIC, INTEREST_ANSWER_KEY, "counted", "shared", "invalid", "TypeError"]) expect(text).toContain(part);
    for (const signal of [text, JSON.stringify(spans.map((span) => [span.attributes, span.status, span.events])), JSON.stringify(logged.map((record) => [record.body, record.attributes]))]) expect(signal).not.toContain("secret-");
  } finally {
    await context.shutdown();
  }
});
