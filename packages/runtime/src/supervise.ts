/**
 * This module makes the supervisor of the runtime. The boot task starts it through the entry, with
 * the folder of the private files: `node src/main.ts supervise <folder>`. The supervisor starts the
 * runtime and keeps it alive. At its own shutdown, it stops the runtime in stages, and the runtime
 * drains its pass.
 *
 * - `node src/main.ts supervise <folder>` starts the supervisor in a console. Ctrl-C stops it.
 * - `src/install.ts` installs the boot task that starts it.
 * - When the runtime stops again and again, the supervisor sends a notice to the receiver of the copy (`loop-notice.ts`).
 * - When the starts of new code fail after a swap, with no ready start, the supervisor swaps back to the old slot (`swap-back.ts`, AL-205).
 * - On Windows, the end of the console stops the supervisor and the runtime (AL-141). A stop of the boot task ends only
 *   its console, `conhost.exe`.
 * - A failed liveness probe across a standby of the host does not count, thus a closed lid does not restart the runtime (`standby.ts`).
 * - With the field `relayListen` of `copy.json`, the supervisor serves the webhook relay of the copies (`webhook-relay-host.ts`).
 * - A hold mark of a deploy stops the runtime, and the supervisor starts no runtime until the mark goes (`hold.ts`, AL-259).
 */
import { readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { totalmem } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ONLY_COPY } from "@mark1russell7/alerts";
import type { Clock } from "@mark1russell7/algebra/clock";
import type { Logger, ServiceBuilder } from "@mark1russell7/service";
import type { StartInside } from "./webhook-relay-host.ts";
import { discoveryOf, type GroupSupervisor, nodeHostPorts, removeDiscovery, superviseGroup, writeDiscovery } from "@mark1russell7/service/host";
import { parseSecrets, readText, SECRETS_FILE } from "./config.ts";
import { readCopySettings } from "./copy.ts";
import { holdWatch } from "./hold.ts";
import { declareSupervisor, hostFolder, hostGroup, LIVENESS_INTERVAL, livenessProbe, RUNTIME_HEAP_VARIABLE, runtimeHeap, supervisorDiscovery, supervisorHome, watchesConsole } from "./host.ts";
import { WEBHOOK_USER_AGENT } from "./instance.ts";
import { isPlannedStop, loopNotifier, loopReceiver, PLANNED_STOP_FILE, type LoopNotifier } from "./loop-notice.ts";
import { outputOf, timedLogger, type Output } from "./output.ts";
import { checkoutOf, DEPLOY_LOCK_FILE, entryRoot, slotsOfCheckout, withDeployLock } from "./slots.ts";
import { standbyPorts } from "./standby.ts";
import { startAfterSwapBack, SWAP_BACK_START_LIMIT, swapBackEntry, swapBackWatch, type SwapBackWatch } from "./swap-back.ts";

// The folder of the package. The runtime starts from the same checkout as the supervisor, through the path of the command
// line. Thus a live path that is a link to a slot gives each start the slot that the link names at that time (AL-89).
const ROOT = entryRoot(process.argv[1], join(fileURLToPath(new URL(".", import.meta.url)), ".."));

/**
 * This function makes the notifier of the loops of the runtime from `secrets.env` and `copy.json` of the folder. A copy
 * with no receiver gets no notifier. A bad key writes one warning and gives no notifier, because a notice does not stop
 * the supervisor. The warning holds no value.
 */
async function notifierOf(home: string, clock: Clock, out: Output): Promise<LoopNotifier | undefined> {
  const file = await readText(() => readFile(join(home, SECRETS_FILE), "utf8"));
  if ("code" in file && file.code === "ENOENT") return undefined;
  const secrets = parseSecrets(file);
  const receiver = secrets.tag === "ok" ? loopReceiver((name) => secrets.value[name]) : secrets;
  if (receiver.tag === "err") {
    out.warn(`The supervisor sends no notice of a loop of the runtime: ${receiver.error.join(" ")}`);
    return undefined;
  }
  if (receiver.value === undefined) return undefined;
  const copy = await readCopySettings(home);
  if (copy.tag === "err") out.warn(`The notices of the supervisor use the copy id ${ONLY_COPY.id}: ${copy.error.join(" ")}`);
  return loopNotifier({
    copy: copy.tag === "ok" ? copy.value.id : ONLY_COPY.id,
    receiver: receiver.value,
    fetch,
    userAgent: WEBHOOK_USER_AGENT,
    clock,
    wall: () => Date.now(),
    warn: (line) => out.warn(line),
    planned: plannedStop(home),
  });
}

