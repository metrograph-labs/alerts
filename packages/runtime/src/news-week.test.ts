import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newsSpendQuota, NEWS_SPEND_KEY, quotaSpendStore } from "@mark1russell7/alerts-source-news";
import { embeddedProcess, service } from "@mark1russell7/service";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind } from "@opentelemetry/api";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { ms, seconds } from "@procedures/client";
import { memoryQuotaStore, quotaGate } from "polite-crawler/api";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createAckIntake } from "./ack-intake.ts";
import { envelope, type RuntimeEvent } from "./events.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { createNewsWeek, NEWS_WEEK_COUNT_ATTRIBUTE, NEWS_WEEK_DAYS, NEWS_WEEK_KEY, NEWS_WEEK_OUTCOME_ATTRIBUTE, NEWS_WEEK_REFUSAL, NEWS_WEEK_UNPLACED_ATTRIBUTE, newsWeekCall } from "./news-week-call.ts";
import { NEWS_WEEK_MAX, newsMonthSpend, readNewsWeek } from "./news-week.ts";
import { CALL_DURATION_METRIC } from "./procedure-signals.ts";
import { runtimeHost } from "./procedures-host.ts";
import { startTelemetry } from "./telemetry.ts";

const T0 = Date.UTC(2026, 3, 10, 12, 0, 0);
const HOUR = 3_600_000;
const NEWS_WEEK = NEWS_WEEK_DAYS * 24 * HOUR;
const WINDOW = { from: T0 - NEWS_WEEK, to: T0 };

let folder: string;
let path: string;
let log: RuntimeLog;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "alerts-news-week-"));
  path = join(folder, "runtime.sqlite");
  log = openRuntimeLog(path);
});
afterEach(() => {
  log.close();
  rmSync(folder, { recursive: true, force: true });
});

const report = (id: string, sent: number, kind: string, probability: number) => ({
  id,
  sent,
  kind: { code: kind, label: "Flood" },
  headline: "Flood in a river valley town",
  description: "Title: secret-title",
  web: "https://example.org/secret-article",
  areas: [{ type: "circle", center: [10, 50], radiusKm: 25 }],
  parameters: { probability: [String(probability)], decider: ["haiku"] },
});
const fetched = (at: number, source: string, reports: readonly object[], failed = false, problems: readonly object[] = []): RuntimeEvent =>
  ({ ...envelope("fetch", `fetch:${source}:${String(at)}`, at), record: { source, at, took: 10, fresh: reports.length, fatal: 0, ...(failed ? { failure: { kind: "network", message: "no route" } } : {}) }, reports, problems }) as unknown as RuntimeEvent;

it("gives the kind, the place and the probability of each report of the news source in the window, and no text of an article", () => {
  log.appendAll(
    [
      fetched(T0 - NEWS_WEEK - HOUR, "news", [report("old", T0 - NEWS_WEEK - HOUR, "met.flood", 0.9)]),
      fetched(T0 - 5 * HOUR, "news", [report("one", T0 - 6 * HOUR, "met.flood", 0.7), report("two", T0 - 6 * HOUR, "met.tornado", 0.6)]),
      fetched(T0 - 4 * HOUR, "other", [report("other", T0 - 4 * HOUR, "met.flood", 0.9)]),
      fetched(T0 - 3 * HOUR, "news", [report("one", T0 - 6 * HOUR, "met.flood", 0.8)]),
      fetched(T0 - 2 * HOUR, "news", [], true),
      fetched(T0 - HOUR, "news", [], false, [{ path: "reading.point", message: "no place: the reading has no point", fatal: false }, { path: "reading.kind", message: "a bad kind", fatal: true }]),
      fetched(T0 - HOUR, "newspaper", [report("near", T0, "met.flood", 0.9)]),
      fetched(T0, "news", [report("late", T0, "met.flood", 0.9)]),
    ],
    () => undefined,
  );
  const record = readNewsWeek(path, WINDOW, 1.25);
  const common = { at: new Date(T0 - 6 * HOUR).toISOString(), headline: "Flood in a river valley town", center: [10, 50], decider: "haiku" };
  expect(record).toEqual({
    format: "news-week/1",
    from: new Date(WINDOW.from).toISOString(),
    to: new Date(T0).toISOString(),
    read: true,
    fetches: 4,
    failures: 1,
    unplaced: 1,
    problems: 1,
    reports: [
      { ...common, kind: "met.flood", probability: 0.8 },
      { ...common, kind: "met.tornado", probability: 0.6 },
    ],
    older: 0,
    kinds: { "met.flood": 1, "met.tornado": 1 },
    monthSpend: 1.25,
  });
  expect(JSON.stringify(record)).not.toContain("secret-");
});

