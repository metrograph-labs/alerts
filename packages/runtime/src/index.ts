import type { CopyWatch, Duration, FeedPayload, HealthPayload, HistoryPayload, Instant, InterestsPayload, MapPayload } from "@mark1russell7/alerts";
import { max, type Quantity } from "@mark1russell7/quantity";
import { daemon, kubernetes, localDev, service } from "@mark1russell7/service";
import type { Profile, ServiceBuilder, Timing, WorkerLoop } from "@mark1russell7/service";
import { probeServer } from "@mark1russell7/service/http";
import { LOOPBACK, type ApiOptions, type StartStatus } from "./api.ts";
import type { RuntimeLoop } from "./loop.ts";
import type { OutageDeployWorker } from "./outage.ts";
import { runtimeHost, type RuntimeHostOptions } from "./procedures-host.ts";

export { API_PATHS, LOOPBACK, PAGE_HEADERS, PAGE_INDEX, apiKeyOf, apiProcedures, isApiRequest, pageFolder, statusOf, type ApiOptions, type ApiPath, type StartStatus, type Status } from "./api.ts";
export * from "./balance.ts";
export { BLOCK_WATCH_LIMITS, startBlockWatch, type BlockPhase, type BlockWatch, type BlockWatchOptions, type PhaseScope } from "./block-watch.ts";
export * from "./channel-watch.ts";
export * from "./config.ts";
export * from "./copy-store.ts";
export { CLOCK_SKEW_LIMIT, COPY_MAX_AGE, EXCHANGE_EVERY, EXCHANGE_LIMIT } from "./copy.ts";
export * from "./delivery.ts";
export { commandRunner } from "./drift.ts";
export * from "./drill-intake.ts";
export type * from "./drill-ledger.ts";
export * from "./drill-ledger-call.ts";
export * from "./drills.ts";
export * from "./events.ts";
export * from "./exchange.ts";
export type * from "./gap-ledger.ts";
export * from "./gap-ledger-call.ts";
export type * from "./news-week.ts";
export * from "./news-week-call.ts";
export type * from "./placement-ask.ts";
export * from "./placement-ask-call.ts";
export * from "./exchange-http.ts";
export * from "./heartbeat.ts";
export { procFields, SMALL_HOST_ENV, SMALL_HOST_FLAGS, STATUS_PATH } from "./host-memory.ts";
export { DELIVERY_TIMES, pingHold, pingReach, pingTargets, RANK_DELAY, RANK_FLOOR, SOURCE_POLICY, sourcePace } from "./instance.ts";
export * from "./canary-ages.ts";
export * from "./fetch.ts";
export * from "./limit.ts";
export * from "./log.ts";
export * from "./loop.ts";
export * from "./measured-start.ts";
export * from "./metrics.ts";
export * from "./outage.ts";
export * from "./peers.ts";
export * from "./procedures-host.ts";
export { emitUptime, runtimeExport, startTelemetry } from "./telemetry.ts";
export * from "./repeated-ends.ts";
export * from "./request-times.ts";
export * from "./replies.ts";
export { RETIRE_EVERY, retention, retiredEvent, type RetentionOptions } from "./retention.ts";
export { START_SNAPSHOT_EVERY, START_SNAPSHOT_FILE, START_SNAPSHOT_FLOOR, START_SNAPSHOT_KEEP, START_SNAPSHOTS_FOLDER } from "./start-snapshot.ts";
export { openTransitCache, TRANSIT_FILE, TRANSIT_FORMAT, type TransitCache } from "./transit.ts";
export * from "./runtime.ts";
export * from "./schedule.ts";
export * from "./snapshot.ts";
export * from "./snapshot-measure.ts";
export * from "./state.ts";
export * from "./tell-intake.ts";
export * from "./tell-message.ts";
export * from "./touch-answer.ts";
export * from "./touch-intake.ts";
export * from "./view.ts";

const s = (value: number) => ({ value, unit: "s" });

/** The service has this time to start. A supervisor waits this time and one readiness interval for the ready probe. */
export const STARTUP_BUDGET: Quantity = s(30);