/** The relay of the supervisor and its telemetry. */
export interface SupervisorRelay {
  /** This function gives a promise that ends when no start of the relay is in progress. */
  readonly ready: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

/**
 * This function starts the webhook relay of the copy, when `copy.json` has the field `relayListen`. It loads the modules of
 * the relay only then. A problem writes a warning and the start goes again, because a relay does not stop the supervisor.
 * A file `copy.json` with a bad text is such a problem too, because its good text can have the field.
 */
export async function relayOf(home: string, clock: Clock, out: Output, start: StartInside): Promise<SupervisorRelay | undefined> {
  const first = await readCopySettings(home);
  if (first.tag === "ok" && first.value.relayListen === undefined) return undefined;
  const { causeOf, openRelay, relayKeeper, RelayProblem, relaySetup, relayTelemetry } = await import("./webhook-relay-host.ts");
  let telemetry: { readonly shutdown: () => Promise<void> } | undefined;
  let told: string | undefined;
  const open = async () => {
    const copy = await readCopySettings(home);
    if (copy.tag === "err") throw new RelayProblem(copy.error.join(" "));
    const secrets = parseSecrets(await readText(() => readFile(join(home, SECRETS_FILE), "utf8")));
    if (secrets.tag === "err") throw new RelayProblem(secrets.error.join(" "));
    const setup = relaySetup(copy.value, (name) => secrets.value[name]);
    if (setup === undefined) return undefined;
    telemetry ??= await relayTelemetry(home, copy.value.id).catch((error: unknown) => {
      const cause = causeOf(error);
      if (cause !== told) out.warn(`The webhook relay has no telemetry, because its start with the file otel.env failed. ${cause}`);
      told = cause;
      return undefined;
    });
    return openRelay({ ...setup, fetch, userAgent: WEBHOOK_USER_AGENT, wall: () => Date.now() }, start);
  };
  const keeper = relayKeeper({ open, clock, log: (text) => out.log(text), warn: (text) => out.warn(text) });
  keeper.start();
  return {
    ready: keeper.idle,
    stop: async () => {
      await keeper.stop();
      // A fault of the telemetry does not end the wait for the runtime, which stops at the same time.
      await telemetry?.shutdown().catch((error: unknown) => out.warn(`The stop of the telemetry of the webhook relay failed. ${causeOf(error)}`));
    },
  };
}

/**
 * This function gives the check of a planned stop (AL-294). The check reads the mark of the runtime, and it removes the
 * mark. Thus one mark excuses one stop. The read and the remove are small and synchronous, because the hook of the log does not wait.
 */
function plannedStop(home: string): () => boolean {
  const path = join(hostFolder(home), PLANNED_STOP_FILE);
  return () => {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return false;
    }
    try {
      rmSync(path, { force: true });
    } catch {
      // A mark that stays is old at the next stop, thus it excuses no other stop.
    }
    return isPlannedStop(text, Date.now());
  };
}

/**
 * This function makes the service of the supervisor for the folder of the private files. The service
 * starts the group, and its shutdown stops the group. The entry `main.ts` starts the service, and `start` starts the service
 * of the webhook relay inside the same process.
 */
