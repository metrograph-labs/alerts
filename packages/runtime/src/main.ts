/**
 * This file is the entry of the process, and the only file that uses `run()`. It starts one of two services:
 *
 * - `node src/main.ts` starts the runtime.
 * - `node src/main.ts supervise <folder>` starts the supervisor of the runtime (`supervise.ts`). The boot task starts it.
 * - `node src/main.ts load` loads each module of the runtime, and stops with the code 0. It starts no service. The stage of a
 *   deploy uses it to check the code of a new slot (`deploy.ts`).
 * - `node src/main.ts fold [files|good]` folds the log, writes the snapshot of the start, and stops. It starts no service
 *   (`fold-mode.ts`). With no set, it folds for the set of the next start. `deploy.ts fold` starts it for each set (AL-169).
 *
 * The lifecycle owns the signals of the process. After SIGTERM or Ctrl-C, the service stops in its
 * phases, and the process exits with 0 or 1.
 *
 * The environment gives `PORT` (8080), `PROBE_PORT` (9090), `SERVICE_PROFILE` (`local`) and
 * `ALERTS_HOME` (the folder `.alerts` in the home folder). The value in parentheses is the value
 * without the variable. An empty value counts as no value, and a relative path starts at the working
 * folder. The folder holds the private files of the instance: `config.json`,
 * `secrets.env`, the log `runtime.sqlite`, the outlines `shapes.sqlite` and the counts of the quotas
 * `quotas.sqlite`. It also holds the use reads of the caps, `use.json` (AL-91). No repository holds them.
 *
 * The key `HEALTHCHECKS_PING_URL` of `secrets.env` gives the outside heartbeat (`heartbeat.ts`). The
 * profile `daemon` of the live instance does not start without it. Another profile starts with a warning.
 * The optional key `HEALTHCHECKS_LOUD_PING_URL` gives a second check. The heartbeat sends each ping to it too.
 *
 * The API also serves the built local page of `packages/site/dist` at the path `/`. Build it before the start:
 * `pnpm --filter ./packages/site build`. Without the build, the path `/` gives 404, and the routes still answer. The
 * start line tells if the page is not built, or older than the source files of the checkout.
 *
 * The optional file `copy.json` gives the settings of this copy of the system (`copy.ts`): its rank and the key of its
 * first check. Without the file, the runtime is the only copy.
 *
 * The field `outage` of `config.json` gives the outage call. It needs the keys of Twilio and the key
 * `OUTAGE_TOKEN`. The worker `outage` deploys its Functions to Twilio (`outage.ts`).
 *
 * A copy with other copies reads them over HTTP (`exchange-http.ts`). A copy with the address `listen` serves its
 * shared events on that address. Both need the key `COPY_TOKEN` of `secrets.env`, with 32 or more characters.
 *
 * The start uses the private files `config.json`, `secrets.env` and `copy.json` (`reload.ts`). Files with problems give way
 * to the last good set `start.good.json`. A start that stopped before it was ready also gives way to it. The start is good
 * when the service operates and one pass ended. In the profile `daemon`, a change of the private files that passes the
 * check stops the runtime. The supervisor starts it again.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { availableParallelism, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { getHeapStatistics } from "node:v8";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { configHash, drillInCopy, LOOP_BLOCK_LIMIT, pollPeriod, type LastEndReport } from "@mark1russell7/alerts";
import { watchEventLoop } from "@mark1russell7/lag/node";
import { PUSHOVER_QUOTA, PUSHOVER_RESERVE_NOTICES } from "@mark1russell7/alerts-channel-pushover";
import { OUTAGE_BUNDLE_FILE } from "@mark1russell7/alerts-channel-twilio";
import { smtpTransport } from "@mark1russell7/alerts-channel-email";
import { newsModelAsk, newsModelRule } from "./news-ask.ts";
import { openShapeCache, SHAPES_FILE } from "@mark1russell7/alerts-shapes-nws";
import { realClock, wallClock } from "@mark1russell7/algebra/clock";
import { loadOtelEnv } from "@mark1russell7/otel-ts/node/env";
import { embeddedProcess, type ServiceBuilder } from "@mark1russell7/service";
import { nodeHostPorts } from "@mark1russell7/service/host";
import { checkIntegrityInBackground, type CheckpointWorker, type FoldSnapshot } from "@mark1russell7/sqlite";
import { countOf, errorMessage } from "@mark1russell7/text";
import { redactSecrets } from "@mark1russell7/text/redact";
import { SqliteHostStateStore } from "polite-crawler";
import { STATIC_MAX_BYTES, STATIC_TIMEOUT_MS } from "@mark1russell7/alerts-source-gtfs-alerts";
import { fetchTransport, quotaGate } from "polite-crawler/api";
import { writeFileAtomic } from "@procedures/fs/files";
import { configFilesOf, configSync, SYNC_HELD_FOLDER } from "./config-sync.ts";
import { alertsHome, CONFIG_FILE, ConfigRefused, configPath, envSecrets, PART_FILE_END, PARTS_FOLDER } from "./config.ts";
import { pageFolder, pageWarning, readPageState } from "./api.ts";
import { COPY_TOKEN_KEY } from "./copy.ts";
import { createDrillIntake } from "./drill-intake.ts";
import { createDrillLedger } from "./drill-ledger-call.ts";
import { drillRunOf } from "./drills.ts";
import { configFilesCall, EXCHANGE_TOKEN_LENGTH, exchangeCall } from "./exchange-http.ts";
import { createPositionIntake, FIXES_FILE, readFixes, writeFixes } from "./position-intake.ts";
import { createTellIntake, tellToken, tokenFile } from "./tell-intake.ts";
import { createTouchIntake } from "./touch-intake.ts";
import { createReportIntake, readReportFile, REPORT_FILE, REPORT_TOKEN_FILE } from "./report-intake.ts";
import { ACK_TOKEN_FILE, createAckIntake } from "./ack-intake.ts";
import { CHECK_IN_TOKEN_FILE, createCheckInIntake } from "./checkin-intake.ts";
import type { ExchangePart, TellPart } from "./procedures-host.ts";
import { createGapLedger } from "./gap-ledger-call.ts";
import { createNewsWeek } from "./news-week-call.ts";
import { createPlacementAsk } from "./placement-ask-call.ts";
import { FRONT_FILE } from "./placement-front.ts";
import { heartbeat, HEARTBEAT_EVERY, heldOf } from "./heartbeat.ts";
import type { Pass } from "./runtime.ts";
import { COVERAGE_FILE, coverageFile } from "./coverage-file.ts";
import { LAG_FILE, lagFile } from "./lag-file.ts";
import { holdHome } from "./home-lock.ts";
import { quotaNote } from "./quota.ts";
import { pressNotes } from "./presses.ts";
import { replyNotes } from "./replies.ts";
import { spendNotes } from "./balance.ts";
import { USE_FILE, useFile } from "./spend-use.ts";
import { PROFILES, declare } from "./index.ts";
import { daemonCheck, instanceCheck, instanceContextKey, instanceContextKeyParts, instanceUpgradeContextKeys, ledgerChecks, LOUD_PING_URL_KEY, openInstance, pingHold, pingKeyOf, pingReach, pingTargets, sourcePace, strayLeavesText, userAgent } from "./instance.ts";
import { openCheckedRuntimeLog, RECOVERY_PROBLEMS } from "./log.ts";
import { logChecker, logCheckPath } from "./log-check.ts";
import { CHANCES_SETTINGS_FILE, CHANCES_STATE_FILE, chancesJob, parseChancesSettings, runChancesChild } from "./chances-job.ts";
import { fetchTransmitterState, NWR_MAX_BYTES, NWR_READS_FILE, nwrJob } from "./nwr-outages.ts";
import { KEPT_PAGES_FILE, KEPT_REPORTS_FILE, openKeptReports, parseKeptPages } from "./kept-reports.ts";
import { blockLine, startLoopWatch, type LoopWatch } from "./loop-watch.ts";
import { foldText, writeFold } from "./fold-mode.ts";
import { blockTally, markedAnswers, monoNow, startBlockWatch, type BlockWatch, type PhaseScope } from "./block-watch.ts";
import { MEMORY_STATUS_EVERY, memoryStatusLoop, memoryStatusPath, memoryStatusReader } from "./memory-status.ts";
import { statusKills } from "./host-memory.ts";
import { hostFloorCache, hostMetrics, keepHostHistory } from "./host-metrics.ts";
import { GC_SETTLE, gcTally, watchGc } from "./gc-tally.ts";
import { checkpointNoteLine, startRuntimeCheckpoints, WAL_AUTO_CHECKPOINT } from "./checkpoint-worker.ts";
import { fileBundleStore } from "./outage.ts";
import { takeNoteText, type ExchangeRound, type PeerMemory } from "./peers.ts";
import { loadPriors } from "./priors.ts";
import { openReadingStore, READINGS_FILE } from "./readings.ts";
import { routeLineText } from "./route-line.ts";
import { scaleRead } from "./scale-line.ts";
import { CANARY_AGES_FILE, openCanaryAges } from "./canary-ages.ts";
import { openRequestTimes, REQUEST_TIMES_FILE, SOURCE_TRANSPORT_LIMIT } from "./request-times.ts";
import { GOOD_FILE, privateFiles, readStartTexts, reloadHook, startConfig, type CheckedStart, type CheckOf, type StartUse } from "./reload.ts";
import { shapeReport, zoneCodesText } from "./shapes.ts";
import { openTransitCache, TRANSIT_FILE, transitReport, transitText } from "./transit.ts";
import { openTransitPlacesCache, placesReport, TRANSIT_PLACES_FILE, TRANSIT_PLACES_SWITCH } from "./transit-places.ts";
import { hostFolder, signalWarning } from "./host.ts";
import { PLANNED_STOP_FILE, plannedStopText } from "./loop-notice.ts";
import { lastHoldPath, lastHoldText, parseLastHold } from "./hold.ts";
import { lastEndOfTail, lastEndReport, lastEndText, programLogPath, readLogTail } from "./last-end.ts";
import { recordRunningCode } from "./running.ts";
import { checkoutOf, DEPLOY_MARK_FILE, deployMarkEnd, liveRoot, slotsOfCheckout } from "./slots.ts";
import { openStartSnapshots, SNAPSHOT_UPGRADES, sourcePartChanges, START_SNAPSHOT_FILE, START_SNAPSHOTS_FOLDER, startReadText, type ContextKeyParts } from "./start-snapshot.ts";
import { supervisor } from "./supervise.ts";
import { snapshotWriteLine, timedSnapshot } from "./timed-snapshot.ts";
import { exportedLogger, exportLogger, outputOf, timedLogger } from "./output.ts";
import { metricQueryOf, OTEL_ENV_FILE, runtimeExport, runtimeVersion, SERVICE_NAME, startTelemetry, traceViewOf } from "./telemetry.ts";

// Each line of the runtime starts with the time of the wall clock: the log file of the runtime has no other time (AL-120).
// Each line also goes to the log export, when the settings of the export name an endpoint (`telemetry.ts`).
const out = outputOf(exportedLogger(timedLogger(), exportLogger(SERVICE_NAME)));

// The watch of long blocks (AL-119). Its worker writes a line to the error output during a block of 10 s or more. The
// supervisor writes that output to the log file of the runtime, thus a liveness stop in a block has its cause on file.
let blockWatch: BlockWatch | undefined;

/** This function names one step of synchronous work for the watch of long blocks (AL-222). With no watch, the step runs with no name. */
const within: PhaseScope = (phase, work) => (blockWatch === undefined ? work() : blockWatch.within(phase, work));

