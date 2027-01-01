import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SourceId } from "@mark1russell7/alerts";
import { REQUEST_TIME_WINDOW, REQUEST_TIMES_NEEDED, type RequestEnd } from "@mark1russell7/alerts-fetch";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { afterEach, describe, expect, it } from "vitest";
import { measuredLimits, openRequestTimes, REQUEST_COUNT_METRIC, REQUEST_DURATION_METRIC, REQUEST_FAULT_EVENT, REQUEST_LIMIT_METRIC, REQUEST_LIMIT_RESERVE, REQUEST_OPTIONAL_ATTRIBUTE, REQUEST_OUTCOME_ATTRIBUTE, REQUEST_SENT_ATTRIBUTE, REQUEST_SOURCE_ATTRIBUTE, REQUEST_WAIT_METRIC, requestSignals, REQUEST_TIMES_FILE, REQUEST_TIMES_FORMAT, SOURCE_TRANSPORT_LIMIT } from "./request-times.ts";
import { VALUE_WINDOW_SAVE_EVERY } from "./value-window.ts";

const SOURCE = "feed" as SourceId;
const OTHER = "other" as SourceId;
const T0 = Date.UTC(2026, 11, 22, 12, 0, 0);
const HAND = 30_000;
const FETCH_LIMIT = 60_000;

const folders: string[] = [];
const pathOf = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "alerts-request-times-"));
  folders.push(folder);
  return join(folder, REQUEST_TIMES_FILE);
};
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("the file of the request times", () => {
  it("keeps the times and the requests with no answer across a start, in a file that only its user reads", () => {
    const path = pathOf();
    const times = openRequestTimes(path);
    times.note(SOURCE, 1200, T0);
    times.note(SOURCE, null, T0 + 1);
    times.note(OTHER, 5, T0 + 2);
    expect(() => statSync(path)).toThrow();
    times.close();
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ format: REQUEST_TIMES_FORMAT, times: { [SOURCE]: [1200, null], [OTHER]: [5] } });
    expect(openRequestTimes(path).times(SOURCE)).toEqual([1200, null]);
  });

  it("writes at the first note after the save time", () => {
    const path = pathOf();
    const times = openRequestTimes(path);
    times.note(SOURCE, 1, T0);
    times.note(SOURCE, 2, T0 + VALUE_WINDOW_SAVE_EVERY);
    expect(openRequestTimes(path).times(SOURCE)).toEqual([1, 2]);
  });

  it("keeps the window of the limit, and ignores a value that is not a time", () => {
    const times = openRequestTimes(undefined);
    for (let index = 0; index < REQUEST_TIME_WINDOW + 5; index += 1) times.note(SOURCE, index, T0);
    for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) times.note(SOURCE, bad, T0);
    expect(times.times(SOURCE)).toHaveLength(REQUEST_TIME_WINDOW);
    expect([times.times(SOURCE)[0], times.times(SOURCE).at(-1)]).toEqual([5, REQUEST_TIME_WINDOW + 4]);
  });

  it("starts empty from a file of another format, and tells the problem", () => {
    const path = pathOf();
    const problems: string[] = [];
    writeFileSync(path, JSON.stringify({ format: "alerts-canary-ages/1", ages: { [SOURCE]: [1] } }));
    expect(openRequestTimes(path, { onBad: (problem) => problems.push(problem) }).times(SOURCE)).toEqual([]);
    expect(problems).toEqual([`the file ${REQUEST_TIMES_FILE} is not a file of times`]);
  });
});

describe("measuredLimits", () => {
  const limitsWith = (count: number) => {
    const store = openRequestTimes(undefined);
    for (let index = 0; index < count; index += 1) store.note(SOURCE, null, T0);
    const reader = new PullMetricReader();
    const meter = new MeterProvider({ readers: [reader] }).getMeter("test");
    return { store, reader, limits: measuredLimits(store, { now: () => T0, fetchLimit: FETCH_LIMIT, meter }) };
  };

  it("keeps the hand limit until the times are enough, then ends before the limit of the fetch", () => {
    expect(limitsWith(REQUEST_TIMES_NEEDED - 1).limits.limit(SOURCE, HAND)).toBe(HAND);
    const { limits } = limitsWith(REQUEST_TIMES_NEEDED);
    expect(limits.limit(SOURCE, HAND)).toBe(FETCH_LIMIT - REQUEST_LIMIT_RESERVE);
    expect(limits.limit(SOURCE, 10_000)).toBe(20_000);
    expect(limits.limit(OTHER, HAND)).toBe(HAND);
    // The transport does not cut the longest measured limit.
    expect(SOURCE_TRANSPORT_LIMIT).toBeGreaterThan(FETCH_LIMIT);
  });

  it("notes an answer as its time and a timeout as no time", () => {
    const { store, limits } = limitsWith(0);
    limits.note(SOURCE, { ms: 700, answered: true });
    limits.note(SOURCE, { ms: HAND, answered: false });
    expect(store.times(SOURCE)).toEqual([700, null]);
  });

  it("records the limit in force by source", async () => {
    const { reader, limits } = limitsWith(REQUEST_TIMES_NEEDED);
    limits.limit(SOURCE, HAND);
    limits.limit(OTHER, HAND);
    const { readings } = await collectReadings(reader, T0);
    expect(Object.fromEntries(readings.map((reading) => [reading.series, reading.value]))).toEqual({
      [`${REQUEST_LIMIT_METRIC}{${REQUEST_SOURCE_ATTRIBUTE}="${SOURCE}"}`]: 55,
      [`${REQUEST_LIMIT_METRIC}{${REQUEST_SOURCE_ATTRIBUTE}="${OTHER}"}`]: 30,
    });
  });
});