/** A supervisor sends this message on the IPC channel to stop the service in stages. */
export const STOP_MESSAGE = "shutdown";

/** The readiness policy of the service. The probe `/readiness` passes after one check passes. */
export const READINESS: Extract<Timing, { type: "debounce" }> = { type: "debounce", interval: s(5), failAfter: 3, recoverAfter: 1 };

/**
 * These are the profiles of the shutdown, by name. `local` is for the computer of a developer.
 * `daemon` is for a process of a supervisor, as on the computer of the owner. A second signal does
 * not stop its drain. `pod` is for a pod of Kubernetes with a grace of 30 s and no preStop hook. Make
 * `grace` equal to the `terminationGracePeriodSeconds` of the pod.
 */
export const PROFILES: Readonly<Record<string, Profile>> = {
  local: localDev,
  daemon,
  pod: kubernetes({ grace: s(30), preStop: s(0) }),
};

/** These are the options of the service. */
export interface Options {
  /** This number is the port of the API. */
  readonly port: number;
  /** This number is the port of the probes: `/startup`, `/readiness`, `/liveness` and `/report`. */
  readonly probePort: number;
  /** This profile gives the phases of the shutdown and the effect of a second signal. */
  readonly profile: Profile;
  /** The loop of the runtime. The service runs it as the worker `passes`, and its liveness check reads `stuck()`. */
  readonly loop: RuntimeLoop;
  /**
   * The log of the runtime. The service closes it in the phase `tear down dependencies`, after the close of
   * the worker. Thus no pass writes to a closed log. The process exits after the shutdown, so no other code closes it.
   */
  readonly log: { close(): void };
  /** The integrity check of the log after the start (AL-223). The service aborts it in the phase `tear down dependencies`. */
  readonly logCheck?: { close(): void };
  /** The outlines of the instance. The service stops their refresh and closes their cache in the phase `tear down dependencies`. */
  readonly shapes?: { close(): Promise<void> };
  /** The keeper of the transit catalog. The service stops its read in the phase `tear down dependencies`. */
  readonly transit?: { close(): Promise<void> };
  /** The store of the counts of the quotas of the channels. The service closes it in the phase `tear down dependencies`. */
  readonly quotas?: { close(): void };
  /** The store of the indicator readings. The service closes it in the phase `tear down dependencies`. */
  readonly readings?: { close(): void };
  /** The store of the snapshot of the start (AL-105). The service closes it in the phase `tear down dependencies`. */
  readonly startSnapshot?: { close(): void };
  /**
   * The sources of the runtime (`Runtime.close`). The service ends their sessions in the phase `tear down dependencies`,
   * after the close of the worker. Thus no fetch reads a closed session.
   */
  readonly sources?: { close(): Promise<void> };
  /**
   * The lock of the home folder (`holdHome`). The service releases it last in the phase `tear down dependencies`, after
   * the log closes. Thus a next runtime starts only after the last event of this runtime.
   */
  readonly home?: { release(): Promise<void> };
  /** This function gives the payload of the route `GET /map`. Without it, the API has no map route. */
  readonly map?: (() => MapPayload) | undefined;
  /** This function gives the payload of the route `GET /health`. Without it, the API has no health route. */
  readonly health?: (() => HealthPayload) | undefined;
  /** This function gives the payload of the route `GET /history`. Without it, the API has no history route. */
  readonly history?: ((since: Instant | null) => HistoryPayload | Promise<HistoryPayload>) | undefined;
  /** This function gives the payload of the route `GET /feed` (`ApiOptions.feed`). */
  readonly feed?: ((since: Instant | null) => FeedPayload | Promise<FeedPayload>) | undefined;
  /** This function gives the payload of the route `GET /interests` (`ApiOptions.interests`). */
  readonly interests?: (() => InterestsPayload) | undefined;
  /** The folder of the built local page. The API serves its files after its routes (`ApiOptions.page`). */
  readonly page?: string | undefined;
  /** The worker of the deploy of the outage call. The service runs it as the worker `outage`, beside the passes. */
  readonly outage?: OutageDeployWorker;
  /** The worker of the receiver of the mesh channel (AL-41-wire). The service operates it as the worker `MESH_WORKER`, beside the passes. */
  readonly mesh?: WorkerLoop;
  /** The worker of the memory status file (AL-256). The service operates it as the worker `MEMORY_STATUS_WORKER`, beside the passes. */
  readonly memoryStatus?: WorkerLoop;
  /** The files of the start. The route `GET /status` gives them. */
  readonly start?: StartStatus;
  /** The watches of the other copies. The route `GET /status` gives the time of the last read of each copy (AL-186). */
  readonly copies?: { watches(): readonly CopyWatch[] };
  /** The exchange with the other copies of the system. */
  readonly exchange?: ServiceExchange;
  /**
   * The parts of the one procedures host (`runtimeHost`, AL-95) beside the API: the exchange of the copies and the intake of
   * the operator. The service always gives the host the part `api` (AL-212).
   */
  readonly hostParts?: Pick<RuntimeHostOptions, "exchange" | "tell">;
  /**
   * The context of the traces (`startTelemetry`, AL-82). The service stops it in the last stage, `flush the output`. Thus each
   * span ends before the process exits. Each profile has this stage.
   */
  readonly telemetry?: { shutdown(): Promise<void> };
}