/**
 * This function gives the transport with a name for the work after each answer (AL-222). That work is the parse and the
 * map of a source, and the work of the store of shapes. It ends before the next turn of the event loop.
 */
const namedAnswers = <A extends readonly unknown[], R>(call: (...args: A) => Promise<R>): ((...args: A) => Promise<R>) => markedAnswers(call, () => blockWatch?.untilTurn("host: work after an answer"));

// The floor of the memory of the host from the metric store of the export.
const sinkFloor = async (address: string, copy: string, wall: ReturnType<typeof wallClock>, agent: string, fallback: () => number | undefined, onError: (error: unknown) => void): Promise<() => number | undefined> => {
  const { HOST_SINK_LIMIT, hostSinkFloor, hostSinkReadings } = await import("./host-sink.ts");
  const sink = { address, copy, pace: sourcePace(realClock, wall, 1), transport: namedAnswers(fetchTransport({ userAgent: agent, timeoutMs: HOST_SINK_LIMIT })) };
  return hostSinkFloor({ read: (at, signal) => hostSinkReadings(sink, at, signal), now: () => wall.now(), fallback, onError });
};

// The field of the old count of the out-of-memory stops of the host, or no field (AL-285).
const killsPart = (lastKills: number | undefined): { readonly lastKills?: number } => (lastKills === undefined ? {} : { lastKills });

// The text of a small file, or undefined: the file `DEPLOY_MARK_FILE` of the host (AL-208) and the files of `/proc` (AL-256).
// Each answer of the exchange reads `DEPLOY_MARK_FILE` again, thus a new deploy shows at once.
const smallText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

/** This function gives a port from the environment, or the fallback when the variable is not set. */
const port = (name: string, fallback: number): number => {
  const text = process.env[name];
  const value = text === undefined ? fallback : Number(text);
  if (!Number.isInteger(value) || value < 0 || value > 65535) throw new Error(`${name} is not a port: ${text}`);
  return value;
};

