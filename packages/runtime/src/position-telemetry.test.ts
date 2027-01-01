import { CONFIG_FORMAT, type AlertConfig, type PersonId, type PlaceId } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { embeddedProcess, service } from "@mark1russell7/service";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { metrics } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { ms, seconds } from "@procedures/client";
import { expect, it } from "vitest";
import { createPositionIntake, POSITION_KEY, POSITION_OUTCOME_ATTRIBUTE } from "./position-intake.ts";
import { CALL_DURATION_METRIC } from "./procedure-signals.ts";
import { runtimeHost } from "./procedures-host.ts";
import { startTelemetry } from "./telemetry.ts";

// This test has its own file: the first logger and the first meter of a process keep their provider.
const T0 = Date.UTC(2026, 10, 24, 18, 0);
const MOVING = "place-moving" as PlaceId;
const TOKEN = "made-up-token-of-the-operator-of-this-test-0123456789";
const CONFIG: AlertConfig = {
  format: CONFIG_FORMAT,
  places: [{ id: MOVING, label: "Phone", codes: [{ system: "state", code: "TX" }], bufferKm: 5, moving: { device: "ph", maxAgeMinutes: 30 } }],
  people: [{ watch: { person: "person-1" as PersonId, places: [MOVING], rules: [] } }],
  contacts: [],
  policies: [],
};
const fix = (fields: object = {}): object => ({ _type: "location", lat: 28.301234, lon: -98.551234, acc: 50, tst: T0 / 1000, tid: "ph", ...fields });

it("gives each call a span, a log record and the histogram with its outcome, and none of them holds a position", async () => {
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
  metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
  const intake = createPositionIntake({ config: CONFIG });
  const host = runtimeHost({ tell: { intake: { take: () => ({ persons: 0, link: "none" }), drain: () => [] }, token: TOKEN, port: 0, position: intake } });
  const builder = service("position-telemetry-test")
    .readiness({ type: "debounce", interval: seconds(5), failAfter: 3, recoverAfter: 1 })
    .liveness({ type: "window", failAfter: seconds(45) })
    .startup(seconds(10))
    .phase("fail readiness", ms(10))
    .phase("stop intake", ms(500))
    .phase("drain", ms(1000))
    .phase("close transports", ms(500))
    .phase("stop the poller", ms(100))
    .phase("tear down dependencies", ms(500))
    .phase("close the health server", ms(100))
    .cooperativeWindow(ms(500))
    .onRepeatSignal("ignore");
  const life = await host.declare(builder).run({ process: embeddedProcess() });
  try {
    const { address } = host.info.endpoints().find((endpoint) => endpoint.type === "http")!;
    const url = `http://127.0.0.1:${new URL(address).port}/tell/alerts/position`;
    const send = async (body: object): Promise<number> => {
      const answer = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`phone:${TOKEN}`).toString("base64")}` }, body: JSON.stringify(body) });
      await answer.arrayBuffer();
      return answer.status;
    };
    expect(await send(fix())).toBe(200);
    expect(intake.fixes().get(MOVING)?.at).toEqual([-98.551234, 28.301234]);
    expect(await send(fix({ acc: 900_000, tst: T0 / 1000 + 60 }))).toBe(200);
    expect(intake.refusals().size).toBe(1);
    expect(await send(fix({ tst: "28.301234" }))).toBe(400);
    expect(await send(fix({ tid: "xx" }))).toBe(400);

    const spans = await capture.spans();
    const calls = spans.filter((span) => span.name === POSITION_KEY);
    const outcomes = ["kept", "accuracy", "invalid", "unknown"];
    expect(calls.map((span) => span.attributes)).toEqual(outcomes.map((outcome) => ({ "rpc.method": POSITION_KEY, [POSITION_OUTCOME_ATTRIBUTE]: outcome })));
    const logged = records.getFinishedLogRecords().filter((record) => record.eventName === POSITION_KEY);
    expect(logged.map((record) => [record.severityText, record.spanContext?.spanId])).toEqual(calls.map((span, index) => [index === 0 ? "INFO" : "WARN", span.spanContext().spanId]));
    const readings = JSON.stringify((await collectReadings(reader, T0)).readings);
    for (const part of [CALL_DURATION_METRIC, ...outcomes]) expect(readings).toContain(part);
    const signals = JSON.stringify([
      spans.map((span) => [span.name, span.attributes, span.events, span.status]),
      records.getFinishedLogRecords().map((record) => [record.eventName, record.body, record.attributes]),
      readings,
    ]);
    for (const part of ["98.55", "28.30", MOVING, TOKEN]) expect(signals).not.toContain(part);
  } finally {
    await life.shutdown("the test ended");
    expect(await life.done).toBe(0);
    await context.shutdown();
    metrics.disable();
  }
});
