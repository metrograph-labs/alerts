/**
 * This module holds the context of the traces of the runtime (AL-82). The runtime starts the entry `/node/context` of
 * `@mark1russell7/otel-ts`: the context of OpenTelemetry and a tracer provider with the resource of the service. That entry
 * loads no SDK of `@opentelemetry/sdk-node`, no exporter and no instrumentation. Thus a small machine pays only for the
 * context, and no span leaves the process.
 *
 * - Each pass is one span (`loop.ts`). Each line of the pass has the trace id and the span id of the pass (`output.ts`).
 * - A request to the API joins the trace of its `traceparent` header (`api.ts`).
 * - The context has no instrumentation of `fetch`. Thus a request to the server of another party gets no `traceparent`.
 * - The runtime exports its spans only when `OTEL_EXPORTER_OTLP_ENDPOINT` has a value (`runtimeExport`). With no endpoint, it
 *   does not load the exporters. Thus a copy with no endpoint pays only for the context. A test gives a span processor with the
 *   exporter of its capture.
 * - The file `otel.env` of the folder of the private files holds the settings of the export of this copy (`loadOtelEnv`).
 *   The runtime reads only its `OTEL_*` variables, and a variable of the environment stays.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { startNodeContext, type NodeContext, type NodeContextOptions } from "@mark1russell7/otel-ts/node/context";

/** The name of the service in the resource of each span, and the name of the tracer of the runtime. */
export const SERVICE_NAME = "alerts-runtime";

/** This function gives the version of the runtime package, from its `package.json`. */
export async function runtimeVersion(): Promise<string> {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
  return typeof manifest.version === "string" ? manifest.version : "unknown";
}

/** The options of `startTelemetry`. */
export interface TelemetryOptions {
  /** The version of the runtime package: the attribute `service.version` of the resource. */
  readonly version: string;
  /** The id of this copy of the system (`copy.json`): the attribute `service.instance.id` of the resource. */
  readonly copy: string;
  /** The span processors: those of `runtimeExport`, or none. A test gives the processor of its capture. */
  readonly spanProcessors?: NodeContextOptions["spanProcessors"];
  /** The environment of the resource detectors (`OTEL_NODE_RESOURCE_DETECTORS`). The default is `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
}

/** The name of the file of the settings of the export, in the folder of the private files. */
export const OTEL_ENV_FILE = "otel.env";

/** What `loadOtelEnv` did with the variables of the file. */
export interface OtelEnvLoad {
  /** The `OTEL_*` variables that the file set. */
  readonly set: readonly string[];
  /** The `OTEL_*` variables of the file that the environment already had. They keep the value of the environment. */
  readonly kept: readonly string[];
  /** The variables of the file with no `OTEL_` prefix. The runtime does not set them. */
  readonly ignored: readonly string[];
}

/**
 * This function reads the file `otel.env` of the folder `home` and sets each of its `OTEL_*` variables that `env` does not have.
 * The OTLP exporters read their endpoint from `process.env`, so the runtime gives `process.env`. A missing file sets nothing.
 * Each other variable of the file stays out: the file changes only the export, not the ports or the keys of the runtime.
 */
export async function loadOtelEnv(home: string, env: NodeJS.ProcessEnv = process.env): Promise<OtelEnvLoad> {
  let text: string;
  try {
    text = await readFile(join(home, OTEL_ENV_FILE), "utf8");
  } catch (thrown) {
    if ((thrown as NodeJS.ErrnoException).code === "ENOENT") return { set: [], kept: [], ignored: [] };
    throw thrown;
  }
  const set: string[] = [];
  const kept: string[] = [];
  const ignored: string[] = [];
  for (const [name, value] of Object.entries(parseEnv(text))) {
    if (!name.startsWith("OTEL_")) ignored.push(name);
    else if (env[name] !== undefined) kept.push(name);
    else {
      env[name] = value;
      set.push(name);
    }
  }
  return { set, kept, ignored };
}

/**
 * This function gives the span processors that export the spans of the runtime, for `startTelemetry`. With no value in
 * `OTEL_EXPORTER_OTLP_ENDPOINT`, it gives no processor and it does not load the entry `/node/export`, which loads the exporters.
 * `OTEL_TRACES_EXPORTER=none` also gives no processor.
 */
export async function runtimeExport(env: NodeJS.ProcessEnv = process.env): Promise<Pick<TelemetryOptions, "spanProcessors">> {
  if (!env["OTEL_EXPORTER_OTLP_ENDPOINT"]) return {};
  const { exportSpanProcessors } = await import("@mark1russell7/otel-ts/node/export");
  return { spanProcessors: exportSpanProcessors({ env }) };
}

/**
 * This function registers the context of the traces of the runtime, with the resource of the service. A second start
 * before the `shutdown()` of the first throws. The service calls `shutdown()` in its last stage, `flush the output`.
 */
export function startTelemetry(options: TelemetryOptions): NodeContext {
  return startNodeContext({
    serviceName: SERVICE_NAME,
    resourceAttributes: { "service.version": options.version, "service.instance.id": options.copy },
    ...(options.spanProcessors === undefined ? {} : { spanProcessors: options.spanProcessors }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
}