/** This function makes the service of the runtime from the environment and the private files. */
// The mode `fold` (AL-153) folds the log and writes the snapshot of the start, then it gives no service (`fold-mode.ts`).
// It folds for the set of the next start, or for the set that `pick` names (AL-169).
async function runtime(fold: boolean, pick?: StartUse): Promise<ServiceBuilder | undefined> {
  const name = process.env["SERVICE_PROFILE"] ?? "local";
  const profile = PROFILES[name];
  if (profile === undefined) throw new Error(`SERVICE_PROFILE is "${name}". The profiles are: ${Object.keys(PROFILES).join(", ")}.`);
  // A fault of the watch stops only the watch.
  try {
    blockWatch = startBlockWatch({ target: 2, onError: (error) => out.error(`The watch of long blocks stopped: ${errorMessage(error)}`) });
    blockWatch.phase("start: files");
  } catch (error) {
    out.error(`The watch of long blocks did not start: ${errorMessage(error)}`);
  }

  const home = alertsHome(process.env, process.cwd());
  // The report of the end of the last run (AL-222). The start reads the end of the log of the program before its first line.
  // Thus the end of that log is the end of the last run. The answer of the exchange gives the report to the other copies.
  let lastEnd: LastEndReport | undefined;
  if (!fold && name === "daemon") {
    const startedAt = Math.round(performance.timeOrigin);
    try {
      lastEnd = lastEndReport(startedAt, lastEndOfTail(await readLogTail(programLogPath(home)), startedAt));
      out.log(lastEndText(lastEnd));
    } catch (error) {
      out.error(`The end of the log of the last run was not read: ${errorMessage(error)}`);
    }
  }
  // The supervisor wrote the end of the last hold before it started this process. The log and the health route name the hold.
  const lastHold = !fold && name === "daemon" ? parseLastHold(smallText(lastHoldPath(hostFolder(home)))) : undefined;
  if (lastHold !== undefined) out.log(lastHoldText(lastHold));
  // The lock of the home folder comes before each read and each write of its files (AL-58). A second runtime on the folder
  // stops here. A start that stops after this line leaves a stale lock, and the next start removes it.
  const held = await holdHome(home, nodeHostPorts());
  if (held.recovered !== undefined) out.log(`The lock of a runtime that stopped went: ${held.recovered}`);
  // The record of the code of this start (AL-167). The probes of a deploy do not tell the slot that runs.
  // Its commit time is the order of the outage deploy (AL-295).
  let codeTime: number | undefined;
  let codeCommit: string | undefined;
  if (!fold) {
    const checkout = checkoutOf(liveRoot(process.env, process.argv[1], join(fileURLToPath(new URL(".", import.meta.url)), "..")));
    const record = await recordRunningCode(await slotsOfCheckout(checkout), checkout, hostFolder(home), process.pid, new Date()).catch((error: unknown) => {
      out.error(`The record of the running code was not written: ${errorMessage(error)}`);
      return undefined;
    });
    codeTime = record?.time;
    codeCommit = record?.commit;
  }

  // The start checks config.json with the keys of secrets.env and the settings of copy.json. Files with problems, or files
  // of a start that stopped before it was ready, give way to the last good set. A problem names the line and the key of a
  // bad line, or the code of a read error. It holds no value, no address, no URL and no path.
  // The last good set holds the keys, thus each file that the start writes has the permissions 0600.
  const checkOf: CheckOf = name === "daemon" ? daemonCheck : instanceCheck;
  const files = privateFiles(home, configPath(process.env, process.cwd()));
  // The mode fold is not a start: it does not change the start marker or the last good set. Thus it uses the set that the next start uses.
  const startPorts = fold
    ? { write: () => Promise.resolve(), remove: () => Promise.resolve() }
    : { write: (path: string, text: string) => writeFileAtomic(path, text, { mode: 0o600 }), remove: (path: string) => rm(path, { force: true }) };
  const loaded = await startConfig(files, checkOf, startPorts, pick);
  if (fold) {
    // The fold names its set. When the two sets have the same texts, they have one key, thus a fold for the good set does nothing new.
    if (pick === "good" && loaded.same) {
      out.log("The last good set has the same texts as the private files. Their snapshot is one snapshot, thus this fold stops.");
      held.lock.release();
      return undefined;
    }
    out.log(`The mode fold folds for the set of ${loaded.use === "files" ? "the private files" : `the last good set ${GOOD_FILE}`}.`);
  }
  if (loaded.use === "good") out.error(`The runtime uses the last good set ${GOOD_FILE} of the private files:\n- ${loaded.fallback.join("\n- ")}`);
  for (const note of loaded.notes) out.error(note);
  // The settings of this copy of the system, from the files of the start.
  const copy = loaded.copy;
  // The context of the traces, with the resource of this copy (AL-82). The service stops it. The spans and the log records leave the process only
  // when the environment or the file otel.env of the private files names an endpoint (telemetry.ts).
  const otelEnv = loadOtelEnv(join(home, OTEL_ENV_FILE));
  if (otelEnv.ignored.length > 0) out.error(`The file ${OTEL_ENV_FILE} has variables with no OTEL_ prefix. The runtime does not set them: ${otelEnv.ignored.join(", ")}.`);
  const telemetry = startTelemetry({ version: await runtimeVersion(), copy: copy.id, ...(await runtimeExport()) });
  // The local page opens the trace of a failed read at this address.
  const traceView = traceViewOf();
  if (traceView.problem !== undefined) out.error(traceView.problem);
  // The metric store that gets the gauges of the host, when the settings of the export name one.
  const metricStore = metricQueryOf();
  if (metricStore.problem !== undefined) out.error(metricStore.problem);
  const peers = copy.peers ?? [];
  if (peers.length > 0) out.log(`This runtime is the copy ${copy.id} with rank ${String(copy.rank)}. The other copies: ${peers.map((peer) => peer.id).join(", ")}.`);
  const keys = loaded.keys;
  const values = Object.values(keys);

  const secret = envSecrets(keys);
  const wall = wallClock();
  const config = loaded.parsed;
  // Each request to the server of another party has this User-Agent.
  const agent = userAgent(config.config.contact);

  // The exchange with the other copies. Each copy has the same token, and a problem holds no value of the token.
  const exchanges = peers.length > 0 || copy.listen !== undefined;
  const token = exchanges ? secret(COPY_TOKEN_KEY) : undefined;
  if (exchanges && (token === undefined || token.length < EXCHANGE_TOKEN_LENGTH)) {
    throw new ConfigRefused([`The file secrets.env needs ${COPY_TOKEN_KEY} with ${String(EXCHANGE_TOKEN_LENGTH)} or more characters. A copy with other copies or the address listen uses it.`]);
  }
  // Each problem of a page goes to the output. A failed read of a copy goes to the output once when it starts and once when it ends.
  const failing = new Set<string>();
  const onExchange = (round: ExchangeRound): void => {
    for (const problem of round.problems) out.error(redactSecrets(`The exchange: ${problem}`, values));
    for (const id of round.conflicts) out.error(`The exchange: the import ${id} has the id of a different event of the log. The log kept its event.`);
    for (const peer of peers) {
      const failure = instance.copies?.worker?.failure(peer.id);
      if (failure !== undefined && !failing.has(peer.id)) {
        failing.add(peer.id);
        out.error(redactSecrets(`The reads of the copy ${peer.id} fail: ${failure}`, values));
      } else if (failure === undefined && failing.delete(peer.id)) {
        out.log(`The reads of the copy ${peer.id} work again.`);
      }
    }
  };

  // The count of the Pushover messages of the month. The file keeps it across a restart. The key names the application, not its token.
  const quotas = new SqliteHostStateStore(join(home, "quotas.sqlite"));
  // The file of the use reads holds amounts of the account. Thus only the user of the folder reads it.
  const uses = useFile({
    write: (text) => writeFileAtomic(join(home, USE_FILE), text, { mode: 0o600 }),
    onError: (error) => out.error(`A write of ${USE_FILE} failed: ${error instanceof Error ? error.name : typeof error}.`),
  });
  // The coverage report of each watched place and kind, with the health of each source (AL-196). It names the places, thus only the user of the folder reads it.
  const coverageReport = coverageFile({
    write: (text) => writeFileAtomic(join(home, COVERAGE_FILE), text, { mode: 0o600 }),
    onError: (error) => out.error(`A write of ${COVERAGE_FILE} failed: ${error instanceof Error ? error.name : typeof error}.`),
  });
  // The lag of each feed from the reports of the merge state, for the delays of the atlas (AL-14). The measure reads each report, thus it comes at most one time in each hour.
  const lagReport = lagFile({
    write: (text) => writeFileAtomic(join(home, LAG_FILE), text, { mode: 0o600 }),
    onError: (error) => out.error(`A measure or write of ${LAG_FILE} failed: ${error instanceof Error ? error.name : typeof error}.`),
  });
  const pushoverQuota = quotaGate(PUSHOVER_QUOTA, { key: "pushover:app", store: quotas, now: () => wall.now() });
  const pushoverReserveNotices = quotaGate(PUSHOVER_RESERVE_NOTICES, { key: "pushover:reserve-notices", store: quotas, now: () => wall.now() });

  // The outside heartbeat. Without it, a stop of this process is silent. The check of the profile daemon needs it.
  // Each check has its own hook, thus a slow ping to one check does not hold the other. The loud check gets only the success pings.
  const targets = pingTargets(secret, copy);
  if (!targets.some((target) => target.key === pingKeyOf(copy))) out.warn(`The file secrets.env has no ${pingKeyOf(copy)}. This runtime has no outside heartbeat.`);
  const beats = targets.map((target) =>
    heartbeat({
      url: target.url,
      fetch,
      clock: wall,
      userAgent: agent,
      held: (at) => heldOf(instance.runtime.state(), at),
      // The body of each ping tells the state of each quota, and each failed read of the replies or of the spend. Thus the check shows the reserve.
      notes: () => [...instance.quotas().map(quotaNote), ...replyNotes(instance.replies), ...pressNotes(instance.presses), ...spendNotes(instance.spend)],
      // The shared loud check gets only the success pings, after a steady run (AL-100). Thus it calls only when no copy can
      // tell the person, and one time for each outage.
      successOnly: target.successOnly,
      steadyAfter: target.steadyAfter,
      // The repeated ends of this copy are one incident of its first check. The loud check has no such hold.
      ...pingHold(target, () => instance.endGroup),
      // The loud check does not count a stuck channel that reaches only a machine. The first check gets each fail.
      ...pingReach(target, config.config),
      onError: (message) => out.error(redactSecrets(target.key === LOUD_PING_URL_KEY ? `The loud check: ${message}` : message, values)),
    }),
  );

  // A copy with the field configFrom takes config.json and the parts from that copy (AL-17). The sync writes the files before a
  // read of the reload hook, thus the hook reads the whole set and starts the runtime again.
  const configSource = copy.configFrom === undefined ? undefined : peers.find((peer) => peer.id === copy.configFrom);
  const sync =
    name !== "daemon" || configSource === undefined || token === undefined
      ? undefined
      : configSync({
          source: configSource,
          files,
          checkOf,
          read: () => instance.copies?.worker?.watches().find((watch) => watch.copy === configSource.id)?.read,
          call: configFilesCall({ token }),
          clock: wall,
          ports: {
            read: () => readStartTexts(files),
            makeFolder: async (path) => {
              await mkdir(path, { recursive: true, mode: 0o700 });
            },
            write: (path, text) => writeFileAtomic(path, text, { mode: 0o600 }),
            remove: (path) => rm(path, { force: true }),
            // A set that changes the snapshot key waits in the host folder (AL-179). `deploy.ts files --held` folds and starts it.
            hold: async (served) => {
              const held = join(hostFolder(home), SYNC_HELD_FOLDER);
              await rm(held, { recursive: true, force: true });
              await mkdir(join(held, PARTS_FOLDER), { recursive: true, mode: 0o700 });
              for (const part of served.parts) await writeFileAtomic(join(held, PARTS_FOLDER, `${part.name}${PART_FILE_END}`), part.text, { mode: 0o600 });
              await writeFileAtomic(join(held, CONFIG_FILE), served.config, { mode: 0o600 });
            },
          },
          // A new or changed source is not in the key, but a start can fold the whole log for it (AL-306).
          keyChanged: (checked) => {
            const next = contextKeysOf(home, checked);
            return next.key !== instance.runtime.contextKey() || sourcePartChanges(instance.runtime.contextKeyParts(), next.parts).length > 0;
          },
          report: (message) => out.error(`The sync of the configuration: ${message}`),
        });
  // A change of the private files, or a restart request, restarts the runtime. Only the profile daemon has a supervisor that starts it again.
  const reload =
    name === "daemon"
      ? reloadHook({
          files,
          checkOf,
          ...(sync === undefined
            ? {}
            : {
                beforeRead: async () => {
                  await sync.step();
                },
              }),
          started: loaded.texts,
          request: loaded.request,
          restart: (cause) => {
            const reason = cause === "requested" ? "A restart request came." : "The private files changed, and they pass the check.";
            out.error(`${reason} The runtime stops, and the supervisor starts it again.`);
            // The mark tells the supervisor that this stop is planned. Thus the stop does not count toward a loop (AL-294).
            void writeFileAtomic(join(hostFolder(home), PLANNED_STOP_FILE), plannedStopText(cause, Date.now()))
              .catch((error: unknown) => out.error(`The mark of the planned stop was not written: ${errorMessage(error)}`))
              .then(() => service.lifecycle?.shutdown(cause === "requested" ? "A restart request came." : "The private files changed."));
          },
          onRefused: (problems) => out.error(`A change of the private files has problems. The runtime keeps its files:\n- ${problems.join("\n- ")}`),
        })
      : undefined;
  // The start is good after the startup of the service and one pass. Then the start writes the last good set, and it removes the
  // start marker. A stop before that point gives way to the last good set at the next start with the same files.
  let marked = false;
  // The time of the good start and the tally of the blocks, for the memory status file (AL-256).
  let readyAt: number | undefined;
  const blocks = blockTally();
  // The tally of the garbage collection (AL-274). Only the profile daemon has the memory status file, thus only it observes.
  const gc = gcTally();
  const stopGc = !fold && name === "daemon" ? watchGc({ tally: gc, wall: () => wall.now(), heapUsed: () => getHeapStatistics().used_heap_size }) : undefined;
  // The watch of the event loop starts at the good start (AL-88). A start folds the log in one block, and the ready window of the supervisor measures it.
  let loopWatch: LoopWatch | undefined;
  // The worker of checkpoints (AL-222). It starts at the good start, thus the start has no more threads.
  let checkpoints: CheckpointWorker | undefined;
  // The automatic checkpoint of the main connections of the log, the readings and the snapshots: 0 while the worker operates.
  const autoCheckpoint = (pages: number): void => {
    try {
      log.autoCheckpoint(pages);
      readings.autoCheckpoint(pages);
      opened?.autoCheckpoint(pages);
    } catch (error) {
      out.error(`The limit of the automatic checkpoint did not change: ${errorMessage(error)}`);
    }
  };
  const startCheckpoints = (): void => {
    try {
      checkpoints = startRuntimeCheckpoints({
        files: [logPath, join(home, READINGS_FILE), join(home, START_SNAPSHOT_FILE)],
        folders: [join(home, START_SNAPSHOTS_FOLDER)],
        onNote: (note) => within("checkpoint: note of the worker", () => out.error(checkpointNoteLine(note))),
        // A worker that ends with no stop gives the checkpoints back to the main connections. Thus each WAL file stays small.
        onEnd: (error) => {
          out.error(`The worker of checkpoints stopped${error === undefined ? "" : `: ${errorMessage(error)}`}. The main thread does the checkpoints again.`);
          autoCheckpoint(WAL_AUTO_CHECKPOINT);
        },
      });
    } catch (error) {
      out.error(`The worker of checkpoints did not start: ${errorMessage(error)}`);
      return;
    }
    checkpoints.ready.then(
      () => autoCheckpoint(0),
      (error: unknown) => out.error(`The worker of checkpoints did not start: ${errorMessage(error)}`),
    );
  };
  // The work of the good start: the check of the log, the loop watch, the outage call and the notes of the start.
  const goodStart = (): void => {
    // The integrity check of the log operates in a worker thread, at most one time in a day (AL-223).
    void logCheck.step();
    // The checkpoints of the WAL files operate in a worker thread (AL-222).
    startCheckpoints();
    // Each block of 1 s or more goes to the output at once, and the next pass writes it into the log. Thus a stop after a
    // block has its cause on file.
    loopWatch = startLoopWatch({
      watch: watchEventLoop({ limitMs: LOOP_BLOCK_LIMIT }),
      mono: () => performance.now(),
      wall: () => wall.now(),
      onBlock: (block) =>
        within("loop watch: report of a block", () => {
          // The start of the block on the clock of the ring of the block watch names the phase of the block (AL-222).
          const from = monoNow() - (wall.now() - block.at);
          const phases = blockWatch?.phasesOf(from, from + block.size);
          // The tally of the memory status file gets the longest phase of each block (AL-256), and the time of the garbage
          // collection inside the block (AL-274). The observer gives the pauses after the block, thus the entry waits for them.
          const phase = phases?.[0]?.phase ?? "none";
          setTimeout(() => blocks.add({ phase, ms: block.size, at: block.at, gcMs: gc.within(block.at, block.at + block.size) }), GC_SETTLE).unref();
          out.error(blockLine(block, phases, blockWatch?.workerOf(from, from + block.size)));
          instance.loop.wake();
        }),
    });
    // The levels of the copy against the scale line of its host. The first pass is done, thus the open incidents have a count.
    const scale = scaleRead(instance.levels(), { cpu: availableParallelism(), memory: totalmem(), heapLimit: instance.routeLine.heapLimit });
    out.log(scale.text);
    for (const warning of scale.warnings) out.warn(warning);
    // The deploy of the outage call waits for the good start and its steady wait (AL-112).
    instance.outage?.steady();
    void loaded.ready().then((notes) => {
      for (const note of notes) out.error(note);
    });
  };

  // Each part of the work after a pass has a name (AL-222). A pass after a write of the snapshot runs this work outside the
  // step "pass: work after the pass".
  const onPass = (pass: Pass): void => {
    within("after pass: heartbeats", () => {
      for (const beat of beats) beat(pass);
    });
    within("after pass: log check and reload hook", () => {
      // After the good start, each pass starts the check of the log when it is due (AL-223). Most passes start nothing.
      if (marked) void logCheck.step();
      // The weekly read of the chances starts a child process when it is due (AL-267). With no chances.json, it does nothing.
      if (marked) void chances.step();
      // The daily read of the outage list of the weather radio. With no call sign in chances.json, it does nothing.
      if (marked) void nwr.step();
      reload?.onPass();
    });
    // The use reads of the cap of Twilio go into the private folder when they change (AL-91).
    const useReads = instance.useReads;
    if (useReads !== undefined) within("after pass: use reads", () => uses.update(useReads()));
    within("after pass: coverage report", () => coverageReport.update(pass.view));
    within("after pass: lag report", () => lagReport.update(pass.view.at, () => instance.runtime.state().merge.reports));
    if (marked || service.lifecycle?.state !== "running") return;
    marked = true;
    readyAt = wall.now();
    blockWatch?.phase("run after the good start");
    within("after pass: steps of the good start", goodStart);
  };

  blockWatch?.phase("start: open and fold of the log");
  // A broken log file goes into quarantine. The new file gets each event that the salvage reads, and a system report tells the loss.
  // The log and the snapshots prepare their statements at their open. Thus they open after `startTelemetry`, and each statement gets its span.
  const logPath = join(home, "runtime.sqlite");
  const openedAt = wall.now();
  const { log, recovered, checked } = openCheckedRuntimeLog(logPath, { now: () => wall.now() });
  // The check of the log after the start (AL-223). The stop of the service aborts it, and the state file keeps `running`.
  const logStop = new AbortController();
  const checkPath = logCheckPath(logPath);
  const logCheck = logChecker(
    {
      now: () => wall.now(),
      read: () => readFile(checkPath, "utf8").catch((error: unknown) => (error instanceof Error && "code" in error && error.code === "ENOENT" ? undefined : Promise.reject(error))),
      write: (text) => writeFileAtomic(checkPath, text, { mode: 0o600 }),
      // A child process at the lowest priority: an abort stops it at once, and it stops itself when the runtime is gone (AL-226).
      check: (signal) => checkIntegrityInBackground(logPath, { quick: true, limit: RECOVERY_PROBLEMS, signal, isolation: "process" }),
      onFailed: (integrity) => {
        out.error(`The integrity check of the log found ${countOf(integrity.problems.length, "problem")}. The next start checks the file and recovers it.`);
        instance.loop.wake();
      },
      onError: (message) => out.error(message),
    },
    { checkedAt: checked ? openedAt : undefined, signal: logStop.signal },
  );
  // The weekly read of the measured chances (AL-267): a child process at the lowest priority. The stop of the service aborts it.
  const readOptional = (path: string): Promise<string | undefined> =>
    readFile(path, "utf8").catch((error: unknown) => (error instanceof Error && "code" in error && error.code === "ENOENT" ? undefined : Promise.reject(error)));
  const chancesStatePath = join(home, CHANCES_STATE_FILE);
  const chances = chancesJob(
    {
      now: () => wall.now(),
      readSettings: () => readOptional(join(home, CHANCES_SETTINGS_FILE)),
      readState: () => readOptional(chancesStatePath),
      writeState: (text) => writeFileAtomic(chancesStatePath, text, { mode: 0o600 }),
      run: (settings, signal) => runChancesChild({ home, live: logPath, copy: copy.id, settings, signal }),
      onError: (message) => out.error(message),
    },
    { signal: logStop.signal },
  );
  const nwrPath = join(home, NWR_READS_FILE);
  const nwrPace = sourcePace(realClock, wall, 1);
  const nwrTransport = namedAnswers(fetchTransport({ userAgent: agent, maxBytes: NWR_MAX_BYTES }));
  const nwr = nwrJob(
    {
      now: () => wall.now(),
      // The weekly read tells bad settings. Then this read is off.
      callSign: async () => {
        const text = await readOptional(join(home, CHANCES_SETTINGS_FILE));
        const parsed = text === undefined ? undefined : parseChancesSettings(text);
        return parsed?.ok === true ? parsed.settings.nwr : undefined;
      },
      read: () => readOptional(nwrPath),
      write: (text) => writeFileAtomic(nwrPath, text, { mode: 0o600 }),
      fetch: (callSign, signal) => fetchTransmitterState(callSign, nwrPace, nwrTransport, signal),
      onError: (message) => out.error(message),
    },
    { signal: logStop.signal },
  );
  if (recovered !== undefined) out.error(`The log file was broken. It is in the quarantine folder ${recovered.quarantine}. The new log kept ${String(recovered.added)} events and lost ${String(recovered.lost)}.`);
  // The snapshots of the start (AL-105), one for each key (AL-169). A salvaged log has a new key, and the clear frees the rows of the old log.
  const snapshot = openStartSnapshots(home, {
    onQuarantine: () => out.error(`A file of the snapshots of the start was broken. It is in quarantine, and the start folds the whole log.`),
  });
  if (snapshot.fault !== undefined) out.error(`The folder ${START_SNAPSHOTS_FOLDER} did not open (${snapshot.fault}). Each start folds the whole log.`);
  if (recovered !== undefined) snapshot.store?.clear();
  // Each write of the snapshot gives one line with its time (AL-123). Thus a block of the event loop at a write has its cause in the log.
  const opened = snapshot.store;
  // Each part of the write after a pause has a name up to the next turn of the event loop (AL-222).
  const chunkPause = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => blockWatch?.untilTurn("snapshot: chunk of the write"));
  const namedChunks = (store: FoldSnapshot): FoldSnapshot => ({ ...store, writeInChunks: (key, mark, rows, chunks) => store.writeInChunks(key, mark, rows, { pause: chunkPause, ...chunks }) });
  const startStore = opened === undefined ? undefined : { ...namedChunks(timedSnapshot(opened, (write) => out.log(snapshotWriteLine(write)))), close: () => opened.close() };
  // A broken file of shapes goes into quarantine, and the store starts empty. Then the outlines come again from the NWS API.
  const shapes = openShapeCache(join(home, SHAPES_FILE));
  if (shapes.quarantined !== undefined) out.error(`The file ${SHAPES_FILE} was broken. It is in quarantine, and the store of shapes starts empty.`);
  // A broken file of readings goes into quarantine, and the store starts empty. Each series has no read until its history fills again.
  const readings = openReadingStore(join(home, READINGS_FILE));
  if (readings.quarantined !== undefined) out.error(`The file ${READINGS_FILE} was broken. It is in quarantine, and the store of readings starts empty.`);
  // A broken file of the canary ages gives no ages: each age check keeps its hand limit until the ages fill again (AL-207).
  const canaryAges = openCanaryAges(join(home, CANARY_AGES_FILE), { onBad: (problem) => out.error(`The canary ages are not used: ${problem}.`) });
  // The file kept-pages.json turns on the reads of the status pages with no history. A bad file stops only these reads.
  const keptText = await readOptional(join(home, KEPT_PAGES_FILE)).catch((error: unknown) => void out.error(`The read of ${KEPT_PAGES_FILE} failed: ${errorMessage(error)}`));
  const keptPages = keptText === undefined ? undefined : parseKeptPages(keptText);
  if (keptPages?.ok === false) out.error(`${keptPages.reason} The runtime keeps no report of a status page.`);
  const keptReports =
    keptPages?.ok === true && keptPages.pages.length > 0
      ? { pages: keptPages.pages, reports: openKeptReports(join(home, KEPT_REPORTS_FILE), (problem) => out.error(`The kept reports have a problem: ${problem}.`)) }
      : undefined;
  // A broken file of the request times gives no times: each request keeps the limit of its source until the times fill again.
  const requestTimes = openRequestTimes(join(home, REQUEST_TIMES_FILE), { onBad: (problem) => out.error(`The request times are not used: ${problem}.`) });
  // A bad copy of the transit catalog gives no feed. The next good read of the catalog replaces the file.
  const transit = openTransitCache(join(home, TRANSIT_FILE), (problem) => out.error(`The copy of the transit catalog is not used: ${problem}.`));
  // Only the profile daemon has a supervisor that starts the runtime again. Each other profile tells the person to start it again.
  const restart = (what: string, reason: string): void => {
    if (name !== "daemon") {
      out.error(`${what} Start the runtime again to use them.`);
      return;
    }
    out.error(`${what} The runtime stops, and the supervisor starts it again.`);
    void service.lifecycle?.shutdown(reason);
  };
  // The priors of the shadow score. A fault of the file stops only the score.
  const priors = loadPriors((message) => out.error(message));
  // The intake of the messages of the operator (AL-92). Only the entry tell of config.json opens it.
  const tellConfig = config.config.tell;
  const tellIntake = tellConfig === undefined ? undefined : createTellIntake({ config: tellConfig, recipients: config.recipients, now: () => wall.now() });
  // The intake of the reports of local producers (AL-242). It is on the listener of the intake of the operator, with its own token.
  // The file reports.ndjson of the home keeps each report that the log does not have (AL-243). A broken line gives a problem, and the start goes on.
  const reportPath = join(home, REPORT_FILE);
  const storedReports = tellConfig === undefined ? undefined : await readReportFile(reportPath);
  for (const problem of storedReports?.problems ?? []) out.error(problem);
  const reportIntake =
    storedReports === undefined
      ? undefined
      : createReportIntake({
          recipients: config.recipients,
          now: () => wall.now(),
          file: { path: reportPath, known: (id) => log.has(id), stored: storedReports, onFault: (error) => out.error(`The runtime did not write the file ${REPORT_FILE}: ${error instanceof Error ? error.name : typeof error}.`) },
        });
  if (reportIntake !== undefined && reportIntake.size() > 0) out.log(`The intake of the reports gives ${countOf(reportIntake.size(), "stored report")} to the next fetch.`);
  // The intake of the fixes of the moving places (AL-40). It is on the listener of the intake of the operator. The file fixes.json
  // gives the last fix of each moving place at the start. No line of the log holds a position.
  const moving = config.config.places.some((place) => place.moving !== undefined);
  const stored = tellIntake === undefined || !moving ? undefined : await readFixes(home, config.config);
  if (stored?.problem !== undefined) out.error(stored.problem);
  const positionIntake =
    stored === undefined
      ? undefined
      : createPositionIntake({ config: config.config, fixes: stored.fixes, write: (fixes) => writeFixes(home, fixes), onFault: (error) => out.error(`The runtime did not write the file ${FIXES_FILE}: ${errorMessage(error)}`) });
  if (moving && tellIntake === undefined) out.error("The configuration has a moving place, but no entry tell. This copy takes no fix, and it does not watch the moving places.");
  // The token of the check-in links (AL-273). It gets only the procedure alerts.checkin, thus a link in a push holds no token of the operator.
  const checkInToken = tellIntake === undefined || (config.config.checkIns ?? []).length === 0 ? undefined : await tokenFile(home, CHECK_IN_TOKEN_FILE);
  if (checkInToken !== undefined && copy.phoneIntake === undefined) out.log("The reminders of the check-ins have no check-in link: copy.json has no phoneIntake.");
  // The token of the acknowledgment links. It gets only the procedure alerts.ack, as the token of the check-in links.
  const ackToken = tellIntake === undefined ? undefined : await tokenFile(home, ACK_TOKEN_FILE);
  if (ackToken === undefined || copy.phoneIntake === undefined) out.log(`The life-safety messages have no acknowledgment link: ${ackToken === undefined ? "the configuration has no entry tell, thus the copy has no ack.token" : "copy.json has no phoneIntake"}.`);
  // The gauges of the memory of the host (AL-312), on a meter provider of their own with a pull reader.
  const hostMemory = hostMetrics(copy.id);
  // The answer of the exchange tells the free memory of the host and its floor from the history in the store (AL-312). The
  // floor comes again once an hour. A note older than 3 writes of the memory status file is not a read of the host.
  const storeFloor = hostFloorCache({ store: readings, copy: copy.id, now: () => wall.now(), onError: (error) => out.error(`A read of the floor of the host memory failed: ${error instanceof Error ? error.name : typeof error}.`) });
  // With a metric store, the floor comes from its history. A copy with no address does not load the module.
  const hostFloor = metricStore.address === undefined ? storeFloor : await sinkFloor(metricStore.address, copy.id, wall, agent, storeFloor, (error) => out.error(`${errorMessage(error)} The last floor of the host memory holds.`));
  const peerMemory = (): PeerMemory | undefined => {
    const note = hostMemory.last();
    const available = note?.host.MemAvailable;
    if (note === undefined || available === undefined || wall.now() - note.at > 3 * MEMORY_STATUS_EVERY) return undefined;
    const floor = hostFloor();
    return floor === undefined ? { available } : { available, floor };
  };
  const newsRule = copy.news?.cap === undefined ? undefined : newsModelRule(secret);
  const modelRule = newsRule?.tag === "ok" ? newsRule.value : undefined;
  const instance = openInstance({
    config,
    secret,
    // The health route removes each value of secrets.env from the message of a failure (AL-182).
    secretValues: values,
    ...(lastHold === undefined ? {} : { lastHold }),
    ...(traceView.address === undefined ? {} : { traceView: traceView.address }),
    log,
    ...(priors === undefined ? {} : { priors }),
    clock: realClock,
    wall,
    // Each source stops its own request. The limit of the transport is above each of them, thus it does not cut a measured limit.
    transport: namedAnswers(fetchTransport({ userAgent: agent, timeoutMs: SOURCE_TRANSPORT_LIMIT })),
    // The reads of the management API have no limit of their own. They keep the default limit of the transport.
    checks: namedAnswers(fetchTransport({ userAgent: agent })),
    pushover: fetch,
    pushoverQuota,
    pushoverReserveNotices,
    // The Twilio calls and the read of the balance. The cap of the spend counts in quotas.sqlite.
    twilio: fetch,
    webhook: fetch,
    relay: fetch,
    email: smtpTransport,
    // The stage of the slot writes the outage bundles to this file. A deploy reads it, thus it starts no esbuild (AL-112).
    outageBundles: fileBundleStore(OUTAGE_BUNDLE_FILE),
    ...(codeTime === undefined ? {} : { outageOrder: codeTime }),
    ...(codeCommit === undefined ? {} : { codeCommit }),
    spendStore: quotas,
    // The language models of the news reader. Only a copy with a cap has them, and the check of the start examined the rule.
    ...(modelRule === undefined ? {} : { newsAsk: newsModelAsk(modelRule, { fetch }) }),
    run: randomUUID(),
    copy,
    ...(tellIntake === undefined ? {} : { tell: tellIntake }),
    ...(checkInToken === undefined ? {} : { checkInToken }),
    ...(ackToken === undefined ? {} : { ackToken }),
    ...(reportIntake === undefined ? {} : { report: reportIntake }),
    ...(positionIntake === undefined ? {} : { position: positionIntake }),
    ...(token === undefined ? {} : { exchange: { call: exchangeCall({ token }), configHash: configHash(config.config), deployUntil: () => deployMarkEnd(smallText(join(hostFolder(home), DEPLOY_MARK_FILE)), Date.now()), onTake: (note) => out.log(takeNoteText(note)), ...(lastEnd === undefined ? {} : { lastEnd }), memory: peerMemory }, onExchange }),
    onPass,
    // The output gets no secret, also when an error quotes a request.
    onError: (error, failures) => out.error(`A pass failed (${failures} in sequence): ${redactSecrets(errorMessage(error), values)}`),
    shapes,
    readings,
    canaryAges,
    ...(keptReports === undefined ? {} : { keptReports }),
    requestTimes,
    // The kind of the error only: its message can quote a value of a reading.
    onReadingsFault: (error, action) => out.error(`The store of readings failed (${action}): ${error instanceof Error ? error.name : typeof error}.`),
    ...(startStore === undefined ? {} : { startSnapshot: startStore }),
    // The kind of the error only, as for the readings.
    onStartSnapshotFault: (error) => out.error(`A write of the snapshot of the start failed: ${error instanceof Error ? error.name : typeof error}.`),
    // The store of shapes and the keeper of the transit catalog start their work at a pass after the good start (AL-75).
    startGood: () => marked,
    onShapes: (outcome) => {
      const report = shapeReport(outcome);
      if (report !== undefined) out.error(redactSecrets(report, values));
    },
    // New outlines change the codes of a place. Only the profile daemon has a supervisor that starts the runtime again.
    onPlaceCodes: () => restart("New outlines change the codes of a place.", "The codes of a place changed."),
    transit,
    onTransit: (outcome) => {
      const report = transitReport(outcome);
      if (report !== undefined) out.error(redactSecrets(report, values));
    },
    // The places of the transit feeds come from their static feeds (AL-83). A bad file gives no places, and the keeper reads the feeds again.
    // The variable ALERTS_TRANSIT_PLACES=off stops these reads on one copy. It is not configuration, so the snapshot key does not change.
    ...(process.env[TRANSIT_PLACES_SWITCH] === "off"
      ? {}
      : {
          transitPlaces: openTransitPlacesCache(join(home, TRANSIT_PLACES_FILE), (problem) => out.error(`The places of the transit feeds are not used: ${problem}.`)),
          // A ZIP file of a static feed is larger than an answer of a source, so its transport has a limit of bytes and a longer time limit.
          staticTransport: namedAnswers(fetchTransport({ userAgent: agent, timeoutMs: STATIC_TIMEOUT_MS, maxBytes: STATIC_MAX_BYTES })),
        }),
    onTransitPlaces: (outcome) => {
      const report = placesReport(outcome);
      if (report !== undefined) out.error(redactSecrets(report, values));
    },
    // A new copy of the catalog changes the transit feeds of the places. The same restart applies.
    onTransitFeeds: () => restart("A new copy of the transit catalog changes the transit feeds of the places.", "The transit feeds changed."),
    // The worker of the outage call deploys its Functions 10 minutes after the good start, then once in each day. A failed deploy goes again after a backoff.
    onOutageLog: (line) => out.log(line),
    loopBlocks: () => loopWatch?.blocks() ?? [],
    // The block line of a step of a pass names the step (AL-222). With no watch, the step runs with no name.
    phase: within,
    logIntegrity: () => logCheck.failed(),
    // The memory watch of the host (AL-285). The status file of the last run gives the old count of the out-of-memory stops.
    hostMemory: { read: smallText, linux: process.platform === "linux", measured: hostFloor, ...killsPart(statusKills(smallText(memoryStatusPath(home)))) },
    onOutageError: (error, failures) => out.error(`A deploy of the outage call failed (${failures} in sequence): ${redactSecrets(errorMessage(error), values)}`),
  });
  blockWatch?.phase("start: service and first pass");
  if (instance.zones !== undefined) out.log(zoneCodesText(instance.zones));
  const strays = strayLeavesText(instance.strayLeaves);
  if (strays !== undefined) out.error(strays);
  // The start logs the heap limit and the route line of this copy (AL-249). The owner sends the bytes to capacity.
  const routeNote = routeLineText(instance.routeLine);
  if (routeNote.warn) out.warn(routeNote.text);
  else out.log(routeNote.text);
  if (instance.transit !== undefined) out.log(transitText(instance.transit.chosen, instance.transit.copied));
  out.log(startReadText(instance.runtime.start));
  // The read position of each other copy at the start (AL-222). Two starts with the same position read the same pages again.
  for (const peer of copy.peers ?? []) out.log(`The start reads the copy ${peer.id} after the position ${String(instance.runtime.position(peer.id))}.`);
  if (instance.runtime.skipped > 0) {
    out.error(`The log has ${String(instance.runtime.skipped)} events of types that this build does not know. A later build wrote them. The runtime skips them.`);
  }
  // The mode fold writes the snapshot of this fold. Then it closes the files in the sequence of the shutdown of the service.
  if (fold) {
    const store = startStore;
    if (store === undefined) throw new Error(`The folder ${START_SNAPSHOTS_FOLDER} did not open. The mode fold writes no snapshot.`);
    blockWatch?.phase("fold: write of the snapshot");
    const transitKeeper = instance.transit;
    const rows = await writeFold({
      runtime: instance.runtime,
      closes: [() => store.close(), () => readings.close(), () => canaryAges.close(), () => requestTimes.close(), () => quotas.close(), () => transitKeeper?.close(), () => instance.shapes.close(), () => log.close(), () => held.lock.release()],
    });
    out.log(foldText(rows, instance.runtime.start.events));
    return undefined;
  }

  // The one procedures host (AL-95). The listener of the exchange is on the address listen of copy.json. Only the token check of the host guards it.
  const copies = instance.copies;
  const exchangePart: ExchangePart | undefined =
    copies === undefined || copy.listen === undefined || token === undefined ? undefined : { source: copies.source, token, listen: copy.listen, configFiles: configFilesOf({ copy, use: loaded.use, texts: loaded.texts, configHash: configHash(config.config) }) };
  const exchange = copies?.loop === undefined ? {} : { loop: copies.loop };
  // The intake of the check-ins (AL-68) is on the listener of the intake, with its token. Only a copy that runs the check-ins takes a tap.
  const checkInConfigs = config.config.checkIns ?? [];
  const checkInIntake = tellIntake === undefined || checkInConfigs.length === 0 ? undefined : createCheckInIntake({ checkIns: checkInConfigs, secret, tap: (id, duress) => instance.runtime.checkIn(id, "ui", duress) });
  if (checkInConfigs.length > 0 && tellIntake === undefined) out.error("The configuration has check-ins, but no entry tell. This copy takes no check-in, and it runs no check-in.");
  const drillConfigs = config.config.drills ?? [];
  const ownDrills = drillConfigs.filter((drill) => drillInCopy(drill, copy.id, copy.rank));
  const gapChecks = ledgerChecks(secret, targets, copy, config.config);
  // The listener of the intake is on the loopback address. The runtime makes the files tell.token and report.token at its first start with the entry.
  const tellPart: TellPart | undefined =
    tellIntake === undefined || tellConfig === undefined
      ? undefined
      : {
          intake: tellIntake,
          token: await tellToken(home),
          port: tellConfig.port,
          ...(positionIntake === undefined ? {} : { position: positionIntake }),
          ...(checkInIntake === undefined ? {} : { checkIn: checkInIntake }),
          ...(checkInIntake === undefined || checkInToken === undefined ? {} : { checkInToken }),
          // The intake of the acknowledgment links writes to the log of this copy. The line of the log holds no key.
          ack: createAckIntake({ acknowledge: (key) => instance.runtime.acknowledge(key), onOutcome: (outcome) => out.log(`The intake of the acknowledgment links took a call: ${outcome}.`) }),
          ...(ackToken === undefined ? {} : { ackToken }),
          // Only the token of the operator starts a run of a drill. The line of the log holds no drill and no person.
          ...(drillConfigs.length === 0 ? {} : { drill: createDrillIntake({ start: (drill) => instance.runtime.startDrill(drill), onOutcome: (outcome) => out.log(`The intake of the drills took a call: ${outcome}.`) }) }),
          // An answer measures only a weight of an interest graph. The line of the log holds no person and no incident.
          ...(config.recipients.some(({ watch }) => watch.interests !== undefined) ? { touch: createTouchIntake({ answer: (input) => instance.runtime.answerTouch(input), onOutcome: (outcome) => out.log(`The intake of the answers took a call: ${outcome}.`) }) } : {}),
          // The ledger reads the log file on a connection of its own, only at a call of the operator. The first call loads its module.
          ...(ownDrills.length === 0
            ? {}
            : {
                drillRuns: createDrillLedger({
                  now: () => wall.now(),
                  read: async (from, to) => {
                    const { drillLedger, readDrillFacts } = await import("./drill-ledger.ts");
                    return within("intake: ledger of the drills", () => {
                      const window = { copy: copy.id, from, to };
                      return drillLedger(readDrillFacts(logPath, window), { ...window, drills: ownDrills, last: (drill) => drillRunOf(instance.runtime.state(), copy.id, drill) });
                    });
                  },
                }),
              }),
          ...(gapChecks.length === 0
            ? {}
            : {
                gaps: createGapLedger({
                  now: () => wall.now(),
                  read: async (from, to) => {
                    const { readGapLedger } = await import("./gap-ledger.ts");
                    return within("intake: ledger of the gaps", () => readGapLedger(logPath, { copy: copy.id, checks: gapChecks, from, to, period: pollPeriod(instance.runtime.config.sources) ?? HEARTBEAT_EVERY }));
                  },
                }),
              }),
          ...(copy.news === undefined
            ? {}
            : {
                newsWeek: createNewsWeek({
                  now: () => wall.now(),
                  read: async (from, to) => {
                    const { newsMonthSpend, readNewsWeek } = await import("./news-week.ts");
                    const cap = copy.news?.cap;
                    return within("intake: record of the news reader", () => readNewsWeek(logPath, { from, to }, cap === undefined ? undefined : newsMonthSpend(quotas, cap, to)));
                  },
                }),
              }),
          // The ask reads the front file of the private folder, only at a call of the operator. The first call loads its module.
          placementAsk: createPlacementAsk({
            read: async () => {
              const { readPlacementAsk } = await import("./placement-ask.ts");
              return readPlacementAsk(join(home, FRONT_FILE), wall.now());
            },
          }),
          ...(copy.phoneIntake === undefined ? {} : { phoneOrigin: copy.phoneIntake }),
          ...(reportIntake === undefined ? {} : { report: { intake: reportIntake, token: await tokenFile(home, REPORT_TOKEN_FILE) } }),
        };
  // The service gives these parts and the API to the one host (AL-212). The host checks the length of each token.
  const hostParts = { ...(exchangePart === undefined ? {} : { exchange: exchangePart }), ...(tellPart === undefined ? {} : { tell: tellPart }) };
  if (tellPart !== undefined) out.log("The intake of the messages of the operator is on the loopback address.");
  if (tellPart?.report !== undefined) out.log("The intake of the reports of local producers is on the same listener, with its own token.");
  if (checkInIntake !== undefined) out.log(`The intake of the check-ins is on the same listener. It has ${countOf(checkInConfigs.length, "check-in")}.`);
  if (tellPart?.drill !== undefined) out.log(`The intake of the starts of a drill is on the same listener. The configuration has ${countOf(drillConfigs.length, "drill")}.`);
  if (positionIntake !== undefined) out.log(`The intake of the fixes of the moving places is on the same listener. It has the last fixes of ${countOf(positionIntake.fixes().size, "place")}.`);

  // The built local page. The line tells the state of the page, and it holds no path.
  const runtimeRoot = fileURLToPath(new URL("..", import.meta.url));
  const page = pageFolder(runtimeRoot);
  out.log(pageWarning(await readPageState(runtimeRoot)) ?? "The API serves the local page at the path /.");

  // The memory status file next to the log of the program (AL-256). Only the profile daemon has a supervisor and that log.
  const statusPath = memoryStatusPath(home);
  const memoryStatus =
    name === "daemon"
      ? memoryStatusLoop({
          clock: realClock,
          text: memoryStatusReader({
            read: smallText,
            usage: () => process.memoryUsage(),
            heapLimit: () => getHeapStatistics().heap_size_limit,
            wall: () => wall.now(),
            startedAt: Math.round(performance.timeOrigin),
            readyAt: () => readyAt,
            blocks,
            gc,
            within,
            onHost: (host, at) => hostMemory.note(host, at),
          }),
          write: async (text) => {
            await mkdir(dirname(statusPath), { recursive: true, mode: 0o700 });
            await writeFileAtomic(statusPath, text, { mode: 0o600 });
            // The history of the memory of the host goes to the store of the readings (AL-312), or only to the metric store of the export. A failed add does not fail the write of the file.
            try {
              await keepHostHistory(hostMemory, readings, metricStore.address !== undefined);
            } catch (error) {
              out.error(`An add of the readings of the host memory failed: ${error instanceof Error ? error.name : typeof error}.`);
            }
          },
          onError: (error) => out.error(`A write of the memory status file failed: ${error instanceof Error ? error.name : typeof error}.`),
        })
      : undefined;

  // The service closes the log, the store of shapes and the sessions of the sources in its shutdown.
  const service = declare({
    port: port("PORT", 8080),
    probePort: port("PROBE_PORT", 9090),
    profile,
    loop: instance.loop,
    log,
    // The stop ends the worker of checkpoints and does not wait for it (AL-222). It also ends the observer of the garbage collection (AL-274).
    // It writes the ages and the request times that came after the last save.
    logCheck: {
      close: () => {
        logStop.abort(new Error("The runtime stops."));
        void checkpoints?.stop();
        stopGc?.();
        canaryAges.close();
        requestTimes.close();
      },
    },
    shapes: instance.shapes,
    ...(instance.transit === undefined ? {} : { transit: instance.transit }),
    quotas,
    readings,
    ...(startStore === undefined ? {} : { startSnapshot: startStore }),
    sources: instance.runtime,
    map: instance.map,
    health: instance.health,
    history: instance.history,
    feed: instance.feed,
    interests: instance.interests,
    page,
    ...(instance.outage === undefined ? {} : { outage: instance.outage }),
    ...(instance.mesh === undefined ? {} : { mesh: instance.mesh }),
    ...(memoryStatus === undefined ? {} : { memoryStatus }),
    start: { use: loaded.use, reasons: loaded.fallback.length },
    ...(instance.copies?.worker === undefined ? {} : { copies: instance.copies.worker }),
    exchange,
    hostParts,
    home: held.lock,
    telemetry,
  });
  return service;
}

