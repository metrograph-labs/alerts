/**
 * The context gate of the procedures host of the runtime: the propagation gate of `@mark1russell7/rigor-testkit/propagation`.
 *
 * One id of each common context key of `@mark1russell7/otel-ts` goes from a caller to each listener that has a token:
 *
 * - The exchange: the client of another copy (`exchangeCall`) with the token of the exchange.
 * - The intake: the client of the operator (`tellCall`) with the token of the intake.
 *
 * The part of the runtime behind each listener runs the handler of the gate in the call. The gate then reads the records of the
 * call. The span and the log record of the handler have the id and the trace of the caller, and no metric point has the id.
 * The gate also runs a broken copy of each transport, which drops the context. That copy must fail.
 *
 * The API has no token. Thus it takes the trace context of its caller, and no id. Its gate has its value in the W3C `tracestate`.
 *
 * The report of each key goes to the summary of the CI job (`GITHUB_STEP_SUMMARY`), also when the gate fails.
 */
import { randomBytes } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realClock, wallClock } from "@mark1russell7/algebra/clock";
import { HISTORY_FORMAT, type CopyPeer, type SourceId } from "@mark1russell7/alerts";
import { COMMON_CONTEXT_KEYS, contextValue, withContext, withInternalCall } from "@mark1russell7/otel-ts/context";
import type { NodeLoggerProvider, NodeMeterProvider } from "@mark1russell7/otel-ts/node/context";
import { exportLoggerProvider, exportMeterProvider } from "@mark1russell7/otel-ts/node/export";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { formatPropagationReport, propagationGate, type PropagationCapture, type PropagationReport, type PropagationTransport } from "@mark1russell7/rigor-testkit/propagation";
import { embeddedProcess, service } from "@mark1russell7/service";
import { context, createTraceState, propagation, ROOT_CONTEXT, trace, TraceFlags } from "@opentelemetry/api";
import { AggregationTemporality, InMemoryMetricExporter } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { ms, seconds } from "@procedures/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { EXCHANGE_FORMAT } from "./exchange.ts";
import { EXCHANGE_BASE_PATH, EXCHANGE_TOKEN_LENGTH, exchangeCall } from "./exchange-http.ts";
import { createLoop } from "./loop.ts";
import { runtimeHost } from "./procedures-host.ts";
import type { Pass } from "./runtime.ts";
import { startTelemetry } from "./telemetry.ts";
import { TELL_BASE_PATH, TELL_TOKEN_LENGTH, tellCall } from "./tell-intake.ts";

const EXCHANGE_TOKEN = "fake-exchange-token-".padEnd(EXCHANGE_TOKEN_LENGTH, "0");
const TELL_TOKEN = "fake-tell-token-".padEnd(TELL_TOKEN_LENGTH, "1");
/** The key of the gate of the API: an entry of the W3C `tracestate`. */
const STATE_KEY = "alertsgate";
const KEYS = [...COMMON_CONTEXT_KEYS.rules.keys()];

/** The capture of rigor-testkit. The context of the runtime exports to it. */
const capture = captureTelemetry({ sdk: "external" });
/** The exporter of the metrics. The provider of the export has the rule that keeps an id out of each metric point. */
const metricExporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
let loggers: NodeLoggerProvider | undefined;
let meters: NodeMeterProvider | undefined;
const stops: (() => unknown)[] = [];
/** The handler of the gate for the call in progress. The part of the runtime behind the listener runs it. */
let handler: (() => Promise<void>) | undefined;
/** The end of the handler. The parts of the exchange and of the intake give their answer with no wait, thus the call waits for it. */
let handled: Promise<void> | undefined;
/** The address of each listener. */
const at = { exchange: "", tell: "", api: "" };

/** This function runs the handler of the gate in the context of the call. */
const runHandler = (): Promise<void> => (handled = handler?.() ?? Promise.resolve());

