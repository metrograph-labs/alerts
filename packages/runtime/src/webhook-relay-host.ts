/**
 * This module holds the host of the webhook relay in the supervisor (`webhook-relay.ts`). Only a copy with the field
 * `relayListen` of `copy.json` loads it, thus the supervisor of each other copy pays nothing for it.
 *
 * - The listener is on the address `relayListen`, in the process of the supervisor. The runtime of the copy can be down.
 * - Each call needs the token of the copies, the key `COPY_TOKEN` of `secrets.env`. The host has no other procedure.
 * - A relay that does not start does not stop the supervisor. It writes one warning for each cause, and it starts again after
 *   `RELAY_RETRY`. Each start reads the private files again. The usual cause is an address of the private network that is not up at the start of the computer.
 * - The signals of the relay leave the process with the settings of `otel.env` of the copy, as the signals of the runtime do.
 */
import { join } from "node:path";
import { service, type Lifecycle, type ServiceBuilder } from "@mark1russell7/service";
import { loadOtelEnv, type StoppableTelemetry } from "@mark1russell7/otel-ts/node/env";
import type { CopyListen, CopySettings, Duration, SecretLookup } from "@mark1russell7/alerts";
import type { Clock } from "@mark1russell7/algebra/clock";
import { createRegistry, hostPolicy, ms, seconds } from "@procedures/client";
import { createProcedureHost, httpFace, LOCAL_LISTENER_KNOBS, type ProcedureHost } from "@procedures/peer";
import { COPY_TOKEN_KEY } from "./copy.ts";
import { EXCHANGE_TOKEN_LENGTH, sameToken } from "./exchange-http.ts";
import { loopReceiver, SUPERVISOR_WEBHOOK_KEY, type LoopReceiver } from "./loop-notice.ts";
import { OTEL_ENV_FILE, preloadExport, runtimeVersion, startTelemetry } from "./telemetry.ts";
import { RELAY_BASE_PATH, RELAY_KEY, RELAY_SEND_LIMIT, relayProcedures, type WebhookRelayOptions } from "./webhook-relay.ts";

/** The name of the service of the relay in its signals. The runtime of the copy has another name. */
export const RELAY_SERVICE_NAME = "alerts-supervisor";

/** The wait before a relay that did not start starts again. */
export const RELAY_RETRY: Duration = 60_000;

/** The start of a service inside a process that runs already. Only the entry `main.ts` has the call of `run()`, thus the entry gives this function. */
export type StartInside = (declared: ServiceBuilder) => Promise<Lifecycle>;

/** The options of `webhookRelayHost`. */
export interface RelayHostOptions extends WebhookRelayOptions {
  readonly listen: CopyListen;
  /** The token of the copies. */
  readonly token: string;
}

/**
 * This function gives the host of the relay: one listener with the procedure `alerts.webhook.relay`. It starts nothing.
 *
 * @throws Error when the token is shorter than `EXCHANGE_TOKEN_LENGTH`. The message holds no token.
 */
export function webhookRelayHost(options: RelayHostOptions): ProcedureHost {
  if (options.token.length < EXCHANGE_TOKEN_LENGTH) throw new Error(`The token of the relay has fewer than ${String(EXCHANGE_TOKEN_LENGTH)} characters.`);
  return createProcedureHost({
    name: "relay",
    registry: createRegistry({ name: "alerts-webhook-relay", procedures: relayProcedures(options) }),
    policy: hostPolicy({
      principalOf: (credentials) => (credentials.bearer !== undefined && sameToken(credentials.bearer, options.token) ? { principal: { id: "copy", via: "token" } } : undefined),
      trustBaggage: (request) => request.principal?.via === "token",
      strictCalls: true,
      expose: [RELAY_KEY],
      timeout: ms(RELAY_SEND_LIMIT + 1_000),
    }),
    faces: { http: httpFace({ basePath: RELAY_BASE_PATH, expose: [RELAY_KEY] }) },
    listen: [{ name: "relay", host: options.listen.host, port: options.listen.port, faces: ["http"], knobs: LOCAL_LISTENER_KNOBS }],
    probes: false,
  });
}

/** A relay that listens: its address, and its stop. */
export interface OpenRelay {
  /** The base URL of the procedures of the relay. */
  readonly address: string;
  readonly stop: () => Promise<void>;
}

/**
 * This function starts the host of the relay in this process, with a lifecycle of its own. A listener that does not start
 * gives an error, and the lifecycle then has no part that runs.
 */
export async function openRelay(options: RelayHostOptions, start: StartInside): Promise<OpenRelay> {
  const host = webhookRelayHost(options);
  const life = await start(
    host.declare(
      service("alerts-webhook-relay")
        .readiness({ type: "debounce", interval: seconds(5), failAfter: 3, recoverAfter: 1 })
        .liveness({ type: "window", failAfter: seconds(45) })
        .startup(seconds(10))
        .phase("fail readiness", ms(10))
        .phase("stop intake", ms(500))
        .phase("drain", ms(RELAY_SEND_LIMIT + 1_000))
        .phase("close transports", ms(500))
        .phase("stop the poller", ms(100))
        .phase("tear down dependencies", ms(500))
        .phase("close the health server", ms(100))
        .cooperativeWindow(ms(500))
        .onRepeatSignal("ignore"),
    ),
  );
  await life.started;
  const address = host.info.endpoints().find((endpoint) => endpoint.type === "http")?.address;
  if (life.state !== "running" || address === undefined) {
    await life.shutdown("the relay did not start");
    throw new Error(`The listener of the relay did not start. ${life.errors.join(" ")}`);
  }
  return {
    address,
    stop: async () => {
      await life.shutdown("the supervisor stops");
      await life.done;
    },
  };
}