/**
 * This function gives the context key of the fold of a checked set of the private files and its parts (AL-169, AL-306). It
 * builds the sources as a start does, with no log and no store. The hold of a sync (AL-179) uses it.
 */
function contextKeysOf(home: string, checked: CheckedStart): { readonly key: string; readonly parts: ContextKeyParts } {
  const options = keyOptions(home, checked);
  return { key: instanceContextKey(options, realClock, wallClock()), parts: instanceContextKeyParts(options, realClock, wallClock()) };
}

// The options of the sources of a start, with no log and no store, for the key of its fold.
function keyOptions(home: string, checked: CheckedStart): Parameters<typeof instanceContextKey>[0] {
  const config = checked.parsed;
  const tellConfig = config.config.tell;
  const tell = tellConfig === undefined ? undefined : createTellIntake({ config: tellConfig, recipients: config.recipients, now: () => wallClock().now() });
  // The source report comes with the entry tell, as at a start. Thus the key of this mode is the key of the start.
  const report = tellConfig === undefined ? undefined : createReportIntake({ recipients: config.recipients, now: () => wallClock().now() });
  const options = {
    config,
    secret: envSecrets(checked.keys),
    transport: fetchTransport({ userAgent: userAgent(config.config.contact) }),
    transit: openTransitCache(join(home, TRANSIT_FILE)),
    copy: checked.copy,
    ...(tell === undefined ? {} : { tell }),
    ...(report === undefined ? {} : { report }),
  };
  return options;
}