/** The records of a call, after a flush of the providers of the export. */
const records: PropagationCapture = {
  spans: () => capture.spans(),
  logRecords: async () => {
    await loggers?.forceFlush();
    return capture.logRecords();
  },
  metricPoints: async () => {
    await meters?.forceFlush();
    return metricExporter
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics.flatMap((scope) => scope.metrics.flatMap((metric) => metric.dataPoints.map((point) => ({ name: metric.descriptor.name, attributes: point.attributes })))));
  },
  reset: async () => {
    await loggers?.forceFlush();
    await meters?.forceFlush();
    metricExporter.reset();
    capture.spanExporter.reset();
    capture.logExporter.reset();
  },
};

beforeAll(async () => {
  // The runtime makes these two providers from its settings file (`runtimeExport`). The test gives them its own exporters.
  const loggerFactory = exportLoggerProvider({ env: {}, exporter: capture.logExporter });
  const meterFactory = exportMeterProvider({ env: {}, exporter: metricExporter });
  const telemetry = startTelemetry({
    version: "0.0.0-test",
    copy: "copy-a",
    spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
    ...(meterFactory === undefined ? {} : { meterProvider: (resource) => (meters = meterFactory(resource)) }),
    ...(loggerFactory === undefined ? {} : { loggerProvider: (resource) => (loggers = loggerFactory(resource)) }),
    env: {},
  });
  stops.push(() => telemetry.shutdown());
  const wall = wallClock();
  const loop = createLoop({ clock: realClock, wall, times: { passLimit: 1000, retryBase: 1000, retryCap: 1000 }, pass: async (): Promise<Pass> => ({ at: wall.now(), fetched: ["nws-api" as SourceId], view: {} as Pass["view"], conflicts: [], wakeAt: wall.now() + 60_000 }) });
  const host = runtimeHost({
    exchange: {
      source: {
        runtime: {
          share: (after) => {
            void runHandler();
            return { format: EXCHANGE_FORMAT, copy: "copy-b", log: "started:run-b", after, next: after, head: after, items: [] };
          },
        },
        clock: wall,
        configHash: "0".repeat(64),
      },
      token: EXCHANGE_TOKEN,
      listen: { host: "127.0.0.1", port: 0 },
    },
    tell: {
      intake: {
        take: () => {
          void runHandler();
          return { persons: 1, link: "none" };
        },
        drain: () => [],
      },
      token: TELL_TOKEN,
      port: 0,
    },
    api: {
      port: 0,
      loop,
      history: async (since) => {
        await runHandler();
        return { format: HISTORY_FORMAT, at: null, since, next: null, incidents: [], regions: [] };
      },
    },
  });
  const svc = service("context-gate-test")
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
  const life = await host.declare(svc).run({ process: embeddedProcess() });
  stops.push(() => life.shutdown("the test ended"));
  const addresses = host.info.endpoints().filter((endpoint) => endpoint.type === "http").map((endpoint) => endpoint.address);
  const one = (test: (address: string) => boolean): string => {
    const address = addresses.find(test);
    if (address === undefined) throw new Error("The host has no endpoint for a part.");
    return address;
  };
  at.exchange = one((address) => address.endsWith(EXCHANGE_BASE_PATH)).slice(0, -EXCHANGE_BASE_PATH.length);
  at.tell = one((address) => address.endsWith(TELL_BASE_PATH));
  at.api = one((address) => new URL(address).pathname === "/");
});

