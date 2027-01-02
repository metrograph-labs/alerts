import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseWebhookSecrets, sendWebhookEvent } from "@mark1russell7/alerts-channel-webhook";
import { embeddedProcess } from "@mark1russell7/service";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { metrics } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { expect, it } from "vitest";
import { CALL_DURATION_METRIC } from "./procedure-signals.ts";
import { startTelemetry } from "./telemetry.ts";
import { openRelay, relayTelemetry, RELAY_SERVICE_NAME } from "./webhook-relay-host.ts";
import { RELAY_KEY, RELAY_OUTCOME_ATTRIBUTE, relayedFetch } from "./webhook-relay.ts";

// This test has its own file: the first logger and the first meter of a process keep their provider.
const TOKEN = "fake-copy-token-".padEnd(32, "0");
const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
const OTHER = `whsec_${Buffer.alloc(32, 9).toString("base64")}`;
const secretsOf = (text: string) => {
  const parsed = parseWebhookSecrets(text);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.secrets;
};

it("gives each call of the relay a span, a log record and the histogram with its outcome, and none of them holds a URL, a text or a secret", async () => {
  const capture = captureTelemetry({ sdk: "external" });
  const records = new InMemoryLogRecordExporter();
  const context = startTelemetry({
    service: RELAY_SERVICE_NAME,
    version: "0.0.0-test",
    copy: "home",
    spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
    loggerProvider: (resource) => new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: records })] }),
    env: {},
  });
  const reader = new PullMetricReader();
  metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
  const statuses = [204, 500];
  const server = createServer((request, response) => void request.resume().on("end", () => response.writeHead(statuses.shift() ?? 204).end()));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/hooks/private-path`;
  const relay = await openRelay({ listen: { host: "127.0.0.1", port: 0 }, token: TOKEN, receiver: { url, secrets: secretsOf(SECRET) }, fetch, userAgent: "test", wall: () => Date.now() }, (declared) => declared.run({ process: embeddedProcess(), telemetry: false }));
  try {
    const through = relayedFetch({ relayUrl: new URL(relay.address).origin, token: TOKEN, direct: fetch });
    const send = (to: string, secret: string) => sendWebhookEvent({ secrets: secretsOf(secret), fetch: through }, { url: to, type: "alert.message", id: "key-of-a-person", data: { title: "A private title" } });
    await send(url, SECRET);
    await send(url, SECRET);
    await send(url, OTHER);
    await send(`${url}/other`, SECRET);
    await new Promise((resolve) => server.close(resolve));
    await send(url, SECRET);

    const spans = await capture.spans();
    const calls = spans.filter((span) => span.attributes[RELAY_OUTCOME_ATTRIBUTE] !== undefined);
    const outcomes: ReadonlyArray<readonly [string, number]> = [["delivered", 204], ["receiver-refused", 500], ["bad-signature", 401], ["other-receiver", 404], ["unreachable", 502]];
    expect(calls.map((span) => [span.name, span.attributes[RELAY_OUTCOME_ATTRIBUTE], span.attributes["http.response.status_code"]])).toEqual(outcomes.map((outcome) => [RELAY_KEY, ...outcome]));
    expect(new Set(calls.map((span) => span.resource.attributes["service.name"]))).toEqual(new Set([RELAY_SERVICE_NAME]));
    // The request to the receiver has a span of its own in the call. A refused request has none.
    const sends = spans.filter((span) => span.name === "POST" && calls.some((call) => call.spanContext().spanId === span.parentSpanContext?.spanId));
    expect(sends).toHaveLength(3);
    const logged = records.getFinishedLogRecords().filter((record) => record.eventName === RELAY_KEY);
    expect(logged.map((record) => [record.severityText, record.spanContext?.spanId])).toEqual(calls.map((span, index) => [index === 0 ? "INFO" : "WARN", span.spanContext().spanId]));
    const readings = JSON.stringify((await collectReadings(reader, Date.now())).readings);
    for (const part of [CALL_DURATION_METRIC, ...outcomes.map(([outcome]) => outcome)]) expect(readings).toContain(part);
    const own = [...calls, ...sends].map((span) => [span.name, span.attributes, span.events, span.status]);
    const signals = JSON.stringify([own, records.getFinishedLogRecords().map((record) => [record.eventName, record.body, record.attributes]), readings]);
    for (const part of ["private", "key-of-a-person", TOKEN, SECRET.slice(6), "127.0.0.1"]) expect(signals).not.toContain(part);
  } finally {
    await relay.stop();
    await context.shutdown();
    metrics.disable();
  }

  // No other step of the process sees the settings of the file in the environment, because a runtime that starts then keeps them.
  const home = await mkdtemp(join(tmpdir(), "alerts-relay-otel-"));
  await writeFile(join(home, "otel.env"), "OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:9\nOTEL_TRACES_EXPORTER=none\nOTEL_METRICS_EXPORTER=none\nOTEL_LOGS_EXPORTER=none\n");
  const env: NodeJS.ProcessEnv = { OTEL_LOGS_EXPORTER: "none" };
  let ended = false;
  const starting = relayTelemetry(home, "home", env).finally(() => (ended = true));
  const seen = new Set<string>();
  for (let step = 0; !ended; step += 1) {
    for (const name of Object.keys(env)) seen.add(name);
    await (step % 2 === 0 ? Promise.resolve() : new Promise((resolve) => setImmediate(resolve)));
  }
  const started = await starting;
  expect([...seen]).toEqual(["OTEL_LOGS_EXPORTER"]);
  expect(env).toEqual({ OTEL_LOGS_EXPORTER: "none" });
  await started.shutdown();
  await rm(home, { recursive: true });
});
