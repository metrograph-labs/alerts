import type { AckPressReading } from "@mark1russell7/alerts-channel-twilio";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { expect, it } from "vitest";
import { ACK_PRESS_OUTCOME_ATTRIBUTE, ACK_PRESS_READ, ACK_PRESS_READ_METRIC, ackPressReads } from "./ack-press.ts";
import { startTelemetry } from "./telemetry.ts";

// This test has its own file: the first logger of a process keeps its provider.
const T0 = Date.UTC(2026, 3, 4, 17, 0, 0);
const CALL = `CA${"a".repeat(32)}`;
const SERVICE = `IS${"1".repeat(32)}`;

it("gives a span and the histogram for each read, one log record for a press and one for a run of failures, with no SID", async () => {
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
    let service: string | undefined;
    const answers: (AckPressReading | Error)[] = [{ ok: true }, { ok: false, message: `The read of ${CALL} failed.` }, new TypeError(`${SERVICE} is closed`), { ok: true, at: T0 }];
    const read = ackPressReads({
      meter,
      service: () => service,
      read: async () => {
        const answer = answers.shift()!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    expect(await read(CALL)).toMatchObject({ ok: false, message: expect.stringContaining("No good deploy") });
    service = SERVICE;
    expect(await read(CALL)).toEqual({ ok: true });
    expect(await read(CALL)).toMatchObject({ ok: false });
    // The reader does not throw, and the message of the error does not go on.
    expect(await read(CALL)).toEqual({ ok: false, message: "The read threw TypeError." });
    expect(await read(CALL)).toEqual({ ok: true, at: T0 });

    const outcomes = ["no-service", "none", "failed", "failed", "pressed"];
    const spans = (await capture.spans()).filter((span) => span.name === ACK_PRESS_READ);
    expect(spans.map((span) => span.attributes[ACK_PRESS_OUTCOME_ATTRIBUTE])).toEqual(outcomes);
    expect(spans.map((span) => span.status.code)).toEqual([SpanStatusCode.UNSET, SpanStatusCode.UNSET, SpanStatusCode.ERROR, SpanStatusCode.ERROR, SpanStatusCode.UNSET]);

    // The second failure of a run gives no record.
    const logged = records.getFinishedLogRecords();
    expect(logged.map((record) => [record.eventName, record.severityText, record.attributes[ACK_PRESS_OUTCOME_ATTRIBUTE]])).toEqual([
      [ACK_PRESS_READ, "WARN", "no-service"],
      [ACK_PRESS_READ, "WARN", "failed"],
      [ACK_PRESS_READ, "INFO", "pressed"],
    ]);
    // Each record is in the trace of the span of its read.
    const ids = capture.spanExporter.getFinishedSpans().filter((span) => span.name === ACK_PRESS_READ).map((span) => span.spanContext().spanId);
    expect(logged.map((record) => record.spanContext?.spanId)).toEqual([ids[0], ids[2], ids[4]]);

    const { readings } = await collectReadings(reader, T0);
    const text = JSON.stringify(readings);
    for (const part of [ACK_PRESS_READ_METRIC, ...outcomes, "TypeError"]) expect(text).toContain(part);
    for (const signal of [text, JSON.stringify(spans.map((span) => [span.attributes, span.status, span.events])), JSON.stringify(logged.map((record) => [record.body, record.attributes]))]) {
      expect(signal).not.toContain(CALL);
      expect(signal).not.toContain(SERVICE);
    }
  } finally {
    await context.shutdown();
  }
});