/**
 * The mode `key` (AL-169) prints the context key of the fold for each set of a start. The sets are the private files and
 * the last good set. The mode holds no lock of the home folder and writes no file, thus a live runtime can operate next to
 * it. A stage starts it with the code of each slot, and it tells when the next start folds the whole log.
 */
async function keyMode(): Promise<void> {
  const name = process.env["SERVICE_PROFILE"] ?? "local";
  const home = alertsHome(process.env, process.cwd());
  const checkOf: CheckOf = name === "daemon" ? daemonCheck : instanceCheck;
  const files = privateFiles(home, configPath(process.env, process.cwd()));
  const none = { write: () => Promise.resolve(), remove: () => Promise.resolve() };
  const keyOf = async (pick: StartUse) => {
    const options = keyOptions(home, await startConfig(files, checkOf, none, pick));
    return { key: instanceContextKey(options, realClock, wallClock()), parts: instanceContextKeyParts(options, realClock, wallClock()), old: instanceUpgradeContextKeys(options, realClock, wallClock()) };
  };
  const good = existsSync(join(home, GOOD_FILE)) ? await keyOf("good") : null;
  const own = await keyOf("files");
  // One line of JSON on the standard output. The stage reads the last line. The parts name each change of a key (AL-244).
  // The upgrades tell the stage which old snapshot the next start reads with no fold (AL-239). The old keys are the context
  // keys of the old snapshots of an upgrade with its own key parts (AL-306).
  const upgrades = Object.fromEntries(Object.entries(SNAPSHOT_UPGRADES).map(([version, upgrade]) => [version, upgrade.since]));
  process.stdout.write(`${JSON.stringify({ files: own.key, good: good?.key ?? null, parts: { files: own.parts, good: good?.parts ?? null }, upgrades, old: { files: own.old, good: good?.old ?? null } })}\n`);
}