afterAll(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

/** This function gives the headers of the active context, as the propagator of the program writes them on an internal call. */
const headersNow = (): Record<string, string> => {
  const headers: Record<string, string> = {};
  withInternalCall(() => propagation.inject(context.active(), headers));
  return headers;
};

/** This function makes a transport of the gate: `send` calls one listener, and the part behind it runs the handler. */
const transport = (name: string, send: () => Promise<unknown>): PropagationTransport => ({
  name,
  call: async (run) => {
    handler = run;
    handled = undefined;
    try {
      await send();
      if (handled === undefined) throw new Error("the call did not reach its part");
      await handled;
    } finally {
      handler = undefined;
    }
  },
});

const exchange = transport("exchange", () => {
  const peer: CopyPeer = { id: "copy-b", url: at.exchange };
  return exchangeCall({ token: EXCHANGE_TOKEN })(peer, { after: 0 }, AbortSignal.timeout(5000));
});
const intake = transport("intake", () => tellCall({ port: Number(new URL(at.tell).port), token: TELL_TOKEN })({ class: "needs-you", item: "gate", text: "The gate asks." }));
const api = transport("api", async () => {
  const reply = await fetch(new URL("/history", at.api), { headers: headersNow() });
  if (reply.status !== 200) throw new Error(`the route gave ${String(reply.status)}`);
});

const gate = (key: string, transports: readonly PropagationTransport[]): Promise<PropagationReport> =>
  propagationGate({ key, transports, capture: records, withValue: (name, value, fn) => withContext({ [name]: value }, fn), readValue: (name) => contextValue(name) });

/** This function adds the report of one key to the summary of the CI job. With no summary file it does nothing. */
const summarize = (report: PropagationReport): void => {
  const file = process.env["GITHUB_STEP_SUMMARY"];
  if (file) appendFileSync(file, `${formatPropagationReport(report)}\n\n`);
};

describe("the context gate of the procedures host", () => {
  it.each(KEYS)("carries %s of a caller with a token to the spans and the logs of its call, and to no metric point", async (key) => {
    const report = await gate(key, [exchange, intake]);
    summarize(report);
    expect(report.lines.map((line) => [line.transport, line.verdict]), formatPropagationReport(report)).toEqual([
      ["exchange", "pass"],
      ["intake", "pass"],
    ]);
    expect(report.ok).toBe(true);
  });

  it("carries the trace context of a caller of the API to the handler", async () => {
    const report = await propagationGate({
      key: STATE_KEY,
      transports: [api],
      capture: records,
      // The value is one of a few gate values, so it has a low cardinality.
      cardinality: "low",
      withValue: (key, value, fn) => {
        const ids = { traceId: randomBytes(16).toString("hex"), spanId: randomBytes(8).toString("hex"), traceFlags: TraceFlags.SAMPLED, isRemote: true };
        return context.with(trace.setSpanContext(ROOT_CONTEXT, { ...ids, traceState: createTraceState(`${key}=${value}`) }), fn);
      },
      readValue: (key) => trace.getSpanContext(context.active())?.traceState?.get(key),
    });
    summarize(report);
    // The runtime copies the ids of the baggage to its records, and no entry of the trace state. Thus these two claims do not apply.
    const notApplicable = [`the span of the handler has no attribute ${STATE_KEY}=`, `the log record of the handler has no attribute ${STATE_KEY}=`];
    const faults = report.lines.flatMap((line) => line.faults).filter((fault) => !notApplicable.some((text) => fault.startsWith(text)));
    expect(report.lines.map((line) => line.transport)).toEqual(["api"]);
    expect(faults, formatPropagationReport(report)).toEqual([]);
  });

  it("takes no id from a caller of the API, because the API has no token", async () => {
    let read: string | undefined = "no read";
    await withContext({ "enduser.id": "person-1" }, () =>
      api.call?.(async () => {
        read = contextValue("enduser.id");
      }),
    );
    expect(read).toBeUndefined();
  });

  it("writes the report of a key to the summary of the CI job", async () => {
    const folder = mkdtempSync(join(tmpdir(), "context-gate-"));
    const file = join(folder, "summary.md");
    vi.stubEnv("GITHUB_STEP_SUMMARY", file);
    try {
      const report = await gate("request.id", [exchange]);
      summarize(report);
      expect(readFileSync(file, "utf8")).toBe(`${formatPropagationReport(report)}\n\n`);
    } finally {
      vi.unstubAllEnvs();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