/** A problem of the private files that stops a start of the relay. Its message names a file or a key, and it holds no value. */
export class RelayProblem extends Error {
  override readonly name = "RelayProblem";
}

/** What the relay needs from the private files of the copy. */
export interface RelaySetup {
  readonly listen: CopyListen;
  readonly token: string;
  readonly receiver: LoopReceiver;
}

/**
 * This function gives the setup of the relay from the settings of the copy and its secrets. A copy with no field
 * `relayListen` gives `undefined`.
 *
 * @throws RelayProblem when a key is missing or bad.
 */
export function relaySetup(copy: CopySettings, secret: SecretLookup): RelaySetup | undefined {
  if (copy.relayListen === undefined) return undefined;
  const read = loopReceiver(secret);
  if (read.tag === "err") throw new RelayProblem(read.error.join(" "));
  const receiver = read.value;
  if (receiver === undefined) throw new RelayProblem(`The relay needs the key ${SUPERVISOR_WEBHOOK_KEY}, the URL of the receiver of this copy.`);
  const token = secret(COPY_TOKEN_KEY) ?? "";
  if (token.length < EXCHANGE_TOKEN_LENGTH) throw new RelayProblem(`The relay needs the key ${COPY_TOKEN_KEY} with ${String(EXCHANGE_TOKEN_LENGTH)} characters or more.`);
  return { listen: copy.relayListen, token, receiver };
}

/** The options of `relayKeeper`. */
export interface RelayKeeperOptions {
  /** This function starts the relay one time, for example with `openRelay`. With `undefined`, the copy has no relay, and the keeper ends. */
  readonly open: () => Promise<OpenRelay | undefined>;
  /** The clock of the retries: the clock of the ports of the host. */
  readonly clock: Clock;
  readonly log: (text: string) => void;
  readonly warn: (text: string) => void;
}

/** The relay of a supervisor: its starts, its retries and its stop. */
export interface RelayKeeper {
  /** This function starts the relay, and it does not wait for the start. */
  readonly start: () => void;
  /** This function gives a promise that ends when no start is in progress. */
  readonly idle: () => Promise<void>;
  /** This function stops the relay and its retries. */
  readonly stop: () => Promise<void>;
}

/**
 * This function gives the cause of a failed start. The message of another error can hold an address or a value. Thus the cause
 * has only its system code, for example `EADDRNOTAVAIL`, or the name of the error.
 */
export function causeOf(error: unknown): string {
  if (error instanceof RelayProblem) return error.message;
  return `The cause is ${/\bE[A-Z]{4,}\b/u.exec(String(error))?.[0] ?? (error instanceof Error ? error.name : "an unknown error")}.`;
}

/** This function keeps the relay of a supervisor. A start that fails goes again after `RELAY_RETRY`. Each new cause writes one warning. */
export function relayKeeper(options: RelayKeeperOptions): RelayKeeper {
  let open: OpenRelay | undefined;
  let stopped = false;
  let told: string | undefined;
  let retry: (() => void) | undefined;
  let opening: Promise<void> = Promise.resolve();
  const attempt = async (): Promise<void> => {
    retry = undefined;
    if (stopped) return;
    try {
      open = await options.open();
      if (open !== undefined) options.log("The webhook relay of this copy listens.");
    } catch (error) {
      const cause = causeOf(error);
      if (cause !== told) options.warn(`The webhook relay of this copy did not start. It starts again each ${String(RELAY_RETRY / 1000)} s. ${cause}`);
      told = cause;
      if (!stopped) retry = options.clock.after(RELAY_RETRY, start);
    }
  };
  const start = (): void => {
    opening = attempt();
  };
  return {
    start,
    idle: () => opening,
    stop: async () => {
      stopped = true;
      retry?.();
      retry = undefined;
      await opening;
      await open?.stop();
      open = undefined;
    },
  };
}

/**
 * This function starts the telemetry of the supervisor with the settings of `otel.env` of the copy. The exporters read the
 * environment when they start. Thus the function loads all modules first with a copy of the environment. Then it sets the
 * variables of the file, starts the exporters and removes the variables again, with no wait between these steps. A runtime
 * that starts at the same time gets none of them, and it reads the file itself at each start.
 */
export async function relayTelemetry(home: string, copy: string, env: NodeJS.ProcessEnv = process.env): Promise<StoppableTelemetry> {
  const file = join(home, OTEL_ENV_FILE);
  const settings = { ...env };
  loadOtelEnv(file, settings);
  const [version, exportParts] = await Promise.all([runtimeVersion(), preloadExport(settings)]);
  const loaded = loadOtelEnv(file, env);
  try {
    return startTelemetry({ service: RELAY_SERVICE_NAME, version, copy, ...exportParts(env) });
  } finally {
    for (const name of loaded.set) delete env[name];
  }
}
