/**
 * This module holds the context of the traces of the runtime (AL-82). The runtime starts the entry `/node/context` of
 * `@mark1russell7/otel-ts`: the context of OpenTelemetry and a tracer provider with the resource of the service. That entry
 * loads no SDK of `@opentelemetry/sdk-node`, no exporter and no instrumentation. Thus a small machine pays only for the
 * context, and no span leaves the process.
 *
 * - Each pass is one span (`loop.ts`). Each line of the pass has the trace id and the span id of the pass (`output.ts`).
 * - A request to the API joins the trace of its `traceparent` header (`api.ts`).
 * - The context has no instrumentation of `fetch`. Thus a request to the server of another party gets no `traceparent`.
 * - The runtime exports its spans, its metrics and its log records only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value
 *   (`runtimeExport`). With no endpoint, it does not load the exporters. Thus a copy with no endpoint pays only for the context.
 *   A test gives a span processor, a meter provider or a logger provider with the exporter of its capture.
 * - With the export of the metrics, the runtime records the metrics of the Node runtime, for example the delay of the event
 *   loop (`nodejs.eventloop.delay.p99`). They feed the capacity model of the runtime.
 * - The file `otel.env` of the folder of the private files holds the settings of the export of this copy (`loadOtelEnv` of
 *   `@mark1russell7/otel-ts/node/env`). The runtime reads only its `OTEL_*` variables, and a variable of the environment stays.
 * - Each flip of the shared check and each up share goes to the log export as an event (AL-262, `emitUptime`). The first check of
 *   this copy gives the same events, with the id of the copy as the check (AL-303).
 * - Each line of the output goes to the log export too, with its level and its trace (`exportedLogger` of `output.ts`).
 */
import { readFile } from "node:fs/promises";
import { startNodeContext, type NodeContext, type NodeContextOptions } from "@mark1russell7/otel-ts/node/context";
import { withRuntimeMetrics, type StoppableTelemetry } from "@mark1russell7/otel-ts/node/env";
import { COVERAGE_KIND, HOLD_PARAMETER, STATUS_KIND, type Instant, type Report } from "@mark1russell7/alerts";
import { logs, metrics, SeverityNumber, type Logger, type LogRecord, type Meter } from "@opentelemetry/api";
import type { FlipEvent, UptimeEvent } from "./events.ts";

/** The name of the service in the resource of each span, and the name of the tracer of the runtime. */
export const SERVICE_NAME = "alerts-runtime";

/** This function gives the version of the runtime package, from its `package.json`. */
export async function runtimeVersion(): Promise<string> {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
  return typeof manifest.version === "string" ? manifest.version : "unknown";
}