/**
 * The name of the worker of the exchange.
 *
 * The service keeps one list of names for its servers, its listeners and its workers, and it refuses a name that the
 * list has. On 2026-11-16 the host of the exchange and this worker both had the name `exchange`. Thus a copy with
 * peers and a listener did not start, with the error `runtime already has a transport named exchange`. Today, each part
 * of the one host has the prefix `PROCEDURES_HOST`. No worker takes a name with that prefix.
 */
export const EXCHANGE_WORKER = "exchange-reads";

/** The parts of the exchange in the service. */
export interface ServiceExchange {
  /** The loop of the worker of the exchange. The service operates it as the worker `EXCHANGE_WORKER`. */
  readonly loop?: WorkerLoop;
}

/**
 * This function gives a profile whose drain also holds the pass in flight. The cap of the drain is
 * the larger of the cap of the profile and `passLimit`. A pass ends within `passLimit`, and the
 * drain waits for it and for the other work of the drain together. Thus a shutdown does not cut a pass.
 */
export const holdingPasses = (profile: Profile, passLimit: Duration): Profile => ({
  ...profile,
  phases: profile.phases?.map((phase) => (phase.name === "drain" ? { ...phase, cap: max(phase.cap, { value: passLimit, unit: "ms" }) } : phase)),
});

/** This function adds the worker of the deploy of the outage call, when the instance has one. */
const withOutage = (svc: ServiceBuilder, outage: OutageDeployWorker | undefined): ServiceBuilder =>
  outage === undefined ? svc : svc.worker("outage", outage.worker.knobs, outage.worker);

/** The name of the worker of the memory status file (AL-256). */
export const MEMORY_STATUS_WORKER = "memory-status";

/** The name of the worker of the receiver of the mesh channel (AL-41-wire). */
export const MESH_WORKER = "mesh";

/** This function adds the worker of the receiver of the mesh channel, when the copy has one. */
const withMesh = (svc: ServiceBuilder, mesh: WorkerLoop | undefined): ServiceBuilder => (mesh === undefined ? svc : svc.worker(MESH_WORKER, mesh.knobs, mesh));

// The context of the traces stops in the last stage, after the log and the servers close.
const withTelemetry = (svc: ServiceBuilder, telemetry: Options["telemetry"]): ServiceBuilder =>
  telemetry === undefined ? svc : svc.onPhase("flush the output", () => telemetry.shutdown());

/**
 * This function declares the one service of the process. It starts nothing. `describe()` gives the
 * declaration as data, and `lint()` examines it. Only the entry (`main.ts`) uses `run()`.
 */
