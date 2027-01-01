/**
 * This file deploys new code to the live checkout through two slots (AL-89, `slots.ts`). The install does not change
 * the code under the running runtime. Start this file through the live path, thus with the code of the live slot:
 * `node <live>/packages/runtime/src/deploy.ts <command>`.
 *
 * - `status` gives the kind of the live path, the live slot, and the commit and the stage of each slot.
 * - `adopt` makes the checkout at the live path slot `a`, and the live path a link to it. Start it one time.
 *   On Windows, stop the boot task first, because a folder in use cannot move.
 * - `stage <commit> [--page]` checks out the commit in the other slot and installs its dependencies with the lockfile.
 *   Then it checks the private files and the load of the code, with the new code. `--page` also builds the local page.
 *   The live slot does not change.
 * - `swap <a|b> <commit>` points the live path at the staged slot in one step. The runtime takes the new code at its next start.
 *   `node src/install.ts restart` from the live path starts it at once. A swap to the old slot goes back to it.
 *   A swap refuses a slot with a package link outside its folder (AL-144). It is a compare and swap (AL-167). It refuses
 *   a target slot that the live link names already, or a target slot with another commit.
 * - `stage`, `swap`, `relink`, `adopt` and `fold` hold the deploy lock in the host folder (AL-167). A second deploy on
 *   the host stops at its start. `status` takes no lock. It also tells the slot and the commit of the running runtime.
 * - Each command that takes the deploy lock also writes the deploy mark `DEPLOY_MARK_FILE` (AL-208). The runtime tells the
 *   other copies its end. Thus a deploy of another copy does not stop its runtime while this host deploys.
 * - `relink [a|b]` removes the `node_modules` folders of a slot and installs them again at its own path. With no
 *   name, it takes the other slot. For the live slot, stop the boot task first.
 * - On Windows, `adopt` also relinks slot a, because the junctions of pnpm name the old path of the checkout.
 * - `fold` folds the log with the code of the live slot, and writes the snapshot of the start (AL-153). Start it while the
 *   runtime is stopped, after a swap that changes the fold version. The stage and the swap tell when the version changes.
 *   The stage also tells when the snapshot key changes for the next start (AL-169), or when a source is new or changed (AL-306).
 *
 * - `deploy <commit> [--page] [--alone]` does the whole deploy in one command (AL-186). Its steps are the stage and the swap.
 *   Then it folds when the fold version or the snapshot key changes, and it starts the new code. It stops the runtime only for a fold, or before the
 *   stage on a host with less free memory than `STAGE_MEMORY_FLOOR`. A stop needs a read of each other copy in the last
 *   `COPY_MAX_AGE`, and each other copy must be steady (AL-204). No other copy can deploy (AL-208). A restart takes the runtime down too, thus
 *   the check comes before the swap. A host with no other copy stops only with `--alone`. At the end, the runtime must run
 *   the new commit, with a start after the begin of the deploy. On Windows, a change of the boot task needs an elevated shell.
 *   Thus there the deploy writes a hold mark, and the supervisor stops the runtime until the mark goes (AL-259, `hold.ts`).
 *   A supervisor that gives no answer has older code. Then the deploy stops the boot task.
 * - `files <name> <source> [--alone]` writes one private file of the home folder: `config.json`, `secrets.env`, `copy.json`
 *   or `parts/<name>.json` (AL-220). It stops the runtime with the checks of `deploy`, and folds when the snapshot key changes.
 *   Then it starts the runtime. New files that give no key get the old text back. Do not write these files by hand.
 * - `files --held [--alone]` writes the set that a sync held, because it changes the snapshot key (AL-179). The steps are the same.
 * - `keys <source> [--copy <id>] [--drop] [--alone]` writes `secrets.env` and `copy.json` of this copy from the one encrypted source
 *   (`private-source.ts`). SOPS decrypts it with the age key of this host. The steps are the same as for `files`. The command refuses a
 *   source with a key that another copy lacks. It also refuses to remove a key of the host, without `--drop`. A new host with
 *   no `copy.json` names its copy with `--copy`.
 * - `keys <source> --check` compares only the names of the keys, with no decrypt and no write. A gap gives the exit code 1.
 * - `keys <source> --seal [--recipient <age>]... [--only <name>]...` puts `secrets.env` and `copy.json` of this host into the source.
 *   It makes the source when there is none. It changes no file of the home folder. `--recipient` adds the age recipient of a host.
 *   `--only` names a key that not each copy needs. A gap between the copies stops the command.
 *
 * A swap back to older code is a rollback. Do it only when the new code wrote no new kind of event to the log.
 * When the files of the supervisor change, the stage and the swap tell it. The supervisor takes them only at a restart
 * of the boot task.
 *
 * The environment gives `ALERTS_HOME`, as for `main.ts`, and `PNPM`, the program of pnpm (`slots.ts`, `pnpmCall`).
 * `ALERTS_LIVE` names the live path in place of the path of this file (`slots.ts`, `liveRoot`). Use it only for a first
 * deploy, when the live slot has no `deploy.ts`. Then check out and install the commit in the other slot. Start
 * `ALERTS_LIVE=<live> node <other slot>/packages/runtime/src/deploy.ts stage <commit>`, and then `swap`.
 * The exit code is 0 for success, 1 for a refusal or a failed step, and 2 for a wrong command. The output holds no value of a private file.
 */
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { constants, freemem, setPriority, tmpdir, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { getHeapStatistics } from "node:v8";
import { writeFileAtomic } from "@procedures/fs/files";
import { runCommand, type CommandResult } from "@procedures/shell/command";
import { valueIn } from "@mark1russell7/quantity";
import { nodeHostPorts, probeOnce, startService, stopService, type ServiceOutcome } from "@mark1russell7/service/host";
import { errorMessage } from "@mark1russell7/text";
import { countOf } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { alertsHome, CONFIG_FILE, configPath, parseSecrets, PARTS_FOLDER, readText as readFileText, SECRETS_FILE } from "./config.ts";
import { heldTexts, SYNC_HELD_FOLDER, syncPlan } from "./config-sync.ts";
import { COPY_FILE, COPY_MAX_AGE, COPY_TOKEN_KEY, EXCHANGE_LIMIT, readCopySettings } from "./copy.ts";
import { EXCHANGE_TOKEN_LENGTH, exchangeCall } from "./exchange-http.ts";
import { programLogPath, readLogTail } from "./last-end.ts";
import { LOOP_LOG_BYTES, loopsAt, loopStopRefusal, runFactsOf, type DirectRead } from "./loop-deploy.ts";
import { parseEntries } from "./peers.ts";
import { HOLD_LIMIT_MS, heldPath, heldToken, holdPath, holdText } from "./hold.ts";
import { HOST_PORTS, hostFileText, hostFolder, hostReadyWindow, hostTask, PROBE_TIMEOUT, readinessProbe, RUNTIME_GRACE, supervisorDiscovery } from "./host.ts";
import { GOOD_FILE, privateFiles, readStartTexts } from "./reload.ts";
import { EVENTS_FILE, eventTypesOf, newEventTypes, parseSwapRecord, SWAP_FILE, swapRecordText } from "./swap-back.ts";
import {
  adoptLive,
  checkoutOf,
  copyReadsOf,
  DEPLOY_FILE,
  DEPLOY_LOCK_FILE,
  DEPLOY_MARK_FILE,
  DEPLOY_MARK_SPAN,
  DEPLOY_MARK_TAIL,
  deployMarkText,
  FOLD_FILE,
  foldChange,
  FOLD_HEAP_VARIABLE,
  foldHeapLimit,
  foldHeapOf,
  HOST_RESERVE_VARIABLE,
  hostReserveOf,
  FOLD_TIMEOUT_MS,
  foldStep,
  foldVersionOf,
  foreignLinks,
  liveRoot,
  installArgs,
  keyChange,
  keyFolds,
  keyStep,
  loadStep,
  memInfoOf,
  otherSlot,
  parseDeployArgs,
  parseFilesArgs,
  parseHeldArgs,
  privatePath,
  filesOutcome,
  parseDeployFile,
  parseSwapTarget,
  pnpmCall,
  readLive,
  readPackageLinks,
  runStep,
  SERVICE_PACKAGE,
  STAGE_MEMORY_FLOOR,
  slotsOfCheckout,
  STAGE_CHECKS,
  startKeysOf,
  stageScope,
  stepsAfterStage,
  stopBeforeStage,
  stopRefusal,
  SUPERVISOR_FILES,
  supervisorChanges,
  swapLink,
  swapRefusal,
  takesDown,
  textHash,
  withDeployLock,
  withMark,
  type DeployFile,
  type FoldMemory,
  type CopyReadStatus,
  type DeployArgs,
  type FilesArgs,
  type DeployMark,
  type ForeignLinks,
  type SlotName,
  type StartKeys,
  type SwapTarget,
} from "./slots.ts";
import { copyTexts, decryptSource, differenceText, encryptSource, keyDifference, keysOfCopy, mergeCopy, parseEncryptedSource, parseKeysArgs, recipientsOf, sourceGaps, type KeysArgs, type PrivateSource } from "./private-source.ts";
import { codeReport, deployEndProblem, readRunningCode } from "./running.ts";

// The output of this command for a person goes through one printer, which removes the shapes of tokens (no raw console).
const print = createPrinter({ out: process.stdout, err: process.stderr });

const USAGE = "The command is: node src/deploy.ts status | adopt | stage <commit> [--page] | swap <a|b> <commit> | relink [a|b] | fold | deploy <commit> [--page] [--alone] | files <name> <source> [--alone] | files --held [--alone] | keys <source> [--copy <id>] [--check | --seal [--recipient <age>]... [--only <name>]... | [--drop] [--alone]]";

const root = liveRoot(process.env, process.argv[1], join(fileURLToPath(new URL(".", import.meta.url)), ".."));
const slots = await slotsOfCheckout(checkoutOf(root));
const home = alertsHome(process.env, process.cwd());
const deployPath = join(hostFolder(home), DEPLOY_FILE);
// The deploy mark of this host (AL-208), and the time of its write by this command.
const writeMark = (mark: DeployMark): Promise<void> => writeFileAtomic(join(hostFolder(home), DEPLOY_MARK_FILE), deployMarkText(mark));
let markedAt: number | undefined;

const readText = async (path: string): Promise<string | undefined> => {
  const file = await readFileText(() => readFile(path, "utf8"));
  return "text" in file ? file.text : undefined;
};
const readMarks = async (): Promise<DeployFile> => parseDeployFile(await readText(deployPath));
const writeMarks = (file: DeployFile): Promise<void> => writeFileAtomic(deployPath, `${JSON.stringify(file, null, 2)}\n`);

const step = runStep;

/**
 * This function gives the arguments of `systemd-run` for the heavy steps of a stage, or undefined when no scope of the user
 * manager can start. On a host with no scope, the stage runs only at the lowest priority of the processor. With the runtime
 * down, the limit of the scope comes from the free memory of the host.
 */
async function scopeOf(down: boolean): Promise<readonly string[] | undefined> {
  if (process.platform !== "linux") return undefined;
  const scope = stageScope(totalmem(), down ? await hostMemory() : undefined, hostReserveOf(process.env[HOST_RESERVE_VARIABLE]));
  const probe = await runCommand("systemd-run", { args: [...scope, "true"], timeout: 60_000 });
  return probe.success ? scope : undefined;
}

const git = (cwd: string, ...args: string[]): Promise<CommandResult> => step(`git ${args[0] ?? ""}`, "git", args, cwd);

/** This function gives the commit of a slot, or undefined for a slot with no checkout. */
async function headOf(folder: string): Promise<string | undefined> {
  const result = await runCommand("git", { args: ["rev-parse", "HEAD"], cwd: folder, timeout: 60_000 });
  return result.success ? result.stdout.trim() : undefined;
}

/** This function tells if the tree of a slot has no change. */
async function cleanOf(folder: string): Promise<boolean> {
  const result = await runCommand("git", { args: ["status", "--porcelain"], cwd: folder, timeout: 60_000 });
  return result.success && result.stdout.trim() === "";
}

/** This function reads the parts of the supervisor of one slot: its files and the version of the service package. */
async function supervisorParts(folder: string): Promise<Record<string, string | undefined>> {
  const parts: Record<string, string | undefined> = {};
  for (const file of SUPERVISOR_FILES) parts[file] = textHash(await readText(join(folder, file)));
  const manifest = await readText(join(folder, "packages", "runtime", "node_modules", ...SERVICE_PACKAGE.split("/"), "package.json"));
  let version: string | undefined;
  try {
    version = manifest === undefined ? undefined : (JSON.parse(manifest) as { version?: string }).version;
  } catch {
    version = undefined;
  }
  parts[SERVICE_PACKAGE] = version;
  return parts;
}

/** This function prints the parts of the supervisor that change from the live slot to `slot`. */
async function tellSupervisor(live: SlotName, slot: SlotName): Promise<void> {
  const changes = supervisorChanges(await supervisorParts(slots[live]), await supervisorParts(slots[slot]));
  print.line(
    changes.length === 0
      ? "The supervisor does not change."
      : `The supervisor changes: ${changes.join(", ")}. The supervisor takes the change only at a restart of the boot task.`,
  );
  // A supervisor older than AL-89 starts each runtime from the real path of its slot, thus from the old slot (AL-144).
  const own = await readText(join(slots[live], ...SUPERVISOR_FILES[0].split("/")));
  if (own !== undefined && !own.includes("entryRoot")) {
    print.line(`The supervisor of slot ${live} is older than AL-89: it starts each runtime from slot ${live} until the restart of the boot task.`);
  }
}

/**
 * This function prints the line about the fold version from slot `from` to slot `to`, when the version changes (AL-153).
 * It gives `true` when the version changes.
 */
async function tellFold(from: SlotName, to: SlotName): Promise<boolean> {
  const line = foldChange(foldVersionOf(await readText(join(slots[from], ...FOLD_FILE.split("/")))), foldVersionOf(await readText(join(slots[to], ...FOLD_FILE.split("/")))));
  if (line !== undefined) print.line(line);
  return line !== undefined;
}

/**
 * This function folds the log with the code of the live slot, and writes the snapshot of the start (AL-153). It folds for
 * each set that the next start can use: the private files, and the last good set (AL-169). The start marker picks the set
 * at the start, thus each set needs its snapshot. The lock of the home folder refuses the fold while a runtime runs.
 */
async function foldLive(): Promise<void> {
  const live = await liveSlot();
  setPriority(constants.priority.PRIORITY_LOW);
  const runtime = join(slots[live], "packages", "runtime");
  const sets = (await readText(join(home, GOOD_FILE))) === undefined ? (["files"] as const) : (["files", "good"] as const);
  for (const set of sets) {
    // Each fold reads the memory again: the fold before it gave its memory back (AL-175).
    // A heap of the variable FOLD_HEAP_VARIABLE goes before the heap from the memory of the host (AL-245).
    const given = foldHeapOf(process.env[FOLD_HEAP_VARIABLE]);
    // The reserve of the host comes from the variable HOST_RESERVE_VARIABLE (AL-255).
    const reserve = hostReserveOf(process.env[HOST_RESERVE_VARIABLE]);
    const memory = await hostMemory();
    const heap = given ?? foldHeapLimit(memory, Math.floor(getHeapStatistics().heap_size_limit / MIB), reserve);
    const left = reserve === undefined ? "" : `, less the reserve of ${String(reserve)} MiB of the variable ${HOST_RESERVE_VARIABLE}`;
    const source = given === undefined ? `the free memory and swap of the host${left} (AL-175)` : `the variable ${FOLD_HEAP_VARIABLE}`;
    const free = `${String(memory.available)} MiB of free memory and ${String(memory.swap)} MiB of free swap`;
    print.line(heap === undefined ? `The fold ${set} has the default heap limit of node. The host has ${free}.` : `The fold ${set} has a heap limit of ${String(heap)} MiB, from ${source}. The host has ${free}.`);
    const fold = foldStep(runtime, home, process.execPath, set, heap);
    const result = await step(`fold ${set}`, fold.program, fold.args, runtime, fold.env, FOLD_TIMEOUT_MS);
    print.line(result.stdout.trim().split("\n").slice(-2).join("\n"));
  }
  if (sets.length === 1) print.line(`The home folder has no ${GOOD_FILE}, thus the fold was only for the private files.`);
}

const MIB = 1024 * 1024;

/** This function gives the free memory of the host: `/proc/meminfo` on Linux, the free memory and no swap on other hosts (AL-175). */
async function hostMemory(): Promise<FoldMemory> {
  const linux = process.platform === "linux" ? memInfoOf((await readText("/proc/meminfo")) ?? "") : undefined;
  return linux ?? { available: Math.floor(freemem() / MIB), swap: 0 };
}

const PROBE_TIMEOUT_MS = valueIn(PROBE_TIMEOUT, "ms");
// The boot task or the user unit of the supervisor, as `install.ts` makes it. A stop and a start of the deploy use it (AL-186).
const spec = hostTask({ home, root, node: process.execPath });

/**
 * This function reads the reads of the other copies from the status of the live runtime (AL-186). A runtime that refuses
 * the connection is `"down"`. A time-out or a bad answer gives `undefined`, thus the deploy does not stop the runtime.
 */
async function liveCopies(): Promise<readonly CopyReadStatus[] | "down" | undefined> {
  let reply: Response;
  try {
    reply = await fetch(`http://127.0.0.1:${String(HOST_PORTS.port)}/status`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
  } catch (error) {
    return error instanceof Error && error.name === "TimeoutError" ? undefined : "down";
  }
  if (!reply.ok) return undefined;
  try {
    return copyReadsOf(await reply.json());
  } catch {
    return undefined;
  }
}

/** This function gives the problem of an outcome of the service host, or `undefined` for success. */
function outcomeProblem(outcome: ServiceOutcome): string | undefined {
  switch (outcome.kind) {
    case "done":
      return undefined;
    case "failed":
      return outcome.problem;
    case "refused":
      return outcome.problems.join(" ");
    case "unsupported":
      return `The platform ${outcome.platform} has no boot task.`;
  }
}

/**
 * This function stops the deploy when a stop of the runtime is not safe at this time (AL-186, AL-204, AL-208). It first
 * waits up to `COPY_MAX_AGE` for a read of each other copy that started after the deploy mark of this host. The middle of a
 * read is `readAt`, thus a read with `readAt` after the mark plus `EXCHANGE_LIMIT` started after the mark.
 */
async function checkCopies(alone: boolean): Promise<void> {
  const readAfter = markedAt === undefined ? undefined : markedAt + EXCHANGE_LIMIT;
  const end = Date.now() + COPY_MAX_AGE;
  let copies = await liveCopies();
  const waits = (): boolean => readAfter !== undefined && copies !== undefined && copies !== "down" && copies.some((read) => read.readAt === null || read.readAt <= readAfter);
  // no-raw-loop: a wait with a time limit in a command, not a background loop (ends when the loop core has a wait with a time limit)
  while (waits() && Date.now() < end) {
    await sleep(2000);
    copies = await liveCopies();
  }
  // A runtime that loops gives no good status. Then the deploy reads the notes of the supervisor and the other copies itself (AL-238).
  const refusal = copies === undefined ? await loopRefusal(alone) : stopRefusal(copies, Date.now(), COPY_MAX_AGE, alone, readAfter);
  if (refusal !== undefined) throw new Error(refusal);
}

/**
 * This function gives the refusal of a stop of a runtime with no good status (AL-238). It reads the end of the log of the
 * runtime. When the runtime loops, it reads each other copy with the call of the exchange: one entry of its log.
 */
async function loopRefusal(alone: boolean): Promise<string | undefined> {
  const tail = await readLogTail(programLogPath(home), LOOP_LOG_BYTES);
  const facts = tail === null ? { stops: [], lastReady: null } : runFactsOf(tail.text, tail.cut);
  const now = Date.now();
  if (!loopsAt(facts, now)) return loopStopRefusal(facts, now, [], alone);
  const copy = await readCopySettings(home);
  if (copy.tag === "err") return `The status of the live runtime has no good list of the other copies, and ${COPY_FILE} does not read: ${copy.error.join(" ")}`;
  const peers = copy.value.peers ?? [];
  const secrets = parseSecrets(await readFileText(() => readFile(join(home, SECRETS_FILE), "utf8")));
  const token = secrets.tag === "ok" ? secrets.value[COPY_TOKEN_KEY] : undefined;
  if (peers.length > 0 && (token === undefined || token.length < EXCHANGE_TOKEN_LENGTH)) {
    return `The status of the live runtime has no good list of the other copies, and ${SECRETS_FILE} has no good ${COPY_TOKEN_KEY} for a read of the other copies.`;
  }
  const call = token === undefined ? undefined : exchangeCall({ token });
  const reads = await Promise.all(
    peers.map(async (peer): Promise<DirectRead> => {
      if (call === undefined) return { copy: peer.id, problem: "no token" };
      try {
        const answer = parseEntries(await call(peer, { after: 0, limit: 1 }, AbortSignal.timeout(EXCHANGE_LIMIT)));
        // A problem names no address and no value of the answer.
        return answer.tag === "ok" ? { copy: peer.id, answer: answer.value } : { copy: peer.id, problem: "its answer is not valid" };
      } catch {
        return { copy: peer.id, problem: "it gave no answer" };
      }
    }),
  );
  return loopStopRefusal(facts, now, reads, alone);
}

// On Windows, a change of the boot task needs an elevated shell. There the deploy stops the runtime with a hold mark (AL-259).
const HOLD_STOPS = process.platform === "win32";
// The supervisor reads the mark each 2 s, and its stop of the runtime takes up to RUNTIME_GRACE.
const HOLD_ANSWER_MS = valueIn(RUNTIME_GRACE, "ms") + 10_000;
// The kind of the last stop. The start ends the same kind: it removes the hold mark, or it starts the boot task.
let stoppedBy: "hold" | "task" = "task";

/**
 * This function stops the runtime with a hold mark (AL-259). It writes the mark and waits for the answer of the supervisor.
 * A supervisor with no answer has code older than AL-259. Then the function removes the mark and gives false.
 */
async function holdLive(): Promise<boolean> {
  const folder = hostFolder(home);
  const token = randomUUID();
  await writeFileAtomic(holdPath(folder), holdText({ token, until: Date.now() + HOLD_LIMIT_MS }));
  const end = Date.now() + HOLD_ANSWER_MS;
  // no-raw-loop: a wait with a time limit in a command, not a background loop (ends when the loop core has a wait with a time limit)
  for (;;) {
    if (heldToken((await readText(heldPath(folder))) ?? null) === token) return true;
    if (Date.now() >= end) break;
    await sleep(1000);
  }
  await rm(holdPath(folder), { force: true });
  return false;
}

/** This function stops the runtime and keeps it stopped, after the check of the other copies (AL-186). */
async function stopLive(alone: boolean): Promise<void> {
  await checkCopies(alone);
  if (HOLD_STOPS) {
    if (await holdLive()) {
      stoppedBy = "hold";
      print.line("The supervisor holds the runtime stopped. The other copies send the alerts until it is ready again.");
      return;
    }
    print.line("The supervisor gave no answer to the hold mark. Its code is older than AL-259, thus the deploy stops the boot task.");
  }
  stoppedBy = "task";
  const problem = outcomeProblem(await stopService(spec, nodeHostPorts(), { discovery: supervisorDiscovery(home) }));
  if (problem !== undefined) throw new Error(`The stop of the runtime failed: ${problem}`);
  print.line("The runtime is stopped. The other copies send the alerts until it is ready again.");
}

/** This function starts the runtime, and waits for its readiness for the ready window of the host (AL-186). */
async function startLive(): Promise<void> {
  const ports = nodeHostPorts();
  if (stoppedBy === "hold") {
    // The supervisor reads the removed mark and starts a new runtime from the live path.
    await rm(holdPath(hostFolder(home)), { force: true });
    stoppedBy = "task";
  } else {
    const problem = outcomeProblem(await startService(spec, ports));
    if (problem !== undefined) throw new Error(`The start of the runtime failed: ${problem}`);
  }
  const window = hostReadyWindow(home, hostFileText).ms;
  const end = Date.now() + window;
  // no-raw-loop: a wait with a time limit in a command, not a background loop (ends when the loop core has a wait with a time limit)
  for (;;) {
    if ((await probeOnce(readinessProbe(), PROBE_TIMEOUT_MS, ports)).ok) {
      print.line("The runtime is ready.");
      return;
    }
    if (Date.now() >= end) throw new Error(`The runtime is not ready after ${String(Math.ceil(window / 1000))} s. A runtime that is not ready sends no alert: read its output.`);
    await sleep(2000);
  }
}

/** This function restarts the runtime on the code of the live path with `install.ts restart`. The restart waits for the readiness. */
async function restartLive(): Promise<void> {
  const runtime = join(slots.live, "packages", "runtime");
  const result = await step("restart", process.execPath, [join(runtime, "src", "install.ts"), "restart"], runtime, { ALERTS_HOME: home });
  print.line(result.stdout.trim());
}

/**
 * This function does the whole deploy of a commit (AL-186). Call it with the deploy lock. When a step fails after a stop,
 * it starts the runtime again on the code of the live path. Thus the deploy does not leave the runtime stopped.
 */
async function deploy(args: DeployArgs): Promise<void> {
  const began = Date.now();
  // A bad value of a variable of the fold throws here, before the stop of the runtime (AL-255).
  foldHeapOf(process.env[FOLD_HEAP_VARIABLE]);
  hostReserveOf(process.env[HOST_RESERVE_VARIABLE]);
  let running = (await liveCopies()) !== "down";
  let stopped = false;
  let sha = "";
  try {
    if (running && stopBeforeStage(await hostMemory())) {
      print.line(`The host has less than ${String(STAGE_MEMORY_FLOOR)} MiB of free memory, thus the runtime stops before the stage.`);
      await stopLive(args.alone);
      running = false;
      stopped = true;
      const after = await hostMemory();
      if (stopBeforeStage(after)) throw new Error(`The host has ${String(after.available)} MiB of free memory after the stop. The stage needs ${String(STAGE_MEMORY_FLOOR)} MiB.`);
    }
    // Only the stop of this deploy lifts the limit. A runtime that refuses the connection can be in its start, and then it needs its memory.
    const staged = await stage(args.commit, args.page, stopped);
    sha = staged.sha;
    const steps = stepsAfterStage(running, staged.fold);
    print.line(`The next steps of the deploy: ${steps.join(", ")}.`);
    // A restart also takes the runtime down for its start. The check comes before the swap, thus a refusal changes nothing (AL-204).
    if (takesDown(steps)) await checkCopies(args.alone);
    for (const next of steps) {
      if (next === "stop") {
        await stopLive(args.alone);
        stopped = true;
      } else if (next === "swap") await swap({ slot: staged.slot, commit: staged.sha });
      else if (next === "fold") await foldLive();
      else if (next === "start") {
        await startLive();
        stopped = false;
      } else await restartLive();
    }
  } catch (error) {
    if (stopped) {
      print.error(`A step failed after the stop of the runtime. The deploy starts the runtime again on the code of the live path.`);
      try {
        await startLive();
      } catch (again) {
        print.error(`The start failed too: ${errorMessage(again)}`);
      }
    }
    throw error;
  }
  const problem = deployEndProblem(await readRunningCode(hostFolder(home)), sha, began);
  if (problem !== undefined) throw new Error(`The deploy did not end on the new code. ${problem}`);
  print.line(`The deploy of ${sha.slice(0, 7)} is done: ${codeReport(await readLive(slots), await readRunningCode(hostFolder(home))).line}`);
}

/** This function gives the keys of the fold of the next start from the mode key of the live slot. A failed step gives undefined. */
async function liveKeys(): Promise<StartKeys | undefined> {
  const runtime = join(slots[await liveSlot()], "packages", "runtime");
  const key = keyStep(runtime, home, process.execPath);
  try {
    return startKeysOf((await step("key", key.program, key.args, runtime, key.env)).stdout);
  } catch {
    return undefined;
  }
}

/**
 * This function writes one private file of the live home (AL-220). A new key of the fold can make a start fold the whole log.
 * A new or changed source can do this too (AL-306). On a small host, that start is not ready in its window.
 * The function reads the keys before the write. It stops the runtime after the check of the other copies. Then it writes the
 * file and reads the keys again. A new key or a new or changed source gets a fold before the start. New files that give no key get the old text back. The output names no text of a file.
 */
async function writeFiles(args: FilesArgs): Promise<void> {
  const path = privatePath(home, args.name);
  const next = await readFile(args.source, "utf8");
  if ((await readText(path)) === next) {
    print.line(`The file ${args.name} has the same text. The command changes nothing.`);
    return;
  }
  await changeFiles(`the new ${args.name}`, [{ path, text: next }], [], args.alone);
}

/**
 * This function writes the held set of the sync into the private files (AL-179). A sync holds a set that changes the snapshot
 * key. The writes make the files the same as the set, as the sync does. After the start, the function removes the held folder.
 */
async function writeHeld(alone: boolean): Promise<void> {
  const held = join(hostFolder(home), SYNC_HELD_FOLDER);
  const partsFolder = join(held, PARTS_FOLDER);
  const names = await readdir(partsFolder).catch(() => [] as string[]);
  const parts = await Promise.all(names.map(async (file) => ({ file, text: await readFile(join(partsFolder, file), "utf8") })));
  const served = heldTexts(await readText(join(held, CONFIG_FILE)), parts);
  if (served === undefined) throw new Error(`The folder ${SYNC_HELD_FOLDER} of the host has no held set.`);
  const files = privateFiles(home, configPath(process.env, process.cwd()));
  const plan = syncPlan(files, await readStartTexts(files), served);
  if (plan.tag === "err") throw new Error(plan.error.join(" "));
  if (plan.value !== "same") await changeFiles("the held set", plan.value.write, plan.value.remove, alone);
  else print.line("The private files already have the held set.");
  await rm(held, { recursive: true, force: true });
}

/** This function gives the id of the copy of this host and the text of its `copy.json`. It throws when `--copy` names another copy. */
async function copyOfHost(args: KeysArgs): Promise<{ readonly copy: string; readonly text: string | undefined }> {
  const settings = await readCopySettings(home);
  if (settings.tag === "err") throw new Error(settings.error.join(" "));
  const text = await readText(privatePath(home, COPY_FILE));
  if (text !== undefined && args.copy !== undefined && args.copy !== settings.value.id) throw new Error(`The file ${COPY_FILE} of this host names another copy than --copy.`);
  return { copy: args.copy ?? settings.value.id, text };
}

/**
 * This function puts the keys and the settings of this host into the encrypted source, or makes the source. It decrypts an
 * old source first, thus this host must be one of its recipients. The clear text goes to no file. The output has counts, and no value.
 */
async function sealKeys(args: KeysArgs, seal: NonNullable<KeysArgs["seal"]>): Promise<void> {
  const { copy, text } = await copyOfHost(args);
  const live = parseSecrets(await readFileText(() => readFile(join(home, SECRETS_FILE), "utf8")));
  if (live.tag === "err") throw new Error(live.error.join("\n"));
  const file = await readFileText(() => readFile(args.source, "utf8"));
  // Only a file that is not there gives a new source. Each other failed read stops the command, thus it writes over no source.
  if ("code" in file && file.code !== "ENOENT") throw new Error(`The read of the source of the private files failed (${file.code}).`);
  let old: PrivateSource | undefined;
  if ("text" in file) {
    const read = await decryptSource(args.source);
    if (read.tag === "err") throw new Error(read.error.join("\n"));
    old = read.value;
  }
  const recipients = [...new Set([...("text" in file ? recipientsOf(file.text) : []), ...seal.recipients])];
  if (recipients.length === 0) throw new Error("The source has no age recipient. Give the recipient of each host with --recipient.");
  const merged = mergeCopy(old, { copy, keys: live.value, ...(text === undefined ? {} : { settings: JSON.parse(text) as Readonly<Record<string, unknown>> }) }, seal.only);
  if (merged.tag === "err") throw new Error(merged.error.join("\n"));
  const sealed = await encryptSource(merged.value, recipients, args.source);
  if (sealed.tag === "err") throw new Error(sealed.error.join("\n"));
  await writeFileAtomic(args.source, sealed.value);
  const { shared, copies } = merged.value;
  print.line(`The source has ${countOf(Object.keys(shared).length, "shared key")} and ${countOf(Object.keys(copies).length, "copy", "copies")}, for ${countOf(recipients.length, "recipient")}. The copy ${copy} has ${countOf(Object.keys(keysOfCopy(merged.value, copy) ?? {}).length, "key")}.`);
}

/**
 * This function compares the names of the keys of this host with the encrypted source, and throws for a gap. It decrypts nothing.
 * It gives the id of the copy and the difference. The output has counts and names, and no value.
 */
async function compareKeys(args: KeysArgs): Promise<{ readonly copy: string; readonly absent: readonly string[]; readonly extra: readonly string[] }> {
  const { copy } = await copyOfHost(args);
  const source = parseEncryptedSource(await readFile(args.source, "utf8"));
  if (source.tag === "err") throw new Error(source.error.join("\n"));
  const gaps = sourceGaps(source.value);
  if (gaps.length > 0) throw new Error(gaps.join("\n"));
  const keys = keysOfCopy(source.value, copy);
  if (keys === undefined) throw new Error(`The source of the private files has no copy ${copy}.`);
  const live = await readFileText(() => readFile(join(home, SECRETS_FILE), "utf8"));
  // A new host has no file yet. Then each key of the source is absent.
  const read = "code" in live && live.code === "ENOENT" ? parseSecrets({ text: "" }) : parseSecrets(live);
  if (read.tag === "err") throw new Error(read.error.join("\n"));
  const difference = keyDifference(read.value, keys);
  print.line(differenceText(copy, difference));
  return { copy, absent: difference.absent, extra: difference.extra };
}

/** This function is the gate of the keys: it throws when the host and the source do not have the same names. */
async function checkKeys(args: KeysArgs): Promise<void> {
  const { copy, absent, extra } = await compareKeys(args);
  if (absent.length + extra.length > 0) throw new Error(`The keys of the copy ${copy} are not the keys of the source.`);
}

/** This function writes the keys and the settings of this copy from the encrypted source. The decrypted text goes only into the private files. */
async function writeKeys(args: KeysArgs): Promise<void> {
  const { copy, extra } = await compareKeys(args);
  if (extra.length > 0 && !args.drop) throw new Error(`The write removes ${String(extra.length)} keys of the host. Add them to the source, or use --drop.`);
  const source = await decryptSource(args.source);
  if (source.tag === "err") throw new Error(source.error.join("\n"));
  const texts = copyTexts(source.value, copy);
  if (texts.tag === "err") throw new Error(texts.error.join("\n"));
  const files = [
    { path: privatePath(home, SECRETS_FILE), text: texts.value.secrets },
    ...(texts.value.settings === undefined ? [] : [{ path: privatePath(home, COPY_FILE), text: texts.value.settings }]),
  ];
  const now = await Promise.all(files.map((file) => readText(file.path)));
  const writes = files.filter((file, index) => file.text !== now[index]);
  if (writes.length === 0) {
    print.line("The private files already have the texts of the source. The command changes nothing.");
    return;
  }
  await changeFiles("the keys and the settings of the source", writes, [], args.alone);
}

/**
 * This function changes the private files of the live home (AL-220). A change of the sources changes the key of the fold.
 * Then a start with no fold folds the whole log. On a small host, that start is not ready in its window.
 * The function reads the keys before the change. It stops the runtime after the check of the other copies. Then it writes the
 * files and reads the keys again. A new key gets a fold before the start. New files that give no key get the old texts back.
 * The output names no text of a file.
 */
async function changeFiles(label: string, writes: readonly { readonly path: string; readonly text: string }[], removes: readonly string[], alone: boolean): Promise<void> {
  const olds = await Promise.all([...writes.map((each) => each.path), ...removes].map(async (path) => ({ path, text: await readText(path) })));
  const before = await liveKeys();
  const running = (await liveCopies()) !== "down";
  if (running) await stopLive(alone);
  let changed = false;
  try {
    changed = true;
    for (const each of writes) {
      await mkdir(dirname(each.path), { recursive: true, mode: 0o700 });
      await writeFileAtomic(each.path, each.text, { mode: 0o600 });
    }
    for (const path of removes) await rm(path, { force: true });
    const outcome = filesOutcome(before, await liveKeys());
    if (outcome === "bad") throw new Error(`With ${label}, the files give no key of the fold. Look at the output of \`main.ts key\`.`);
    if (outcome === "fold") {
      print.line(`The key of the fold changes with ${label}, thus the fold comes before the start.`);
      await foldLive();
    } else print.line(`The key of the fold does not change, thus the start reads its snapshot.`);
  } catch (error) {
    if (changed) {
      for (const old of olds) await (old.text === undefined ? rm(old.path, { force: true }) : writeFileAtomic(old.path, old.text));
      print.error(`A step failed after the change. The old files are back.`);
    }
    throw error;
  } finally {
    if (running) await startLive();
  }
  print.line(`The change of ${label} is done${running ? ", and the runtime is ready" : ". The runtime was not running, thus it stays stopped"}.`);
}

/** The runner of one step of a stage. */
type StepRun = (name: string, program: string, args: readonly string[], cwd: string, env?: Readonly<Record<string, string>>) => Promise<CommandResult>;

/**
 * This function prints the lines about the context keys of the fold from slot `from` to slot `to` (AL-169). The mode key
 * of each slot reads the live home with the code of that slot. A failed step gives no keys, and the line tells it.
 * It gives `true` when the next start can fold the whole log: a key changes, or a slot gave no key.
 */
async function tellKeys(from: SlotName, to: SlotName, run: StepRun): Promise<boolean> {
  const keysOf = async (slot: SlotName): Promise<StartKeys | undefined> => {
    const runtime = join(slots[slot], "packages", "runtime");
    const key = keyStep(runtime, home, process.execPath);
    try {
      return startKeysOf((await run(`key ${slot}`, key.program, key.args, runtime, key.env)).stdout);
    } catch {
      return undefined;
    }
  };
  const [live, next] = [await keysOf(from), await keysOf(to)];
  for (const line of keyChange(live, next)) print.line(line);
  return keyFolds(live, next);
}

/** This function reads the live slot, or throws when the live path is not a link to a slot. */
async function liveSlot(): Promise<SlotName> {
  const live = await readLive(slots);
  if (live.kind !== "link" || live.slot === undefined) throw new Error("The live path is not a link to a slot. Start `deploy.ts adopt` first.");
  return live.slot;
}

async function status(): Promise<void> {
  const live = await readLive(slots);
  print.line(live.kind === "link" ? `The live path is a link to slot ${live.slot ?? "(no slot)"}.` : `The live path is ${live.kind === "folder" ? "a folder: start adopt" : "missing"}.`);
  const marks = await readMarks();
  for (const name of ["a", "b"] as const) {
    const head = await headOf(slots[name]);
    const mark = marks.marks[name];
    const stage = mark === undefined ? "no stage" : `staged ${mark.sha.slice(0, 7)} at ${mark.at}, checks ${mark.checks.join(" ")}${mark.sha === head ? "" : " (not the commit of the slot)"}`;
    print.line(`slot ${name}: ${head === undefined ? "no checkout" : head.slice(0, 7)}, ${stage}`);
  }
  // The probes do not tell the code of the runtime. The record of its last start tells it (AL-167).
  const report = codeReport(live, await readRunningCode(hostFolder(home)));
  if (report.kind === "other") print.error(report.line);
  else print.line(report.line);
  // A swap back of the supervisor after failed starts of new code (AL-205).
  const swapped = parseSwapRecord(await readText(join(hostFolder(home), SWAP_FILE)));
  if (swapped?.back !== undefined) print.error(`The supervisor swapped the live path back from slot ${swapped.to} to slot ${swapped.from} at ${swapped.back}, after failed starts of the swap at ${swapped.at}.`);
}

/** The end of a stage: the staged slot, its commit, and if the next start folds the whole log. */
interface Staged {
  readonly slot: SlotName;
  readonly sha: string;
  readonly fold: boolean;
}

/** This function stages a commit in the other slot. `down` tells that the deploy stopped the runtime, thus the stage can use the free memory of the host. */
async function stage(commit: string, page: boolean, down: boolean): Promise<Staged> {
  const live = await liveSlot();
  // The stage and each program that it starts run at the lowest priority of the processor.
  setPriority(constants.priority.PRIORITY_LOW);
  // A nice value does not count against another cgroup. A scope next to the runtime caps the memory and the weight of each heavy step.
  const scope = await scopeOf(down);
  const heavy = (name: string, program: string, args: readonly string[], cwd: string, env: Readonly<Record<string, string>> = {}): Promise<CommandResult> =>
    scope === undefined ? step(name, program, args, cwd, env) : step(name, "systemd-run", [...scope, program, ...args], cwd, env);
  print.line(scope === undefined ? "The stage runs with no scope: only its priority is low." : `The heavy steps run in a scope: ${scope.slice(4).join(" ")}.`);
  const slot = otherSlot(live);
  const folder = slots[slot];
  const call = pnpmCall(process.env, process.execPath);
  if ("refused" in call) throw new Error(call.refused);
  // The old mark goes first: a stage that stops in its middle leaves no mark, thus no swap.
  await writeMarks(withMark(await readMarks(), slot, undefined));
  if ((await headOf(folder)) === undefined) {
    await git(slots[live], "clone", "--quiet", slots[live], folder);
    const origin = await git(slots[live], "remote", "get-url", "origin");
    await git(folder, "remote", "set-url", "origin", origin.stdout.trim());
  } else if (!(await cleanOf(folder))) {
    throw new Error(`Slot ${slot} has changes. Look at them, and clean the slot first.`);
  }
  await git(folder, "fetch", "--quiet", "origin");
  await git(folder, "checkout", "--quiet", "--detach", commit);
  const sha = (await headOf(folder)) ?? "";
  print.line(`Slot ${slot} has the commit ${sha.slice(0, 7)}.`);
  const env = { CI: "1", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" };
  await heavy("install", call.program, [...call.prefix, ...installArgs(page)], folder, env);
  if (page) await heavy("page", call.program, [...call.prefix, "--filter", "./packages/site", "build"], folder, env);
  const runtime = join(folder, "packages", "runtime");
  // The bundles of the outage Functions go to a file of the slot. A deploy of the runtime reads the file, thus it starts no esbuild (AL-112).
  const bundles = await heavy("bundles", process.execPath, [join(runtime, "src", "outage-bundles.ts")], runtime);
  print.line(bundles.stdout.trim());
  const config = await heavy("config", process.execPath, [join(runtime, "src", "check.ts")], runtime);
  print.line(config.stdout.trim());
  // The load needs no private file. An empty home keeps each write of a module away from the live home.
  const scratch = await mkdtemp(join(tmpdir(), "alerts-load-"));
  try {
    const load = loadStep(runtime, scratch, process.execPath);
    await heavy("load", load.program, load.args, runtime, load.env);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  // The commit time is the order of the code for the outage deploy (AL-295): a copy with older code keeps newer live Functions.
  const time = Number((await git(folder, "show", "-s", "--format=%ct", sha)).stdout.trim());
  await writeMarks(withMark(await readMarks(), slot, { sha, at: new Date().toISOString(), checks: [...STAGE_CHECKS], ...(Number.isSafeInteger(time) && time > 0 ? { time } : {}) }));
  print.line(`Slot ${slot} is staged at ${sha.slice(0, 7)}: ${STAGE_CHECKS.join(", ")} passed.`);
  await tellSupervisor(live, slot);
  await tellFold(live, slot);
  // The fold version is a part of each context key. Thus the keys tell the fold, also for a version with an exact upgrade (AL-239).
  const fold = await tellKeys(live, slot, heavy);
  print.line(`Start \`deploy.ts swap ${slot} ${sha.slice(0, 7)}\` to put it live.`);
  return { slot, sha, fold };
}

/** This function gives the package links of a slot that resolve outside the slot (AL-144). */
const foreignOf = async (slot: SlotName): Promise<ForeignLinks["live"]> => foreignLinks(slots[slot], await readPackageLinks(slots[slot]));

/**
 * This function removes the `node_modules` folders of a slot and installs them again at the path of the slot (AL-144).
 * A removal does not follow a link. Thus it does not touch the folder that a junction names.
 */
async function relink(slot: SlotName): Promise<void> {
  const folder = slots[slot];
  if ((await headOf(folder)) === undefined) throw new Error(`Slot ${slot} has no checkout.`);
  const call = pnpmCall(process.env, process.execPath);
  if ("refused" in call) throw new Error(call.refused);
  setPriority(constants.priority.PRIORITY_LOW);
  const packages = await readdir(join(folder, "packages")).catch(() => [] as string[]);
  for (const path of [join(folder, "node_modules"), ...packages.map((name) => join(folder, "packages", name, "node_modules"))]) {
    await rm(path, { recursive: true, force: true });
  }
  await step("install", call.program, [...call.prefix, ...installArgs(false)], folder, { CI: "1", COREPACK_ENABLE_DOWNLOAD_PROMPT: "0" });
  const left = await foreignOf(slot);
  if (left.length > 0) throw new Error(`Slot ${slot} still has ${left.length} package links outside its folder after the install.`);
  print.line(`Slot ${slot} is installed again at its path: each package link resolves in the slot.`);
}

/** This function swaps the live link to `target`, after the compare of the target with the slots (AL-167). Call it with the deploy lock. */
async function swap(target: SwapTarget): Promise<void> {
  const live = await readLive(slots);
  const from = live.kind === "link" ? live.slot : undefined;
  const slot = from === undefined ? undefined : otherSlot(from);
  const head = slot === undefined ? undefined : await headOf(slots[slot]);
  const mark = slot === undefined ? undefined : (await readMarks()).marks[slot];
  const clean = slot !== undefined && (await cleanOf(slots[slot]));
  const foreign = from === undefined || slot === undefined ? undefined : { live: await foreignOf(from), target: await foreignOf(slot) };
  const refusal = swapRefusal({ target, live, mark, head, clean, foreign });
  if (refusal !== undefined) throw new Error(refusal);
  if (from === undefined || slot === undefined) throw new Error("The live path is not a link to a slot.");
  const newTypes = newEventTypes(eventTypesOf(await readText(join(slots[from], ...EVENTS_FILE.split("/")))), eventTypesOf(await readText(join(slots[slot], ...EVENTS_FILE.split("/")))));
  await swapLink(slots.live, slots[slot]);
  // The swap record (AL-205): after failed starts of the new code with no ready start, the supervisor swaps back with it.
  await writeFileAtomic(join(hostFolder(home), SWAP_FILE), swapRecordText({ format: 1, from, to: slot, at: new Date().toISOString(), newTypes }));
  print.line(`The live path is a link to slot ${slot} (${(head ?? "").slice(0, 7)}) now. Slot ${from} stays for a rollback.`);
  if (newTypes === null || newTypes.length > 0) {
    print.line(`The supervisor does not swap back after failed starts, because ${newTypes === null ? "the event types of the two slots did not read" : `slot ${slot} adds the event types ${newTypes.join(", ")}`}.`);
  }
  await tellSupervisor(from, slot);
  await tellFold(from, slot);
  print.line("The runtime takes the new code at its next start. `node src/install.ts restart` from the live path starts it now.");
}

const [command, ...rest] = process.argv.slice(2);
const target = command === "swap" ? parseSwapTarget(rest) : undefined;
const deployArgs = command === "deploy" ? parseDeployArgs(rest) : undefined;
const filesArgs = command === "files" ? parseFilesArgs(rest) : undefined;
const heldArgs = command === "files" ? parseHeldArgs(rest) : undefined;
const keysArgs = command === "keys" ? parseKeysArgs(rest) : undefined;
// Each command that changes a slot or the live link holds the deploy lock (AL-167). Thus two deploys do not cross.
// The command also writes the deploy mark (AL-208). At the release, the mark ends `DEPLOY_MARK_TAIL` later.
const locked = (work: () => Promise<void>): Promise<void> =>
  withDeployLock(join(hostFolder(home), DEPLOY_LOCK_FILE), nodeHostPorts(), async () => {
    const since = Date.now();
    await writeMark({ since, until: since + DEPLOY_MARK_SPAN });
    markedAt = since;
    try {
      await work();
    } finally {
      await writeMark({ since, until: Date.now() + DEPLOY_MARK_TAIL }).catch((error: unknown) => print.error(`The write of the deploy mark failed: ${errorMessage(error)}`));
    }
  });
let code = 0;
try {
  if (command === "status" && rest.length === 0) await status();
  else if (command === "adopt" && rest.length === 0) await locked(adopt);
  else if (command === "stage" && rest.length >= 1 && rest.length <= 2 && (rest[1] === undefined || rest[1] === "--page") && rest[0] !== "--page") {
    await locked(async () => {
      await stage(rest[0] ?? "", rest[1] === "--page", false);
    });
  } else if (target !== undefined) await locked(() => swap(target));
  else if (command === "relink" && rest.length <= 1 && (rest[0] === undefined || rest[0] === "a" || rest[0] === "b")) {
    await locked(async () => relink((rest[0] as SlotName | undefined) ?? otherSlot(await liveSlot())));
  } else if (command === "fold" && rest.length === 0) await locked(foldLive);
  else if (command === "deploy" && deployArgs !== undefined) await locked(() => deploy(deployArgs));
  else if (command === "files" && filesArgs !== undefined) await locked(() => writeFiles(filesArgs));
  else if (command === "files" && heldArgs !== undefined) await locked(() => writeHeld(heldArgs.alone));
  else if (command === "keys" && keysArgs !== undefined) await (keysArgs.seal !== undefined ? sealKeys(keysArgs, keysArgs.seal) : keysArgs.check ? checkKeys(keysArgs) : locked(() => writeKeys(keysArgs)));
  else {
    print.error(USAGE);
    code = 2;
  }
} catch (error) {
  print.error(errorMessage(error));
  code = 1;
}
process.exitCode = code;

/** This function makes the checkout slot `a`, and relinks it when its package links name its old path. */
async function adopt(): Promise<void> {
  await adoptLive(slots);
  print.line("The checkout is slot a now, and the live path is a link to it.");
  const foreign = await foreignOf("a");
  if (foreign.length > 0) {
    print.line(`Slot a has ${foreign.length} package links to its old path. The install of slot a starts again.`);
    await relink("a");
  }
}
