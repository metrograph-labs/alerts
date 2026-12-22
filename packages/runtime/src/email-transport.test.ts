import { emailFailure, type EmailRaw, type EmailTransport } from "@mark1russell7/alerts-channel-email";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { EMAIL_DURATION_METRIC, EMAIL_SPAN, tracedEmailTransport } from "./email-transport.ts";
import { startTelemetry } from "./telemetry.ts";

// Made-up addresses of the reserved domain example.com (RFC 2606). No real person has them.
const TO = "alert.reader@example.com";
const FROM = "alerts.sender@example.com";
const RAW: EmailRaw = { envelope: { from: FROM, to: [TO] }, id: "<key-1@example.com>", text: "Subject: Flood warning\r\n\r\nMove to high ground." };
const SERVER = { host: "smtp.example.test", port: 465 };

describe("the signals of the email channel", () => {
  it("gives each send a client span and a measure with its failure, and no address and no text", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const context = startTelemetry({ version: "0.0.0-test", copy: "copy-a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    const reader = new PullMetricReader();
    const meter = new MeterProvider({ readers: [reader] }).getMeter("test");
    const refusal = Object.assign(new Error(`550 no mailbox ${TO}`), { responseCode: 550 });
    const answers: (() => ReturnType<EmailTransport>)[] = [
      () => Promise.resolve({ accepted: [TO], rejected: [] }),
      () => Promise.resolve({ accepted: [], rejected: [TO] }),
      () => Promise.reject(refusal),
      () => {
        throw Object.assign(new Error("slow"), { code: "ETIMEDOUT" });
      },
    ];
    try {
      const calls: number[] = [];
      const transport = tracedEmailTransport(SERVER, (_raw, { timeoutMs }) => (calls.push(timeoutMs), answers.shift()!()), { meter });
      // The answer and the error of the transport do not change.
      expect(await transport(RAW, { timeoutMs: 7 })).toEqual({ accepted: [TO], rejected: [] });
      expect(await transport(RAW, { timeoutMs: 7 })).toEqual({ accepted: [], rejected: [TO] });
      await expect(transport(RAW, { timeoutMs: 7 })).rejects.toBe(refusal);
      expect(emailFailure(await transport(RAW, { timeoutMs: 7 }).catch((error: unknown) => error)).kind).toBe("timeout");
      expect(calls).toEqual([7, 7, 7, 7]);

      const spans = (await capture.spans()).filter((span) => span.name === EMAIL_SPAN);
      expect(spans.map((span) => [span.kind, span.attributes["server.address"], span.attributes["server.port"], span.attributes["error.type"], span.status.code])).toEqual([
        [SpanKind.CLIENT, "smtp.example.test", 465, undefined, SpanStatusCode.UNSET],
        [SpanKind.CLIENT, "smtp.example.test", 465, "refused", SpanStatusCode.ERROR],
        [SpanKind.CLIENT, "smtp.example.test", 465, "refused", SpanStatusCode.ERROR],
        [SpanKind.CLIENT, "smtp.example.test", 465, "timeout", SpanStatusCode.ERROR],
      ]);
      const { readings } = await collectReadings(reader, Date.UTC(2026, 11, 1));
      const signals = JSON.stringify([readings, spans.map((span) => [span.name, span.attributes, span.events, span.status])]);
      for (const part of [EMAIL_DURATION_METRIC, "refused", "timeout"]) expect(signals).toContain(part);
      for (const part of ["example.com", "Flood", "ground"]) expect(signals).not.toContain(part);
    } finally {
      await context.shutdown();
    }
  });
});