export const declare = (options: Options): ServiceBuilder => {
  // The worker of the mesh receiver stops before the log closes, as the worker of the exchange does.
  const meshed = withMesh(parts(options), options.mesh);
  // The memory status file has no dependency. Its writes go on through the whole run (AL-256).
  const svc = options.memoryStatus === undefined ? meshed : meshed.worker(MEMORY_STATUS_WORKER, options.memoryStatus.knobs, options.memoryStatus);
  const exchange = options.exchange;
  // The worker of the exchange stops before the log closes, because the service closes each worker before its dependencies.
  const withWorker = exchange?.loop === undefined ? svc : svc.worker(EXCHANGE_WORKER, exchange.loop.knobs, exchange.loop);
  // The one host declares its server and its listeners on the service: the API, and the exchange and the intake when they are there.
  const withHost = runtimeHost({ ...options.hostParts, api: apiOf(options) }).declare(withWorker);
  return withTelemetry(withHost, options.telemetry);
};

// The options of the API of the one procedures host, from the options of the service.
const apiOf = (options: Options): ApiOptions => ({
  port: options.port,
  loop: options.loop,
  map: options.map,
  health: options.health,
  history: options.history,
  interests: options.interests,
  feed: options.feed,
  page: options.page,
  ...(options.outage === undefined ? {} : { outage: options.outage }),
  ...(options.start === undefined ? {} : { start: options.start }),
  ...(options.copies === undefined ? {} : { copies: options.copies }),
});

// The parts of the service of each runtime: the dependencies, the workers of the passes and of the outage call, the checks and the policies.
const parts = (options: Options): ServiceBuilder =>
  withOutage(
    service("runtime")
      // The dependencies close in the reverse sequence of their connect. Thus the lock of the home folder goes after the log.
      .dependency("home", { system: null, knobs: {}, operations: {} }, { connect: () => undefined, close: () => options.home?.release() })
      .dependency("log", { system: null, knobs: {}, operations: {} }, { connect: () => undefined, close: () => options.log.close() })
      // The check of the log closes before the log: its abort stops the wait for the worker thread (AL-223).
      .dependency("log-check", { system: null, knobs: {}, operations: {} }, { connect: () => undefined, close: () => options.logCheck?.close() })
      .dependency("shapes", { system: null, knobs: {}, operations: {} }, { connect: () => undefined, close: () => options.shapes?.close() })
      .dependency("transit", { system: null, knobs: {}, operations: {} }, { connect: () => undefined, close: () => options.transit?.close() })
      .dependency("quotas", { system: null, knobs: {}, operations: {} }, { connect: () => undefined, close: () => options.quotas?.close() })
      .dependency("readings", { system: null, knobs: {}, operations: {} }, { connect: () => undefined, close: () => options.readings?.close() })
      .dependency("start-snapshot", { system: null, knobs: {}, operations: {} }, { connect: () => undefined, close: () => options.startSnapshot?.close() })
      .dependency("sources", { system: null, knobs: {}, operations: {} }, { connect: () => undefined, close: () => options.sources?.close() })
      .worker("passes", options.loop.worker.knobs, options.loop.worker),
    options.outage,
  )
    // A stuck loop fails liveness. Then the supervisor stops the process and starts it again.
    .check(
      { name: "passes.progress", dependency: null, step: "progress", ownConnection: true, gates: "liveness", poll: { interval: s(5), jitter: 0.1, timeout: s(1) } },
      () => {
        const stuck = options.loop.stuck();
        if (stuck !== undefined) throw new Error(stuck);
        return "ok";
      },
    )
    // The probes have a port of their own. Thus they answer through the whole shutdown.
    .healthServer(probeServer({ port: options.probePort, host: LOOPBACK, server_retry_after: s(1) }))
    // The policies apply to the checks of the service.
    .readiness(READINESS)
    .liveness({ type: "window", failAfter: s(45) })
    .startup(STARTUP_BUDGET)
    .profile(holdingPasses(options.profile, options.loop.times.passLimit))
    // A Windows process cannot catch a signal from its parent. Thus a supervisor sends this message, and the shutdown drains the pass.
    .trigger("ipc-message", { match: STOP_MESSAGE, as: "SIGTERM" });