describe("requestSignals", () => {
  const end = (part: Partial<RequestEnd>): RequestEnd => ({ source: SOURCE, host: "feed.test", kind: "ok", sent: true, ms: 700, waitedMs: 0, optional: false, ...part });

  it("counts each end of a request, and gives its wait and its time by source and outcome", async () => {
    const reader = new PullMetricReader();
    const signals = requestSignals({ meter: new MeterProvider({ readers: [reader] }).getMeter("test") });
    signals.onRequest?.(end({ status: 200, waitedMs: 250 }));
    signals.onRequest?.(end({ kind: "timeout", ms: 55_000 }));
    // A request of a host that rests did not go to its server: it has a wait and no time.
    signals.onRequest?.(end({ kind: "rate-limited", sent: false, ms: 0, optional: true }));
    const { readings } = await collectReadings(reader, T0);
    const values = Object.fromEntries(readings.map((reading) => [reading.series, reading.value]));
    const labels = (kind: string): string => `{${REQUEST_OUTCOME_ATTRIBUTE}="${kind}",${REQUEST_SOURCE_ATTRIBUTE}="${SOURCE}"}`;
    const counted = (kind: string, sent: boolean, optional: boolean): string =>
      `${REQUEST_COUNT_METRIC}{${REQUEST_OPTIONAL_ATTRIBUTE}=${optional},${REQUEST_OUTCOME_ATTRIBUTE}="${kind}",${REQUEST_SENT_ATTRIBUTE}=${sent},${REQUEST_SOURCE_ATTRIBUTE}="${SOURCE}"}`;
    expect(values).toEqual({
      [counted("ok", true, false)]: 1,
      [counted("timeout", true, false)]: 1,
      [counted("rate-limited", false, true)]: 1,
      [`${REQUEST_WAIT_METRIC}.count${labels("ok")}`]: 1,
      [`${REQUEST_WAIT_METRIC}.sum${labels("ok")}`]: 0.25,
      [`${REQUEST_WAIT_METRIC}.count${labels("timeout")}`]: 1,
      [`${REQUEST_WAIT_METRIC}.sum${labels("timeout")}`]: 0,
      [`${REQUEST_WAIT_METRIC}.count${labels("rate-limited")}`]: 1,
      [`${REQUEST_WAIT_METRIC}.sum${labels("rate-limited")}`]: 0,
      [`${REQUEST_DURATION_METRIC}.count${labels("ok")}`]: 1,
      [`${REQUEST_DURATION_METRIC}.sum${labels("ok")}`]: 0.7,
      [`${REQUEST_DURATION_METRIC}.count${labels("timeout")}`]: 1,
      [`${REQUEST_DURATION_METRIC}.sum${labels("timeout")}`]: 55,
    });
  });

  it("gives one log record for a fault in a function of the requests", () => {
    const records = new InMemoryLogRecordExporter();
    const logger = new LoggerProvider({ processors: [new SimpleLogRecordProcessor({ exporter: records })] }).getLogger("test");
    requestSignals({ logger }).onFault?.({ source: SOURCE, at: "note", error: new TypeError("the disk is full") });
    expect(records.getFinishedLogRecords().map(({ eventName, severityText, body, attributes }) => ({ eventName, severityText, body, attributes }))).toEqual([
      {
        eventName: REQUEST_FAULT_EVENT,
        severityText: "WARN",
        body: `The function note of the requests of ${SOURCE} threw, and the requests go on without it: the disk is full`,
        attributes: { [REQUEST_SOURCE_ATTRIBUTE]: SOURCE, "code.function.name": "note", "exception.type": "TypeError", "exception.message": "the disk is full", "exception.stacktrace": expect.stringContaining("request-times.test.ts") },
      },
    ]);
  });
});