/** The options of `startTelemetry`. */
export interface TelemetryOptions {
  /** The name of the service in the resource. The default is `SERVICE_NAME`. The supervisor gives its own name. */
  readonly service?: string;
  /** The version of the runtime package: the attribute `service.version` of the resource. */
  readonly version: string;
  /** The id of this copy of the system (`copy.json`): the attribute `service.instance.id` of the resource. */
  readonly copy: string;
  /** The span processors: those of `runtimeExport`, or none. A test gives the processor of its capture. */
  readonly spanProcessors?: NodeContextOptions["spanProcessors"];
  /** The logger provider: that of `runtimeExport`, or none. A test gives the provider of its capture. */
  readonly loggerProvider?: NodeContextOptions["loggerProvider"];
  /** The meter provider of `runtimeExport`. With it, the runtime also records the metrics of the Node runtime. */
  readonly meterProvider?: NodeContextOptions["meterProvider"];
  /** The environment of the resource detectors (`OTEL_NODE_RESOURCE_DETECTORS`). The default is `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
}

/** The name of the file of the settings of the export, in the folder of the private files. */
export const OTEL_ENV_FILE = "otel.env";

/** The parts of `startTelemetry` that export the signals. */
type ExportParts = Pick<TelemetryOptions, "spanProcessors" | "meterProvider" | "loggerProvider">;

/**
 * This function gives the span processors, the meter provider and the logger provider of `startTelemetry`. They export the
 * spans, the metrics and the log records of the runtime. With no value in `OTEL_EXPORTER_OTLP_ENDPOINT`, it gives none and it
 * does not load the entry `/node/export`, which loads the exporters. `OTEL_TRACES_EXPORTER=none` gives no span processor,
 * `OTEL_METRICS_EXPORTER=none` gives no meter provider, and `OTEL_LOGS_EXPORTER=none` gives no logger provider.
 */
export async function runtimeExport(env: NodeJS.ProcessEnv = process.env): Promise<ExportParts> {
  if (!env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return {};
  return exportWith(await import("@mark1russell7/otel-ts/node/export"), env);
}

/** The module of the exporters. */
type ExportModule = typeof import("@mark1russell7/otel-ts/node/export");

/**
 * This function loads the module of the exporters and the exporters that `env` names. The result gives the parts of
 * `runtimeExport` with no wait. Thus a caller can hold the variables in the environment for one step of the event loop only.
 */
export async function preloadExport(env: NodeJS.ProcessEnv): Promise<(env: NodeJS.ProcessEnv) => ExportParts> {
  if (!env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return () => ({});
  const module = await import("@mark1russell7/otel-ts/node/export");
  await module.preloadOtlpExporters(env);
  return (now) => exportWith(module, now);
}

// The parts of the export from the variables of `env`. The function does not wait.
function exportWith({ exportLoggerProvider, exportMeterProvider, exportSpanProcessors }: ExportModule, env: NodeJS.ProcessEnv): ExportParts {
  const meterProvider = exportMeterProvider({ env });
  const loggerProvider = exportLoggerProvider({ env });
  return {
    spanProcessors: exportSpanProcessors({ env }),
    ...(meterProvider === undefined ? {} : { meterProvider }),
    ...(loggerProvider === undefined ? {} : { loggerProvider }),
  };
}

/** The variable of the address of the view of one trace, for example the address of the sink with `{traceId}` in it. */
export const TRACE_VIEW_VARIABLE = "OTEL_TRACE_VIEW_URL";

/** The view of the traces of this copy: its address, no view, or the problem of the value of the variable. */
export type TraceView = { readonly address?: string; readonly problem?: undefined } | { readonly address?: undefined; readonly problem: string };

/**
 * This function reads the address of the view of one trace from `OTEL_TRACE_VIEW_URL`. The local page uses it for the trace
 * link of a failed read. A copy that exports no spans has no view, because the view has no trace of that copy. The address is
 * a template with `{traceId}`, with the scheme `http:` or `https:` and with no user part, because the page shows it.
 */
export function traceViewOf(env: NodeJS.ProcessEnv = process.env): TraceView {
  const template = env[TRACE_VIEW_VARIABLE];
  if (!template || !env["OTEL_EXPORTER_OTLP_ENDPOINT"] || env["OTEL_TRACES_EXPORTER"] === "none") return {};
  // The problem does not quote the value, because an address with a user part can hold a password.
  if (!template.includes("{traceId}")) return { problem: `${TRACE_VIEW_VARIABLE} has no {traceId}. The page gives no trace link.` };
  const problem = addressProblem(template);
  return problem === undefined ? { address: template } : { problem: `${TRACE_VIEW_VARIABLE} ${problem}. The page gives no trace link.` };
}

// The problem of an address of a setting, or `undefined`. The text does not quote the address.
function addressProblem(text: string): string | undefined {
  const address = URL.parse(text);
  if (address === null || (address.protocol !== "http:" && address.protocol !== "https:")) return "is not an http or https address";
  return address.username !== "" || address.password !== "" ? "has a user part" : undefined;
}

/** The variable of the address of the metric store that gets the metrics of the export, for example `http://127.0.0.1:4328`. */
export const METRIC_QUERY_VARIABLE = "OTEL_METRIC_QUERY_URL";

/** The metric store of this copy: its address, no store, or the problem of the value of the variable. */
export type MetricQuery = TraceView;

/**
 * This function reads the address of the metric store from `OTEL_METRIC_QUERY_URL`. With an address, the history of the
 * memory of the host is only in that store. A copy that exports no metrics has no store, because the store then has no gauge of
 * that copy. An address with a user part, a query or a fragment is a problem.
 */
export function metricQueryOf(env: NodeJS.ProcessEnv = process.env): MetricQuery {
  const address = env[METRIC_QUERY_VARIABLE];
  if (!address || !env["OTEL_EXPORTER_OTLP_ENDPOINT"] || env["OTEL_METRICS_EXPORTER"] === "none") return {};
  const problem = addressProblem(address) ?? (/[?#]/u.test(address) ? "has a query or a fragment" : undefined);
  return problem === undefined ? { address } : { problem: `${METRIC_QUERY_VARIABLE} ${problem}. The store of the readings keeps the memory of the host.` };
}

/** The name of the event of a flip of a check in the log export (AL-262). The sink keeps the last flip of each check. */
export const UPTIME_FLIP_EVENT = "alerts.uptime.flip";

/**
 * The mark of the flip record that gives the state of a check at the start of the window of the watch (AL-297). The record has
 * the attribute `alerts.uptime.mark` with this value. With it, the sink knows the state before the first flip of its window.
 */
export const UPTIME_WINDOW_START_MARK = "window-start";

/**
 * The mark of the flip record that gives the state of a check at the time of a read (AL-319). The runtime sends a flip only one
 * time, thus the sink can lose one, for example a flip before the start of the export. With this record at each read, a lost
 * flip gives a wrong state in the sink only until the next read.
 */
export const UPTIME_READ_MARK = "read";

/** The name of the event of the up share of a check in one window, in the log export (AL-262). */
export const UPTIME_WINDOW_EVENT = "alerts.uptime.window";

/**
 * This function gives the log records of the up time events of one read (AL-262). A flip gives one record at the time of the
 * flip. A down flip has the severity `WARN`. The up shares give one record for each window, at the time of the write. An up
 * time event with the state at the window start also gives a flip record at that start, with the mark `window-start` (AL-297).
 * An up time event with the state at the read gives a flip record at the time of that state, with the mark `read` (AL-319).
 *
 * A down flip that starts a down span gives its record at the start of the span: the last ping before the flip. Thus the sink
 * measures the down time of the runtime. The attribute `alerts.uptime.flip_at_ms` of each flip record holds the time of the flip.
 */
export function uptimeLogRecords(events: readonly (FlipEvent | UptimeEvent)[]): readonly LogRecord[] {
  return events.flatMap((event): LogRecord[] => {
    if (event.type === "flip") {
      const state = event.up ? "up" : "down";
      return [
        {
          eventName: UPTIME_FLIP_EVENT,
          timestamp: event.spanStart ?? event.flipAt,
          severityNumber: event.up ? SeverityNumber.INFO : SeverityNumber.WARN,
          severityText: event.up ? "INFO" : "WARN",
          body: `The check ${event.check} went ${state}.`,
          attributes: { "alerts.check": event.check, "alerts.uptime.state": state, "alerts.uptime.flip_at_ms": event.flipAt },
        },
      ];
    }
    const windows = event.windows.map((window): LogRecord => ({
      eventName: UPTIME_WINDOW_EVENT,
      timestamp: event.time,
      severityNumber: SeverityNumber.INFO,
      severityText: "INFO",
      body: `The check ${event.check} was up for ${String(Math.round(window.share * 1000) / 10)}% of the window ${window.name}.`,
      attributes: {
        "alerts.check": event.check,
        "alerts.uptime.window": window.name,
        "alerts.uptime.share": window.share,
        "alerts.uptime.down_ms": window.down,
        "alerts.uptime.spans": window.spans,
        "alerts.uptime.limit_ms": event.limit,
      },
    }));
    const mark = (at: Instant, up: boolean, kind: string, when: string): LogRecord => {
      const state = up ? "up" : "down";
      return {
        eventName: UPTIME_FLIP_EVENT,
        timestamp: at,
        severityNumber: SeverityNumber.INFO,
        severityText: "INFO",
        body: `The check ${event.check} was ${state} ${when}.`,
        attributes: { "alerts.check": event.check, "alerts.uptime.state": state, "alerts.uptime.mark": kind },
      };
    };
    const { windowStart: start, readState: read } = event;
    return [
      ...(start === undefined ? [] : [mark(start.at, start.up, UPTIME_WINDOW_START_MARK, "at the start of the window")]),
      ...(read === undefined ? [] : [mark(read.at, read.up, UPTIME_READ_MARK, "at the read")]),
      ...windows,
    ];
  });
}

/**
 * This function sends the log records of the up time events to `logger` (AL-262). The default logger is that of the global
 * logger provider. With no provider, the logger records nothing.
 */
export function emitUptime(events: readonly (FlipEvent | UptimeEvent)[], logger: Logger = logs.getLogger(SERVICE_NAME)): void {
  for (const record of uptimeLogRecords(events)) logger.emit(record);
}

/** The name of the counter of the status messages that this copy started. */
export const STATUS_MESSAGES_METRIC = "alerts.status.messages";

/**
 * This function counts the new status messages of a pass (`statusStep`). The attribute `alerts.status.type` is `daily` or
 * `level`. The attribute `alerts.level` is the new threat level of a place. No attribute names a person or a place.
 */
export function countStatus(reports: readonly Report[], meter: Meter = metrics.getMeter(SERVICE_NAME)): void {
  const started = reports.filter((report) => report.op === "alert" && report.kind.code.startsWith(`${STATUS_KIND}.`));
  if (started.length === 0) return;
  const messages = meter.createCounter(STATUS_MESSAGES_METRIC, { unit: "{message}", description: "The status messages that this copy started." });
  for (const report of started) {
    const [level] = report.parameters["level"] ?? [];
    messages.add(1, { "alerts.status.type": report.kind.code.slice(STATUS_KIND.length + 1), ...(level === undefined ? {} : { "alerts.level": level }) });
  }
}

/** The name of the counter of the reports of the coverage. */
export const COVERAGE_REPORTS_METRIC = "alerts.coverage.reports";

/**
 * This function counts the reports of the coverage of a pass. One loss can give more than one report. The attribute
 * `alerts.coverage.state` is `held` for a loss in its hold time and `severe` for a loss after it or during a threat. It is
 * `unproven` for a count with no proof, and `ended` for the end of a line. No attribute names a kind or a place.
 */
export function countCoverage(reports: readonly Report[], meter: Meter = metrics.getMeter(SERVICE_NAME)): void {
  const own = reports.filter((report) => report.kind.code === COVERAGE_KIND || report.kind.code.startsWith(`${COVERAGE_KIND}.`));
  if (own.length === 0) return;
  const counter = meter.createCounter(COVERAGE_REPORTS_METRIC, { unit: "{report}", description: "The reports of the coverage, by the state of their line." });
  for (const report of own) {
    const state = report.op === "cancel" ? "ended" : report.severity === "minor" ? "held" : report.severity === "moderate" ? "unproven" : "severe";
    counter.add(1, { "alerts.coverage.state": state });
  }
}

/** The name of the counter of the reports of the system itself. */
export const SYSTEM_REPORTS_METRIC = "alerts.system.reports";

/**
 * This function counts the reports of the system of a pass. The attribute `alerts.system.state` is `held` for a fault in its hold
 * time, which goes to the digest only. It is `digest` for a notice that is always minor, `ended` for the end of a line, and `told`
 * for each other notice. Thus only `told` counts the notices that can go to the phone. The attribute `alerts.system.class` is the class of the kind, for example `health`. No attribute names a source, a person or a place.
 */
export function countSystem(reports: readonly Report[], meter: Meter = metrics.getMeter(SERVICE_NAME)): void {
  const own = reports.filter((report) => report.kind.code.startsWith("system."));
  if (own.length === 0) return;
  const counter = meter.createCounter(SYSTEM_REPORTS_METRIC, { unit: "{report}", description: "The reports of the system itself, by the state of their hold time." });
  for (const report of own) {
    const state = report.op === "cancel" ? "ended" : report.parameters[HOLD_PARAMETER] !== undefined ? "held" : report.severity === "minor" ? "digest" : "told";
    counter.add(1, { "alerts.system.state": state, "alerts.system.class": report.kind.code.split(".")[1] ?? "" });
  }
}

/**
 * This function registers the context of the traces of the runtime, with the resource of the service. A second start
 * before the `shutdown()` of the first throws. The service calls `shutdown()` in its last stage, `flush the output`.
 */
export function startTelemetry(options: TelemetryOptions): StoppableTelemetry {
  const started: NodeContext = startNodeContext({
    serviceName: options.service ?? SERVICE_NAME,
    resourceAttributes: { "service.version": options.version, "service.instance.id": options.copy },
    ...(options.spanProcessors === undefined ? {} : { spanProcessors: options.spanProcessors }),
    ...(options.meterProvider === undefined ? {} : { meterProvider: options.meterProvider }),
    ...(options.loggerProvider === undefined ? {} : { loggerProvider: options.loggerProvider }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  return options.meterProvider === undefined ? started : withRuntimeMetrics(started);
}