const MODES = ["supervise", "load", "fold", "key"];
// The set of the mode fold: `files`, `good`, or no argument for the set of the next start (AL-169).
function foldPick(argument: string | undefined): StartUse | undefined {
  if (argument === undefined || argument === "files" || argument === "good") return argument;
  throw new Error(`The set of the fold is "${argument}". Give files, good, or no argument for the set of the next start.`);
}
const mode = process.argv[2];
if (mode !== undefined && !MODES.includes(mode)) throw new Error(`The first argument is "${mode}". Give no argument for the runtime, or one of: ${MODES.join(", ")}.`);

// The static imports above loaded each module of the start. The ledgers load at the first call of the operator, thus `load`
// loads them here. Then it stops, before a service starts.
if (mode === "load") {
  await Promise.all([import("./drill-ledger.ts"), import("./gap-ledger.ts"), import("./news-week.ts"), import("./placement-ask.ts")]);
  out.log("Each module of the runtime loads.");
  process.exit(0);
}

if (mode === "key") {
  await keyMode();
  process.exit(0);
}

// A supervisor or a runtime with an open inspector signal tells so at each start (AL-93).
const signal = signalWarning();
if (signal !== null) out.warn(signal);

// The webhook relay of a supervisor is a service inside this process. It adds no signal handler, and it does not end the process.
const startInside = (declared: ServiceBuilder) => declared.run({ process: embeddedProcess(), telemetry: false });
// The process exits after the shutdown of the service.
const started = mode === "supervise" ? supervisor(process.argv[3], startInside) : await runtime(mode === "fold", mode === "fold" ? foldPick(process.argv[3]) : undefined);
// The mode fold has no service. Its timers of the telemetry and of the watches end with the process.
if (started === undefined) {
  await blockWatch?.stop();
  process.exit(0);
}
// The runtime starts its own context of the telemetry, thus `run()` starts no second one. The supervisor starts no context,
// so that its memory on a small host stays the same. Only a webhook relay starts one.
await started.run(mode === "supervise" ? { telemetry: false } : undefined);
await blockWatch?.stop();