it("tells that a window with no fetch, or with failed fetches only, proves nothing", () => {
  expect(readNewsWeek(path, WINDOW)).toMatchObject({ read: false, fetches: 0, reports: [] });
  log.appendAll([fetched(T0 - 2 * HOUR, "news", [], true)], () => undefined);
  expect(readNewsWeek(path, WINDOW)).toMatchObject({ read: false, fetches: 1, failures: 1 });
  expect(readNewsWeek(path, WINDOW)).not.toHaveProperty("monthSpend");
});

it("reads the spend that the news reader wrote to the store of the quotas", () => {
  const store = memoryQuotaStore();
  const spend = quotaSpendStore(quotaGate(newsSpendQuota(5), { key: NEWS_SPEND_KEY, store, now: () => T0 - HOUR }));
  const hold = spend.hold(0.5, T0 - HOUR);
  spend.settle(hold!, 0.125);
  expect(newsMonthSpend(store, 5, T0)).toBe(0.125);
});

it("has a bound for the reports, and counts the others", () => {
  log.appendAll([fetched(T0 - HOUR, "news", Array.from({ length: NEWS_WEEK_MAX + 3 }, (_, index) => report(`report-${String(index)}`, T0 - HOUR, "met.flood", 0.9)))], () => undefined);
  const record = readNewsWeek(path, WINDOW);
  expect([record.reports.length, record.older, record.kinds]).toEqual([NEWS_WEEK_MAX, 3, { "met.flood": NEWS_WEEK_MAX + 3 }]);
});

it("gives the record over the procedure with the token of the operator only, and each call has its signals with no place", async () => {
  const TOKENS = { tell: "made-up-token-of-the-operator-of-this-test-0123456789", ack: "made-up-token-of-the-links-of-this-test-0123456789-ab" };
  log.appendAll([fetched(T0 - HOUR, "news", [report("one", T0 - HOUR, "met.flood", 0.7)])], () => undefined);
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
  let now = T0;
  const newsWeek = createNewsWeek({ meter: new MeterProvider({ readers: [reader] }).getMeter("test"), now: () => now, read: async (from, to) => readNewsWeek(path, { from, to }) });
  const host = runtimeHost({ tell: { intake: { take: () => ({ persons: 0, link: "none" }), drain: () => [] }, token: TOKENS.tell, port: 0, ack: createAckIntake({ acknowledge: () => "unknown" }), ackToken: TOKENS.ack, newsWeek } });
  const builder = service("news-week-test")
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
    const port = Number(new URL(host.info.endpoints().find((endpoint) => endpoint.type === "http")!.address).port);
    const week = newsWeekCall({ port, token: TOKENS.tell });
    expect(await week()).toEqual({ ok: true, ...readNewsWeek(path, WINDOW) });
    expect(await week({ days: 0 })).toEqual({ ok: false, reason: "invalid", message: NEWS_WEEK_REFUSAL });
    now = T0 + 30 * 24 * HOUR;
    expect(await week({ days: 1 })).toMatchObject({ ok: true, read: false });
    await expect(newsWeekCall({ port, token: TOKENS.ack })()).rejects.toThrow();

    const spans = (await capture.spans()).filter((span) => span.name === NEWS_WEEK_KEY && span.kind === SpanKind.SERVER);
    const counts = (count: number) => ({ [NEWS_WEEK_COUNT_ATTRIBUTE]: count, [NEWS_WEEK_UNPLACED_ATTRIBUTE]: 0 });
    expect(spans.map((span) => span.attributes)).toEqual([
      { "rpc.method": NEWS_WEEK_KEY, [NEWS_WEEK_OUTCOME_ATTRIBUTE]: "read", ...counts(1) },
      { "rpc.method": NEWS_WEEK_KEY, [NEWS_WEEK_OUTCOME_ATTRIBUTE]: "invalid" },
      { "rpc.method": NEWS_WEEK_KEY, [NEWS_WEEK_OUTCOME_ATTRIBUTE]: "empty", ...counts(0) },
    ]);
    const logged = records.getFinishedLogRecords().filter((record) => record.eventName === NEWS_WEEK_KEY);
    expect(logged.map((record) => [record.severityText, record.spanContext?.spanId])).toEqual(spans.map((span, index) => [index === 0 ? "INFO" : "WARN", span.spanContext().spanId]));
    const signals = JSON.stringify([spans.map((span) => span.attributes), logged.map((record) => [record.body, record.attributes]), (await collectReadings(reader, T0)).readings]);
    expect(signals).toContain(CALL_DURATION_METRIC);
    expect(signals).not.toContain("river valley");
  } finally {
    await life.shutdown("the test ended");
    await context.shutdown();
  }
});
