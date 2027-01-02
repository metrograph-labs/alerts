/**
 * The context gate of the runtime: the propagation gate of `@mark1russell7/rigor-testkit/propagation`.
 *
 * One id of each common context key of `@mark1russell7/otel-ts` goes from a caller to each listener that has a token:
 *
 * - The exchange: the client of another copy (`exchangeCall`) with the token of the exchange.
 * - The intake: the client of the operator (`tellCall`) with the token of the intake.
 * - The webhook relay of the supervisor: the webhook channel of another copy (`relayedFetch`) with the token of the copies.
 *
 * The part of the runtime behind each listener runs the handler of the gate in the call. The gate then reads the records of the
 * call. The span and the log record of the handler have the id and the trace of the caller, and no metric point has the id.
 * The gate also runs a broken copy of each transport, which drops the context. That copy must fail.
 *
 * The API has no token. Thus it takes the trace context of its caller, and no id. Its gate has its value in the W3C `tracestate`.
 *
 * The outgoing calls are the fetches of the sources and the sends of the channels. They go to other parties. Thus their gate has
 * two sides:
 *
 * - The handler of the gate runs at the edge, in place of the network. It must have the id and the trace of the caller. The broken
 *   copy drops the context of the outgoing call, and it must fail.
 * - The call that leaves has no baggage, no trace header and no id, in its headers and in its text.
 *
 * Two sources send no HTTP request. The first fetch of NWWS-OI opens an XMPP session, and the first fetch of the weather radio
 * starts the tuner and the decoder. Their edge is the function that opens the session, and the function that starts a program.
 *
 * The report of each key goes to the summary of the CI job (`GITHUB_STEP_SUMMARY`), also when the gate fails.
 */
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realClock, wallClock } from "@mark1russell7/algebra/clock";
import { HISTORY_FORMAT, ONLY_COPY, type ChannelProcedures, type CopyPeer, type Message, type PersonId, type ReportId, type SourceId, type SourceProcedures } from "@mark1russell7/alerts";
import { createEmailChannel } from "@mark1russell7/alerts-channel-email";
import { commandLink, decodeFrame, meshChannel, meshReceiver } from "@mark1russell7/alerts-channel-mesh";
import { createPushoverChannel } from "@mark1russell7/alerts-channel-pushover";
import { commandSounder, createSounderChannel } from "@mark1russell7/alerts-channel-sounder";
import { createTwilioCallChannel, createTwilioTextChannel } from "@mark1russell7/alerts-channel-twilio";
import { createWebhookChannel, parseWebhookSecrets, sendWebhookEvent } from "@mark1russell7/alerts-channel-webhook";
import { createRequester } from "@mark1russell7/alerts-fetch";
import { DECODER, TUNER, type StartProgram } from "@mark1russell7/alerts-source-nwr/receiver";
import { createNwwsSource, fakeSessions } from "@mark1russell7/alerts-source-nwws";
import { createUsgsSource } from "@mark1russell7/alerts-source-usgs";
import { COMMON_CONTEXT_KEYS, contextValue, withContext, withInternalCall } from "@mark1russell7/otel-ts/context";
import type { NodeLoggerProvider, NodeMeterProvider } from "@mark1russell7/otel-ts/node/context";
import { exportLoggerProvider, exportMeterProvider } from "@mark1russell7/otel-ts/node/export";
import { startScriptedServer, type ScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { formatPropagationReport, propagationGate, type PropagationCapture, type PropagationReport, type PropagationTransport } from "@mark1russell7/rigor-testkit/propagation";
import { embeddedProcess, service } from "@mark1russell7/service";
import { context, createTraceState, propagation, ROOT_CONTEXT, SpanKind, trace, TraceFlags } from "@opentelemetry/api";
import { AggregationTemporality, InMemoryMetricExporter } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { ms, seconds } from "@procedures/client";
import { fetchTransport, type Transport } from "polite-crawler/api";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { EMAIL_DURATION_METRIC, EMAIL_SPAN, tracedEmailTransport } from "./email-transport.ts";
import { EXCHANGE_FORMAT } from "./exchange.ts";
import { EXCHANGE_BASE_PATH, EXCHANGE_TOKEN_LENGTH, exchangeCall } from "./exchange-http.ts";
import { sourcePace } from "./instance.ts";
import { createLoop } from "./loop.ts";
import { runtimeHost } from "./procedures-host.ts";
import type { Pass } from "./runtime.ts";
import { startTelemetry } from "./telemetry.ts";
import { TELL_BASE_PATH, TELL_TOKEN_LENGTH, tellCall } from "./tell-intake.ts";
import { weatherRadioSource } from "./weather-radio.ts";
import { openRelay } from "./webhook-relay-host.ts";
import { relayedFetch } from "./webhook-relay.ts";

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
const at = { exchange: "", tell: "", api: "", relay: "" };
/** The receiver of the relay. The relay runs the handler of the gate in place of the request to it. */
const RECEIVER = "http://127.0.0.1:8099/hooks/receiver";
const relaySecrets = (() => {
  const parsed = parseWebhookSecrets(`whsec_${Buffer.alloc(32, 7).toString("base64")}`);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.secrets;
})();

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
  const relay = await openRelay({
    listen: { host: "127.0.0.1", port: 0 },
    token: EXCHANGE_TOKEN,
    receiver: { url: RECEIVER, secrets: relaySecrets },
    fetch: async () => {
      await runHandler();
      return { status: 204, text: async () => "", headers: { get: () => null } };
    },
    userAgent: "context-gate-test",
    wall: () => wall.now(),
  }, (declared) => declared.run({ process: embeddedProcess(), telemetry: false }));
  stops.push(() => relay.stop());
  at.relay = new URL(relay.address).origin;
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
const relay = transport("relay", async () => {
  const sent = await sendWebhookEvent({ secrets: relaySecrets, fetch: relayedFetch({ relayUrl: at.relay, token: EXCHANGE_TOKEN, direct: fetch }) }, { url: RECEIVER, type: "alert.message", id: "gate-1", data: {} });
  if (!sent.ok) throw new Error(`the relay gave ${sent.kind}`);
});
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
    const report = await gate(key, [exchange, intake, relay]);
    summarize(report);
    expect(report.lines.map((line) => [line.transport, line.verdict]), formatPropagationReport(report)).toEqual([
      ["exchange", "pass"],
      ["intake", "pass"],
      ["relay", "pass"],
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

/** The time of the messages of the test, and the message that each channel sends. */
const AT = Date.UTC(2026, 11, 23, 12, 0);
const MESSAGE: Message = { key: "ab12".repeat(16), person: "person-1" as PersonId, level: "life-safety", title: "Tornado warning", body: "Take shelter now.", incident: "report-1" as ReportId, quiet: false };
// Fake credentials and fake numbers only: the country code +999 has no country, and example.com has no real person.
const PUSHOVER_KEY = "fakepushoverkey".padEnd(30, "0");
const TWILIO = { credentials: { accountSid: `AC${"0".repeat(32)}`, secret: "fake-secret" }, from: "+99900000001" };
const PHONE = { to: "+99900000002" };
const NWWS_ACCOUNT = { username: "fake-user", password: "fake-password" };
const MAIL = { from: "alerts.sender@example.com", to: "alert.reader@example.com" };

/** One call that left the runtime: its headers, and all its other text. */
interface Outgoing {
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
}

/** The headers that carry a context. No call to another party has one of them. */
const CONTEXT_HEADERS = ["baggage", "traceparent", "tracestate"];

/** This function gives each part of the context that a call carries to another party: a header of the context, or the id. */
const leaksOf = (call: Outgoing, id: string): readonly string[] => [
  ...CONTEXT_HEADERS.filter((name) => name in call.headers),
  ...Object.entries(call.headers).flatMap(([name, value]) => (value.includes(id) ? [`the id in ${name}`] : [])),
  ...(call.text.includes(id) ? ["the id in the text"] : []),
];

describe("the context gate of the outgoing calls", () => {
  let server: ScriptedServer;
  let transports: readonly PropagationTransport[] = [];
  /** The calls with no HTTP: the email, the programs of the sounder, of the mesh link and of the radio, and the XMPP session. */
  const local: Outgoing[] = [];

  /** The fetch of the channels. The handler runs at the edge, and the request then goes to the server of the test. */
  const edgeFetch = async (url: string, init: RequestInit): Promise<Response> => {
    await runHandler();
    const { pathname, search } = new URL(url);
    return fetch(new URL(`${pathname}${search}`, server.url), init);
  };
  /** The transport of the sources, with the same edge. */
  const crawler = fetchTransport({ userAgent: "alerts-runtime-test" });
  const edgeTransport: Transport = async (exchange, signal) => {
    await runHandler();
    return crawler(exchange, signal);
  };
  /** The runner of a local program. The handler runs in place of the program. */
  const edgeRun = async (argv: readonly string[]): Promise<{ readonly exitCode: number }> => {
    await runHandler();
    local.push({ headers: {}, text: argv.join(" ") });
    return { exitCode: 0 };
  };

  /** The program of the mesh link. A stop frame comes after the end of its call, thus it is not a call of the gate. */
  const edgeFrame = (argv: readonly string[]): Promise<{ readonly exitCode: number }> => {
    const frame = decodeFrame(argv.at(-1) ?? "");
    return frame.tag === "ok" && frame.value.kind === "alarm" ? edgeRun(argv) : Promise.resolve({ exitCode: 0 });
  };

  /** This function makes a transport of the gate from the send of a channel. With `repeats`, a cancel stops the next sends. */
  const channel = (name: string, procedures: ChannelProcedures, address: Readonly<Record<string, string>>, repeats = false): PropagationTransport =>
    transport(name, async () => {
      const outcome = await procedures.send({ message: MESSAGE, address });
      if (!outcome.ok) throw new Error(`the channel ${name} refused: ${outcome.message}`);
      if (repeats) await procedures.cancel?.({ receipt: outcome.receipt });
    });

  /** The input of a fetch of a source that reads no place. */
  const NO_PLACES = { watch: { places: [], kinds: [] } } as never;
  /** This function makes a transport of the gate from the first fetch of a new source. The source then closes. */
  const firstFetch = (name: string, make: () => SourceProcedures | undefined): PropagationTransport =>
    transport(name, async () => {
      const source = make();
      if (source === undefined) throw new Error(`the copy has no source ${name}`);
      try {
        const outcome = await source.fetch(NO_PLACES);
        if (!outcome.ok) throw new Error(`the source ${name} failed: ${String(outcome.failure.message)}`);
      } finally {
        await source.close?.();
      }
    });
  /** The XMPP session of NWWS-OI. The handler runs in place of the connection, and the session is then in the room. */
  const edgeSessions = () =>
    fakeSessions((session) => {
      void runHandler();
      local.push({ headers: {}, text: JSON.stringify(session.options) });
      session.join();
    });
  /** The start of the programs of the weather radio. The handler runs in place of the program `edge`. A program stops at a kill. */
  const edgeStart =
    (edge: string): StartProgram =>
    (command, args) => {
      if (command === edge) void runHandler();
      local.push({ headers: {}, text: [command, ...args].join(" ") });
      const child = new EventEmitter();
      return Object.assign(child, { stdin: null, stdout: null, stderr: null, kill: () => queueMicrotask(() => child.emit("exit", null, "SIGTERM")) === undefined });
    };
  const radio = (edge: string) => () => weatherRadioSource({ ...ONLY_COPY, weatherRadio: { frequency: 162_550_000, coverage: ["029095"] } }, { clock: wallClock(), start: edgeStart(edge) });

  /** This function gives each call that left since the last read, and it empties the lists. */
  const outgoing = (): readonly Outgoing[] => {
    const requests = server.requests.slice(seen).map((request) => ({ headers: request.fields, text: `${request.target} ${request.body}` }));
    seen = server.requests.length;
    return [...requests, ...local.splice(0)];
  };
  let seen = 0;

  beforeAll(async () => {
    const json = (status: number, body: unknown) => ({ status, fields: { "content-type": "application/json" }, body: JSON.stringify(body) });
    server = await startScriptedServer({
      routes: [
        { method: "GET", path: "/feed", replies: [json(200, {})] },
        { method: "POST", path: "/hook", replies: [{ status: 204 }] },
        { method: "POST", path: "/1/messages.json", replies: [json(200, { status: 1, request: "req-1", receipt: "r".repeat(30) })] },
        { method: "POST", path: `/2010-04-01/Accounts/${TWILIO.credentials.accountSid}/Calls.json`, replies: [json(201, { sid: `CA${"a".repeat(32)}`, status: "queued" })] },
        { method: "POST", path: `/2010-04-01/Accounts/${TWILIO.credentials.accountSid}/Messages.json`, replies: [json(201, { sid: `SM${"b".repeat(32)}`, status: "queued" })] },
      ],
    });
    stops.push(() => server.close());
    const now = (): number => AT;
    const secrets = parseWebhookSecrets(`whsec_${Buffer.alloc(32, 7).toString("base64")}`);
    if (!secrets.ok) throw new Error(secrets.problem);
    const source = createUsgsSource({ pace: sourcePace(realClock, wallClock(), 1), transport: edgeTransport, userAgent: "alerts-runtime-test", baseUrl: server.url, minIntervalMs: 0 });
    // The traced transport of the runtime, with a fake mail server behind it.
    const email = tracedEmailTransport({ host: "mail.example.com", port: 465 }, async (raw) => {
      await runHandler();
      local.push({ headers: {}, text: raw.text });
      return { accepted: [MAIL.to], rejected: [] };
    });
    const clock = wallClock();
    const link = commandLink({ send: ["mesh-send"], listen: ["mesh-listen"], run: edgeFrame, read: async function* () {} });
    transports = [
      // The answer of the server is no feed, and the gate reads the call only. Thus the outcome of the fetch does not count.
      transport("source fetch", () => Promise.resolve(source.fetch(NO_PLACES))),
      firstFetch("nwws session", () => createNwwsSource({ account: NWWS_ACCOUNT, clock, open: edgeSessions().open })),
      firstFetch("radio tuner", radio(TUNER)),
      firstFetch("radio decoder", radio(DECODER)),
      channel("pushover", createPushoverChannel({ token: PUSHOVER_KEY, fetch: edgeFetch, now }), { user: PUSHOVER_KEY }),
      channel("twilio call", createTwilioCallChannel({ ...TWILIO, fetch: edgeFetch, now }), PHONE),
      channel("twilio text", createTwilioTextChannel({ ...TWILIO, fetch: edgeFetch, now, optIn: { has: () => true, stopped: () => undefined } }), PHONE),
      channel("webhook", createWebhookChannel({ secrets: secrets.secrets, fetch: edgeFetch, userAgent: "alerts-runtime-test", now }), { url: new URL("/hook", server.url).href }),
      channel("email", createEmailChannel({ transport: email, from: { address: MAIL.from }, optIn: () => true, now }), { address: MAIL.to }),
      channel("sounder", createSounderChannel({ sounders: { desk: commandSounder({ sound: ["beep"], run: edgeRun }) }, sounds: { "life-safety": 1 }, now }), {}),
      channel("mesh", meshChannel({ link, receiver: meshReceiver({ clock }), node: "bed-node", stopCount: 1, clock }), {}, true),
    ];
  });

  /** The broken copy of an outgoing call: the runtime starts the call in the root context. */
  const droppingCall = ({ name, call }: PropagationTransport): PropagationTransport => ({ name, call: (run) => context.with(ROOT_CONTEXT, () => call?.(run) ?? Promise.resolve()) });
  const outgoingGate = (key: string, copies: readonly PropagationTransport[], flip: false | typeof droppingCall): Promise<PropagationReport> =>
    propagationGate({ key, transports: copies, capture: records, withValue: (name, value, fn) => withContext({ [name]: value }, fn), readValue: (name) => contextValue(name), flip });
  const verdicts = (report: PropagationReport): readonly (readonly [string, string])[] => report.lines.map((line) => [line.transport, line.verdict]);

  it.each(KEYS)("keeps %s and the trace of the caller up to the edge of each source fetch and each channel", async (key) => {
    const report = await outgoingGate(key, transports, droppingCall);
    summarize(report);
    expect(verdicts(report), formatPropagationReport(report)).toEqual(transports.map(({ name }) => [name, "pass"]));
    expect(report.ok).toBe(true);
  });

  it.each(KEYS)("fails for %s on each outgoing call that drops its context", async (key) => {
    const report = await outgoingGate(key, transports.map(droppingCall), false);
    expect(verdicts(report), formatPropagationReport(report)).toEqual(transports.map(({ name }) => [name, "fail"]));
    for (const line of report.lines) expect(line.faults.join("\n"), line.transport).toContain(key);
  });

  it.each(KEYS)("sends no baggage, no trace header and no %s to another party", async (key) => {
    outgoing();
    const id = `gate-${randomBytes(8).toString("hex")}`;
    for (const { name, call } of transports) {
      await withContext({ [key]: id }, () => trace.getTracer("context-gate-test").startActiveSpan("deliver", (span) => call?.(() => Promise.resolve()).finally(() => span.end())));
      const calls = outgoing();
      expect(calls.length, name).toBeGreaterThan(0);
      expect(calls.flatMap((each) => leaksOf(each, id)), name).toEqual([]);
    }
  });

  it("sees each part of the context in a call that leaks it", async () => {
    outgoing();
    await withContext({ "request.id": "gate-leak" }, () =>
      trace.getTracer("context-gate-test").startActiveSpan("deliver", async (span) => {
        await fetch(new URL("/hook", server.url), { method: "POST", headers: headersNow(), body: "gate-leak" });
        span.end();
      }),
    );
    expect(outgoing().flatMap((each) => leaksOf(each, "gate-leak"))).toEqual(["baggage", "traceparent", "the id in baggage", "the id in the text"]);
  });

  it.each(KEYS)("puts %s on the client span of a source fetch and of an email, and on no metric point", async (key) => {
    await records.reset();
    const id = `gate-${randomBytes(8).toString("hex")}`;
    for (const { call } of transports) await withContext({ [key]: id }, () => call?.(() => Promise.resolve()));
    const clients = (await capture.spans()).filter((span) => span.kind === SpanKind.CLIENT);
    expect(clients.map((span) => span.attributes[key])).toEqual([id, id]);
    expect(clients[1]?.name).toBe(EMAIL_SPAN);
    const points = await records.metricPoints();
    expect(points.map((point) => point.name)).toContain(EMAIL_DURATION_METRIC);
    expect(points.filter((point) => key in point.attributes || Object.values(point.attributes).includes(id))).toEqual([]);
  });

  it("opens the next session of NWWS-OI in the context of the end of the last one", async () => {
    const read: (string | undefined)[] = [];
    const sessions = fakeSessions((session) => {
      read.push(contextValue("request.id"));
      session.join();
    });
    const source = createNwwsSource({ account: NWWS_ACCOUNT, clock: wallClock(), open: sessions.open, backoff: { base: 5, factor: 1, cap: 5, jitter: { kind: "none" } } });
    try {
      await withContext({ "request.id": "fetch" }, () => source.fetch(NO_PLACES));
      withContext({ "request.id": "end" }, () => sessions.last().end("the connection broke"));
      await vi.waitFor(() => expect(sessions.sessions).toHaveLength(2));
      expect(read).toEqual(["fetch", "end"]);
    } finally {
      await source.close();
    }
  });

  it("gives each of two fetches that wait at one host its own id", async () => {
    const read: (string | undefined)[] = [];
    const requester = createRequester({
      source: "queue-test" as SourceId,
      pace: sourcePace(realClock, wallClock(), 1),
      transport: (exchange, signal) => {
        read.push(contextValue("request.id"));
        return crawler(exchange, signal);
      },
      baseUrl: server.url,
      headers: {},
      minIntervalMs: 5,
    });
    const ids = ["first", "second", "third"];
    await Promise.all(ids.map((id) => withContext({ "request.id": id }, () => requester.send({ path: "/feed", what: "the feed" }))));
    expect(read).toEqual(ids);
  });
});