export function supervisor(argument: string | undefined, start: StartInside): ServiceBuilder {
  // A console argument can be `~/x` or `./x`. The runtime gets the resolved folder, thus its files are the files of the supervisor.
  const home = supervisorHome(argument, process.cwd());
  // The supervisor writes its log to its output. Each line starts with the time of the wall clock (AL-120).
  const logger = timedLogger();
  const out = outputOf(logger);
  // The notifier of the loops reads each line of the log of the group (AL-55). The start sets it.
  let notifier: LoopNotifier | undefined;
  // The watch of the swap back reads the same lines (AL-205). The start sets it, because the slots of the live path need a read.
  let swapBack: SwapBackWatch | undefined;
  // The webhook relay of the copy. The start sets it, and it lives while the runtime is down.
  let relay: SupervisorRelay | undefined;
  const hooked: Logger = {
    log(level, message, fields) {
      logger.log(level, message, fields);
      try {
        notifier?.log(level, message, fields);
      } catch {
        // A notice is a hint for a service of the owner. The log already has the entry.
      }
      const entry = swapBack === undefined ? undefined : swapBackEntry(level, message, fields);
      if (entry !== undefined) swapBack?.entry(entry);
    },
  };
  // The ports know a standby of the host. Its line goes to the log of the supervisor.
  const ports = standbyPorts(nodeHostPorts({ logger: hooked }), { url: livenessProbe().url, interval: LIVENESS_INTERVAL }, (text) => out.warn(text));
  // The heap limit of the runtime comes from the environment of the supervisor (AL-274). A bad value gives a warning and no
  // limit, because a supervisor that does not start sends no alert.
  const heap = runtimeHeap(process.env[RUNTIME_HEAP_VARIABLE], (text) => out.warn(text));
  // The stall excuse of the liveness probe comes from the memory of the host: a small host pages for minutes (AL-274).
  const memory = totalmem();
  // The ready window of each start comes from the measured starts of this host, in the file `host/runtime.ready.json` (AL-84).
  // The supervisor reads it at each start of the runtime, and it writes the time of each start that ends.
  // The supervisor also writes its lines about the runtime into the log of the runtime. Thus the next start names the stop (AL-222).
  // A release of a hold makes a new group, because a stopped group does not start again (AL-259).
  // Each start waits for the swap back after the stops so far. Thus a start after the last stop runs the good code (AL-252).
  const newGroup = (): GroupSupervisor =>
    superviseGroup(hostGroup({ home, root: ROOT, node: process.execPath, heap, memory }), ports, {
      notesInLog: true,
      beforeStart: startAfterSwapBack(() => swapBack),
      beforeStartLimit: SWAP_BACK_START_LIMIT,
    });
  let group: GroupSupervisor | undefined;
  // The watch of the hold starts and stops the group. The deploy writes the mark, thus it stops the runtime with no elevated shell.
  const hold = holdWatch(
    hostFolder(home),
    {
      stop: async () => {
        await group?.stop();
        group = undefined;
      },
      start: () => {
        group = newGroup();
        group.start();
      },
    },
    { read: (path) => ports.files.read(path), write: (path, text) => ports.files.write(path, text), remove: (path) => ports.files.remove(path), clock: ports.clock, wall: ports.wall },
    (text) => out.warn(text),
  );
  // The discovery file names this process. With it, the remove of the task stops the process tree.
  const discovery = supervisorDiscovery(home);
  // A stop of the Windows boot task ends only its console. Then the input closes, and the supervisor stops the runtime and itself (AL-141).
  const consoleWatch = watchesConsole(process.platform, process.stdin.isTTY);
  return declareSupervisor({
    start: async () => {
      if (consoleWatch) {
        // Node sees the end of an input only when the process reads it. A closed console gives the error EPIPE before the close.
        process.stdin.on("error", () => undefined);
        process.stdin.resume();
      }
      notifier = await notifierOf(home, ports.clock, out);
      const host = hostFolder(home);
      swapBack = swapBackWatch({
        hostFolder: host,
        slots: await slotsOfCheckout(checkoutOf(ROOT)),
        wall: () => Date.now(),
        line: (text) => out.error(text),
        locked: (work) => withDeployLock(join(host, DEPLOY_LOCK_FILE), ports, work),
      });
      await writeDiscovery(discovery, discoveryOf({}, ports), ports);
      // The start of the group does not wait for the listener of the relay.
      relay = await relayOf(home, ports.clock, out, start);
      await hold.start();
    },
    stop: async () => {
      hold.end();
      // The relay stops next to the group. Thus the two stops have the time of the longer one, and not the sum.
      await Promise.all([group?.stop(), relay?.stop()]);
      notifier?.stop();
      await removeDiscovery(discovery, ports);
    },
  }, consoleWatch);
}
