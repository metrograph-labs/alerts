/**
 * This module gives the two slots of a deploy (AL-89). The live path of the checkout is a link to one of two
 * checkouts, the slots `<live>-a` and `<live>-b`. A deploy installs the new code in the slot that the link does not
 * name, and checks it there. Then it points the link at that slot in one step. The old slot stays as it is, for a
 * rollback.
 *
 * - The supervisor starts each runtime from the live path as the command line gave it (`entryRoot`). Thus each start
 *   takes the slot that the link names at that time, with no restart of the supervisor.
 * - On Linux the link is a symbolic link, and a rename replaces it in one step. On Windows the link is a junction.
 *   Windows cannot rename a link over a junction, thus the swap removes the junction and makes the new one. A start
 *   in that short gap fails, and the supervisor starts the runtime again.
 * - The supervisor loads its own files only at its start. Thus a change of them needs a restart of the boot task.
 * - A supervisor older than AL-89 starts each runtime from the real path of its slot, not through the link. Thus it
 *   starts the old code until the restart of the boot task.
 * - The package links of a slot must resolve in the slot (AL-144). On Windows, pnpm makes junctions with absolute
 *   targets. Thus `adopt` installs slot a again at its new path, and a swap refuses a slot with a link outside it.
 */
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdir, readdir, readlink, rename, rmdir, symlink, unlink } from "node:fs/promises";
import { basename, dirname, join, posix, resolve, win32 } from "node:path";
import { isInside, samePath } from "@mark1russell7/files";
import { runCommand, type CommandResult } from "@procedures/shell/command";
import { isRecord } from "@mark1russell7/optional/read";
import { acquireInstanceLock, type HostPorts } from "@mark1russell7/service/host";

/** The names of the two slots. */
export const SLOT_NAMES = ["a", "b"] as const;

/** The name of one slot. */
export type SlotName = (typeof SLOT_NAMES)[number];

/** The live path and the folder of each slot. */
export interface Slots {
  readonly live: string;
  readonly a: string;
  readonly b: string;
}

/** This function gives the slots of a live path: the folders `<live>-a` and `<live>-b` next to it. */
export function slotsOf(live: string): Slots {
  return { live, a: `${live}-a`, b: `${live}-b` };
}

/**
 * This function gives the slots of a checkout (AL-169). A process that starts in a slot folder has the real path of the
 * slot, not the live path. An example is a service unit with the live path as its folder: the operating system resolves
 * the link. The name of a slot checkout ends with `-a` or `-b`. When the path without that end is a link to the
 * checkout, the live path is that link. Each other checkout is a live path.
 */
export async function slotsOfCheckout(checkout: string, platform: NodeJS.Platform = process.platform): Promise<Slots> {
  const match = /^(.+)-([ab])$/u.exec(basename(checkout));
  if (match?.[1] !== undefined) {
    const slots = slotsOf(join(dirname(checkout), match[1]));
    const live = await readLive(slots, platform).catch(() => undefined);
    if (live?.kind === "link" && live.slot === match[2]) return slots;
  }
  return slotsOf(checkout);
}

/** This function gives the other slot. */
export const otherSlot = (slot: SlotName): SlotName => (slot === "a" ? "b" : "a");

/**
 * This function gives the folder of the package `runtime` from the path of an entry file `<root>/src/<file>.ts`, as
 * the command line gave it. Node resolves the links in the URL of a module, but not in this path. Thus a supervisor
 * that starts through the live link starts each runtime through the link too. Another path gives `fallback`.
 */
export function entryRoot(entry: string | undefined, fallback: string): string {
  if (entry === undefined || !/\.[cm]?[jt]s$/u.test(entry) || basename(dirname(entry)) !== "src") return fallback;
  return dirname(dirname(entry));
}

/** The variable that names the live path for `deploy.ts` and `install.ts`, in place of the path of their entry file. */
export const LIVE_VARIABLE = "ALERTS_LIVE";

/**
 * This function gives the folder of the package `runtime` of the live path. The variable `ALERTS_LIVE` names the live
 * path. It is for a first deploy, when the live slot has no `deploy.ts`: the staged slot starts its own `deploy.ts`
 * and `install.ts` with it. With no variable, the path of the entry file gives the folder (`entryRoot`).
 */
export function liveRoot(env: Readonly<Record<string, string | undefined>>, entry: string | undefined, fallback: string): string {
  const live = env[LIVE_VARIABLE];
  return live !== undefined && live !== "" ? join(live, "packages", "runtime") : entryRoot(entry, fallback);
}

/** This function gives the checkout of the folder of the package `runtime`: two folders up. */
export const checkoutOf = (root: string): string => dirname(dirname(root));

/**
 * The check of two absolute paths that name the same folder is `samePath` of `@mark1russell7/files` (AL-227). On
 * Windows, the case, the separator, a long-path prefix `\\?\` and an end separator do not count.
 */
export { samePath };

/** The path rules of a platform. A check of linux paths on a Windows host uses the rules of linux (AL-227). */
const rulesOf = (platform: NodeJS.Platform): typeof posix => (platform === "win32" ? win32 : posix);

/** This function gives the slot that a target of the live link names. A relative target starts at the folder of the live path. */
export function slotOfTarget(slots: Slots, target: string, platform: NodeJS.Platform = process.platform): SlotName | undefined {
  const rules = rulesOf(platform);
  const full = rules.resolve(rules.dirname(slots.live), target);
  return SLOT_NAMES.find((name) => samePath(slots[name], full, platform));
}

/** The kind of the live path: no file, a folder (a checkout before `adopt`), or a link with its target and its slot. */
export type LiveState =
  | { readonly kind: "none" }
  | { readonly kind: "folder" }
  | { readonly kind: "link"; readonly target: string; readonly slot: SlotName | undefined };

/** This function reads the kind of the live path. */
export async function readLive(slots: Slots, platform: NodeJS.Platform = process.platform): Promise<LiveState> {
  const stat = await lstatOrNone(slots.live);
  if (stat === undefined) return { kind: "none" };
  if (!stat.isSymbolicLink()) return { kind: "folder" };
  const target = await readlink(slots.live);
  return { kind: "link", target, slot: slotOfTarget(slots, target, platform) };
}

/**
 * This function points the live link at `target` in one step. It makes the link when it does not exist, and it refuses
 * a live path that is a folder. On Linux it makes a new symbolic link with a temporary name, and renames it over the
 * live link. On Windows it removes the junction and makes a new one.
 */
export async function swapLink(live: string, target: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const state = await lstatOrNone(live);
  if (state !== undefined && !state.isSymbolicLink()) throw new Error("The live path is a folder, not a link. Start `deploy.ts adopt` first.");
  if (platform === "win32") {
    if (state !== undefined) await removeJunction(live);
    await symlink(resolve(target), live, "junction");
    return;
  }
  // A target next to the live path stays relative, thus the link stays good when the parent folder moves.
  const text = samePath(dirname(resolve(target)), dirname(resolve(live)), platform) ? basename(target) : resolve(target);
  const temporary = `${live}.swap-${process.pid}`;
  await symlink(text, temporary);
  await rename(temporary, live);
}

/** This function gives the facts of a path itself, not of the target of a link, or undefined when the path does not exist. */
async function lstatOrNone(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** This function removes a junction, and not the folder that it names. */
async function removeJunction(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    await rmdir(path);
  }
}

/**
 * This function makes the checkout at the live path slot `a`, and the live path a link to it. On Linux a running
 * supervisor keeps its path, thus its next start of the runtime goes through the link. On Windows the rename fails
 * while a process uses the folder. A failed link puts the folder back.
 */
export async function adoptLive(slots: Slots, platform: NodeJS.Platform = process.platform): Promise<void> {
  const state = await readLive(slots, platform);
  if (state.kind !== "folder") throw new Error(state.kind === "none" ? "The live path does not exist." : "The live path is a link already.");
  if ((await lstatOrNone(slots.a)) !== undefined) throw new Error("Slot a exists already. Move it away first.");
  await rename(slots.live, slots.a);
  try {
    await swapLink(slots.live, slots.a, platform);
  } catch (error) {
    await rename(slots.a, slots.live);
    throw error;
  }
}

/**
 * The checks of a stage, in their order (AL-112 added the bundles). They are the install, the file of the outage bundles,
 * the check of the private files and the load of the code.
 */
export const STAGE_CHECKS = ["install", "bundles", "config", "load"] as const;

/** The record of a staged slot: its commit, the time of the stage, and the checks that passed with its code. */
export interface StageMark {
  readonly sha: string;
  readonly at: string;
  readonly checks: readonly string[];
  /** The commit time of `sha` in seconds. The outage deploy uses it as the order of the code (AL-295). An old mark has no time. */
  readonly time?: number | undefined;
}

/** The name of the file of the marks, in the folder of the host. */
export const DEPLOY_FILE = "deploy.json";

/** The file of the marks: one mark for each staged slot. */
export interface DeployFile {
  readonly format: 1;
  readonly marks: Partial<Record<SlotName, StageMark>>;
}

/** This function reads the file of the marks. No file, or a file with a bad form, gives no mark. */
export function parseDeployFile(text: string | undefined): DeployFile {
  const empty: DeployFile = { format: 1, marks: {} };
  if (text === undefined) return empty;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return empty;
  }
  if (typeof value !== "object" || value === null || (value as { format?: unknown }).format !== 1) return empty;
  const marks: Partial<Record<SlotName, StageMark>> = {};
  const raw = (value as { marks?: unknown }).marks;
  for (const name of SLOT_NAMES) {
    const mark = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)[name] : undefined;
    if (typeof mark !== "object" || mark === null) continue;
    const { sha, at, checks, time } = mark as Record<string, unknown>;
    if (typeof sha === "string" && typeof at === "string" && Array.isArray(checks) && checks.every((check): check is string => typeof check === "string")) {
      marks[name] = { sha, at, checks, ...(typeof time === "number" && Number.isSafeInteger(time) && time >= 0 ? { time } : {}) };
    }
  }
  return { format: 1, marks };
}

/** This function gives the file of the marks with the mark of `slot` set, or removed when `mark` is undefined. */
export function withMark(file: DeployFile, slot: SlotName, mark: StageMark | undefined): DeployFile {
  const marks = { ...file.marks };
  if (mark === undefined) delete marks[slot];
  else marks[slot] = mark;
  return { format: 1, marks };
}

/** A package link of a slot: the path of the link, and its target as `readlink` gives it. */
export interface PackageLink {
  readonly path: string;
  readonly target: string;
}

/**
 * This function tells if the absolute `path` is the folder `folder` or a path in it. It is `isInside` of
 * `@mark1russell7/files` (AL-227). On Windows, the case, the separator and a long-path prefix do not count.
 */
export const insideFolder: (folder: string, path: string, platform?: NodeJS.Platform) => boolean = isInside;

/**
 * This function gives the package links of a slot that resolve outside the folder of the slot (AL-144). A relative
 * target starts at the folder of the link. On Windows, pnpm makes junctions with absolute targets. Thus a checkout that
 * moves to a slot keeps links to its old path, and a link at that path can name the other slot.
 */
export function foreignLinks(slot: string, links: readonly PackageLink[], platform: NodeJS.Platform = process.platform): readonly PackageLink[] {
  const rules = rulesOf(platform);
  return links.filter((link) => !isInside(slot, rules.resolve(rules.dirname(link.path), link.target), platform));
}

/**
 * This function reads the package links of a slot. They are the links in `node_modules` of the checkout and of each
 * package, also in each scope folder. It does not go into the store of pnpm.
 */
export async function readPackageLinks(slot: string): Promise<readonly PackageLink[]> {
  const folders = [join(slot, "node_modules")];
  for (const name of await namesIn(join(slot, "packages"))) folders.push(join(slot, "packages", name, "node_modules"));
  const links: PackageLink[] = [];
  const add = async (path: string): Promise<boolean> => {
    const stat = await lstatOrNone(path);
    if (stat?.isSymbolicLink() !== true) return false;
    links.push({ path, target: await readlink(path) });
    return true;
  };
  for (const folder of folders) {
    for (const name of await namesIn(folder)) {
      if (name.startsWith(".")) continue;
      const path = join(folder, name);
      if ((await add(path)) || !name.startsWith("@")) continue;
      for (const inner of await namesIn(path)) await add(join(path, inner));
    }
  }
  return links;
}

/** This function gives the names in a folder, or no name when the folder does not exist. */
async function namesIn(folder: string): Promise<readonly string[]> {
  try {
    return await readdir(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

/** The package links of the two slots that resolve outside their own slot (`foreignLinks`). */
export interface ForeignLinks {
  readonly live: readonly PackageLink[];
  readonly target: readonly PackageLink[];
}

/**
 * The target of a swap (AL-167): the slot that the live link names after the swap, and the start of its commit. The swap
 * compares the two with the slots before it changes the link. Thus a second swap of the same target, or a stage after
 * the read of the operator, changes nothing.
 */
export interface SwapTarget {
  readonly slot: SlotName;
  readonly commit: string;
}

/** This function reads the target of a swap from the arguments `<a|b> <commit>`, or gives undefined for bad arguments. */
export function parseSwapTarget(args: readonly string[]): SwapTarget | undefined {
  const [slot, commit, ...rest] = args;
  if (rest.length > 0 || (slot !== "a" && slot !== "b") || commit === undefined || !/^[0-9a-f]{7,40}$/u.test(commit)) return undefined;
  return { slot, commit };
}

/** The facts that decide a swap: the target, the live slot, the mark of the target slot, its commit, its changes and the foreign links. */
export interface SwapFacts {
  readonly target: SwapTarget;
  readonly live: LiveState;
  readonly mark: StageMark | undefined;
  readonly head: string | undefined;
  readonly clean: boolean;
  readonly foreign?: ForeignLinks | undefined;
}

/** This function gives one example of a foreign link for a message. */
const linkExample = (links: readonly PackageLink[]): string => {
  const first = links[0];
  return first === undefined ? "" : `, for example ${first.path} -> ${first.target}`;
};

/**
 * This function gives the reason that a swap to the other slot cannot go, or undefined. The live path must be a link to
 * a slot. The other slot needs a mark of its present commit with each check, and no change in its tree.
 * No package link of the two slots can resolve outside its own slot (AL-144). After a swap, such a link names the
 * other slot, and a start from that slot fails.
 */
export function swapRefusal(facts: SwapFacts): string | undefined {
  if (facts.live.kind !== "link" || facts.live.slot === undefined) return "The live path is not a link to a slot. Start `deploy.ts adopt` first.";
  const from = facts.live.slot;
  const slot = otherSlot(from);
  if (facts.target.slot === from) return `The live path is a link to slot ${from} already. Another deploy swapped it, or the swap is done. Read \`deploy.ts status\`.`;
  const foreign = facts.foreign;
  if (foreign !== undefined && foreign.target.length > 0) {
    return `Slot ${slot} has ${foreign.target.length} package links outside its folder${linkExample(foreign.target)}. Start \`deploy.ts relink\` first.`;
  }
  if (foreign !== undefined && foreign.live.length > 0) {
    return `Slot ${from} has ${foreign.live.length} package links outside its folder${linkExample(foreign.live)}. After the swap, a start from slot ${from} fails. Stop the boot task, start \`deploy.ts relink ${from}\`, and start the task.`;
  }
  if (facts.head === undefined) return `Slot ${slot} has no checkout. Start \`deploy.ts stage <commit>\` first.`;
  if (!facts.head.startsWith(facts.target.commit)) {
    return `Slot ${slot} has the commit ${facts.head.slice(0, 7)}, not ${facts.target.commit}. Another stage changed it. Read \`deploy.ts status\`.`;
  }
  if (facts.mark === undefined || facts.mark.sha !== facts.head) return `Slot ${slot} has no stage of its commit. Start \`deploy.ts stage <commit>\` first.`;
  const missing = STAGE_CHECKS.filter((check) => !facts.mark?.checks.includes(check));
  if (missing.length > 0) return `The stage of slot ${slot} did not pass these checks: ${missing.join(", ")}.`;
  if (!facts.clean) return `Slot ${slot} has changes after its stage.`;
  return undefined;
}

/** The name of the deploy lock in the host folder (AL-167). */
export const DEPLOY_LOCK_FILE = "deploy.lock";

/**
 * This function does `work` while this process holds the deploy lock at `path` (AL-167). A stage, a swap, a relink and a
 * fold each take the lock. Thus two deploys on one host do not cross. A lock of a process that stopped is stale, and
 * the take removes it. The function throws when a live process holds the lock, and the work does not start.
 */
export async function withDeployLock<T>(path: string, ports: HostPorts, work: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  const result = await acquireInstanceLock(path, ports);
  if (result.kind === "held") {
    throw new Error(`The process ${String(result.owner.pid)} holds the deploy lock: another deploy runs. Wait for its end, then read \`deploy.ts status\`.`);
  }
  if (result.kind === "failed") throw new Error(`The deploy lock is not free: ${result.problem.split(dirname(path)).join("<host>")}`);
  try {
    return await work();
  } finally {
    await result.lock.release();
  }
}

/** The files of the supervisor, from the checkout. The supervisor loads them only at its own start. */
export const SUPERVISOR_FILES = ["packages/runtime/src/supervise.ts", "packages/runtime/src/host.ts", "packages/runtime/src/standby.ts", "packages/runtime/src/hold.ts", "packages/runtime/src/webhook-relay-host.ts", "packages/runtime/src/webhook-relay.ts", "packages/runtime/src/exchange-http.ts", "packages/runtime/src/loop-notice.ts"] as const;

/** The name of the service package. Its version is a part of the supervisor too. */
export const SERVICE_PACKAGE = "@mark1russell7/service";

/** This function gives the SHA-256 of a text, or undefined for no text. */
export const textHash = (text: string | undefined): string | undefined => (text === undefined ? undefined : createHash("sha256").update(text).digest("hex"));

/**
 * This function gives the parts of the supervisor that differ between two slots: each file of `SUPERVISOR_FILES` and the
 * version of the service package. A part with no value in a slot counts as a change.
 */
export function supervisorChanges(live: Readonly<Record<string, string | undefined>>, next: Readonly<Record<string, string | undefined>>): readonly string[] {
  return [...SUPERVISOR_FILES, SERVICE_PACKAGE].filter((part) => live[part] === undefined || next[part] === undefined || live[part] !== next[part]);
}

/** The program of pnpm and its first arguments, or the reason that there is none. */
export type PnpmCall = { readonly program: string; readonly prefix: readonly string[] } | { readonly refused: string };

/**
 * This function gives the call of pnpm from the variable `PNPM`. A path that ends in `.cjs`, `.mjs` or `.js` starts with
 * Node. With no variable, the program is `pnpm`. On Windows the variable is necessary, because Node cannot start the
 * file `pnpm.cmd` with no shell.
 */
export function pnpmCall(env: Readonly<Record<string, string | undefined>>, node: string, platform: NodeJS.Platform = process.platform): PnpmCall {
  const value = env["PNPM"];
  if (value !== undefined && value !== "") return /\.[cm]?js$/u.test(value) ? { program: node, prefix: [value] } : { program: value, prefix: [] };
  if (platform === "win32") return { refused: "On Windows, give PNPM: the path of pnpm.cjs (or pnpm.exe). Node cannot start pnpm.cmd with no shell." };
  return { program: "pnpm", prefix: [] };
}

/** The part of the memory of the host for the programs of a stage next to a live runtime. Above it, the kernel takes their pages back. */
export const STAGE_MEMORY_SHARE = 0.25;

/** The weight of a stage for the processor, against the weight 100 of the runtime in the same slice. */
export const STAGE_CPU_WEIGHT = 10;

/**
 * This function gives the arguments of `systemd-run` that start a program of a stage in a scope of the user manager.
 * It also gives the program a low weight for the processor.
 *
 * - Next to a live runtime (no `free`), the scope caps the memory of the program at a share of the memory of the host.
 *   Thus a stage on a small host pays for its own memory with its own pages, and the live runtime keeps its pages.
 * - With the runtime down, `free` is the free memory of the host, and the cap is that memory less the reserve of the host.
 *   The cap is the share or more. On 2026-12-30 an install on a host of 768 MB stood at the cap of 192 MB for 6
 *   minutes, with most of the memory free. With a cap of 460 MB, a full install was approximately 1 minute.
 *
 * `totalMemory` is in bytes. `free` and `reserve` are in MiB, and the default reserve is `FOLD_HEAP_RESERVE`.
 */
export function stageScope(totalMemory: number, free?: FoldMemory, reserve: number = FOLD_HEAP_RESERVE): readonly string[] {
  const share = Math.floor(totalMemory * STAGE_MEMORY_SHARE);
  const high = Math.max(64 * 2 ** 20, share, free === undefined ? 0 : (free.available - reserve) * 2 ** 20);
  return ["--user", "--scope", "--quiet", "-p", `MemoryHigh=${high}`, "-p", `CPUWeight=${STAGE_CPU_WEIGHT}`];
}

/** This function gives the arguments of the install of a stage: the runtime and its packages, or each package for the local page. */
export function installArgs(page: boolean): readonly string[] {
  const scope = page ? [] : ["--prod", "--filter", "@mark1russell7/alerts-runtime..."];
  return ["install", "--frozen-lockfile", ...scope, "--prefer-offline", "--network-concurrency=2", "--child-concurrency=1", "--reporter=silent"];
}

/** The time limit of one step of a stage: 20 minutes. */
export const STEP_TIMEOUT_MS: number = 20 * 60_000;

/**
 * The time limit of one fold step: 60 minutes (AL-245). The runtime is stopped during the fold. A fold that stops at its
 * limit gives a start that folds the whole log again, thus a longer limit gives a shorter outage.
 */
export const FOLD_TIMEOUT_MS: number = 60 * 60_000;

/** The variable of the environment of a deploy that sets the heap limit of the fold in MiB (AL-245). */
export const FOLD_HEAP_VARIABLE = "ALERTS_FOLD_HEAP";

/** The lowest heap limit that a variable of a heap can give, in MiB. */
export const HEAP_FLOOR_MIB = 64;

/**
 * This function reads a heap limit in MiB from the value of the variable `variable` (AL-245, AL-274). No value gives
 * `undefined`. A value that is not a whole number of `HEAP_FLOOR_MIB` or more throws. The message names the variable.
 */
export function heapOf(variable: string, value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const heap = Number(value);
  if (!Number.isInteger(heap) || heap < HEAP_FLOOR_MIB) throw new Error(`The variable ${variable} is "${value}". Give a whole number of MiB, ${String(HEAP_FLOOR_MIB)} or more.`);
  return heap;
}

/**
 * This function reads the heap limit of the fold from the value of `FOLD_HEAP_VARIABLE` (AL-245). No value gives
 * `undefined`. A value that is not a whole number of 64 MiB or more throws, thus a typing error does not start a fold.
 */
export function foldHeapOf(value: string | undefined): number | undefined {
  return heapOf(FOLD_HEAP_VARIABLE, value);
}

/** This function gives the node flag of a heap limit in MiB, or no flag for no limit. */
export function heapFlags(heap: number | undefined): string[] {
  return heap === undefined ? [] : [`--max-old-space-size=${String(heap)}`];
}

/** This interface is one program of a stage: its arguments, and the variables that go over the environment of the stage. */
export interface StageStep {
  readonly program: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/**
 * This function gives the load step of a stage. The load runs `main.ts load` of the slot in the empty home `scratch`.
 * The variable `ALERTS_HOME` of the step goes over the live home of the environment. Thus no module of the new code writes to the live home.
 */
export function loadStep(runtime: string, scratch: string, node: string): StageStep {
  return { program: node, args: [join(runtime, "src", "main.ts"), "load"], env: { ALERTS_HOME: scratch } };
}

/** The file of a slot that holds `FOLD_VERSION` (AL-153). */
export const FOLD_FILE = "packages/runtime/src/start-snapshot.ts";

/** This function reads `FOLD_VERSION` from the text of `FOLD_FILE`. It gives undefined for no text or a text with no version. */
export function foldVersionOf(text: string | undefined): number | undefined {
  const match = text === undefined ? null : /^export const FOLD_VERSION = (\d+);$/m.exec(text);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/**
 * This function gives the line about the fold version from the live slot to the other slot. It gives undefined for the same
 * version. A new version makes the next start ignore the snapshot of the old fold. Then the fold of the whole log can take
 * longer than the ready window (AL-153).
 */
export function foldChange(live: number | undefined, next: number | undefined): string | undefined {
  if (live === next) return undefined;
  return [
    `The fold version changes from ${live === undefined ? "none" : String(live)} to ${next === undefined ? "none" : String(next)}.`,
    "If the new code does not upgrade the old snapshot, the next start folds the whole log.",
    "Stop the runtime, swap, start `deploy.ts fold`, and then start the runtime.",
  ].join(" ");
}

/**
 * This function gives the fold step: `main.ts fold <set>` of the live slot on the live home. The profile is the profile of
 * the supervised runtime, thus the fold has the configuration and the key of a start with that set (AL-169).
 */
export function foldStep(runtime: string, home: string, node: string, set: "files" | "good", heap?: number): StageStep {
  return { program: node, args: [...heapFlags(heap), join(runtime, "src", "main.ts"), "fold", set], env: { ALERTS_HOME: home, SERVICE_PROFILE: "daemon" } };
}

/** The memory in MiB that the fold leaves to the host, and a stage with the runtime down. */
export const FOLD_HEAP_RESERVE = 128;

/** The free memory of a host in MiB, for the heap limit of the fold (AL-175). */
export interface FoldMemory {
  /** The memory that the host gives with no swap: `MemAvailable` on Linux, the free memory on other hosts. */
  readonly available: number;
  /** The free swap. A host with no reading has 0. */
  readonly swap: number;
  /** The memory of the host with no swap: `MemTotal` on Linux (AL-245). A host with no reading has no value. */
  readonly total?: number;
}

/**
 * This function reads the free memory of a Linux host from the text of `/proc/meminfo` (AL-175). It gives `undefined` when
 * the text has no `MemAvailable` line. A text with no `SwapFree` line gives a swap of 0.
 */
export function memInfoOf(text: string): FoldMemory | undefined {
  const mib = (name: string): number | undefined => {
    const match = new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(text);
    return match?.[1] === undefined ? undefined : Math.floor(Number(match[1]) / 1024);
  };
  const available = mib("MemAvailable");
  const total = mib("MemTotal");
  return available === undefined ? undefined : { available, swap: mib("SwapFree") ?? 0, ...(total === undefined ? {} : { total }) };
}

/**
 * This function gives the heap limit of the fold in MiB, from the free memory and swap of the host (AL-175). It gives
 * `undefined` when the default limit of node is as large. The runtime is stopped during the fold, thus the fold can use
 * the free memory and swap, less `FOLD_HEAP_RESERVE`.
 *
 * - A heap limit below the need of the fold makes the garbage collector work with no end. On 2026-11-24 a small host
 *   with the default limit of 530 MB did not fold a log of 287 000 events in 12 min.
 * - A limit above the memory of the host moves the end of the heap into swap. That is slow, but the fold ends.
 * - The limit uses at most as much swap as the memory of the host (AL-245). On 2026-11-29 a heap of 2252 MiB on a small
 *   host put too much of the heap into swap. The fold did not end in 20 min. A heap of 1536 MiB folded on 11-24 and 11-26.
 */
export function foldHeapLimit(memory: FoldMemory, defaultLimit: number, reserve?: number): number | undefined {
  const swap = memory.total === undefined ? memory.swap : Math.min(memory.swap, memory.total);
  const limit = Math.floor(memory.available + swap - (reserve ?? FOLD_HEAP_RESERVE));
  if (limit > defaultLimit) return limit;
  // With a reserve of the host, the default limit of node can take the reserve. Thus the limit is explicit, but not below the floor (AL-255).
  return reserve === undefined ? undefined : Math.max(limit, FOLD_HEAP_FLOOR);
}

/** The variable of the environment of a deploy that sets the memory in MiB that the fold leaves to the host (AL-255). */
export const HOST_RESERVE_VARIABLE = "ALERTS_HOST_RESERVE";

/**
 * The lowest heap limit of a fold with a reserve of the host, in MiB (AL-255). A lower limit makes the garbage collector
 * work with no end. A fold at this floor can use some of the reserve.
 */
export const FOLD_HEAP_FLOOR = 512;

/**
 * This function reads the reserve of the host from the value of `HOST_RESERVE_VARIABLE` (AL-255). No value gives `undefined`:
 * then the fold leaves `FOLD_HEAP_RESERVE`. A value that is not a whole number of 0 MiB or more throws. Thus a typing
 * error stops the deploy before the stop of the runtime.
 *
 * - A shared computer can need a large reserve. On 2026-11-30 the disk of such a computer failed under heavy paging. This
 *   occurred below approximately 2 GB of free memory. The default heap limit of node there was more than the free memory.
 */
export function hostReserveOf(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const reserve = Number(value);
  if (!Number.isInteger(reserve) || reserve < 0) throw new Error(`The variable ${HOST_RESERVE_VARIABLE} is "${value}". Give a whole number of MiB, 0 or more.`);
  return reserve;
}

/** The memory in MiB that a stage needs next to the live runtime (AL-186). On a host with less, the deploy stops the runtime first. */
export const STAGE_MEMORY_FLOOR = 400;

/** This function tells if the deploy stops the runtime before the stage, because the host has too little free memory (AL-186). */
export const stopBeforeStage = (memory: FoldMemory): boolean => memory.available < STAGE_MEMORY_FLOOR;

/** The read of another copy in the status of the live runtime (AL-186). `readAt` is the time of the last read, or `null`. */
export interface CopyReadStatus {
  readonly copy: string;
  readonly readAt: number | null;
  /** The first read that told that the copy is not steady, or `null` (AL-204). A status of an older build gives `null`. */
  readonly unsteadySince: number | null;
  /** The end of the deploy mark of the copy on the clock of this host, or `null` (AL-208). A status of an older build gives `null`. */
  readonly deployUntil: number | null;
}

/**
 * This function reads the reads of the other copies from the answer of `GET /status` (AL-186). A status with no field
 * `copies` has no other copy. A bad answer gives `undefined`.
 */
export function copyReadsOf(value: unknown): readonly CopyReadStatus[] | undefined {
  if (!isRecord(value)) return undefined;
  const copies = value["copies"];
  if (copies === undefined) return [];
  if (!Array.isArray(copies)) return undefined;
  const reads: CopyReadStatus[] = [];
  for (const item of copies as unknown[]) {
    if (!isRecord(item) || typeof item["copy"] !== "string") return undefined;
    const readAt = item["readAt"];
    if (readAt !== null && typeof readAt !== "number") return undefined;
    const unsteadySince = item["unsteadySince"] ?? null;
    if (unsteadySince !== null && typeof unsteadySince !== "number") return undefined;
    const deployUntil = item["deployUntil"] ?? null;
    if (deployUntil !== null && typeof deployUntil !== "number") return undefined;
    reads.push({ copy: item["copy"], readAt, unsteadySince, deployUntil });
  }
  return reads;
}

/**
 * This function gives the reason that the deploy does not stop the live runtime, or `undefined` (AL-186). A stop is safe
 * when each other copy had a read in the last `maxAge`. Then another copy sends the alerts during the stop.
 *
 * - `"down"` is a runtime that does not answer. A stop of it removes no copy, thus the function gives `undefined`.
 * - A host with no other copy stops only with `alone`: no copy sends the alerts during the stop.
 * - Each other copy must be steady (AL-204). A copy that started a short time ago is not steady. Thus a deploy of the
 *   second copy waits until the first copy has its passes and its heartbeats again. One bad release then stops one copy only.
 * - No other copy can have a deploy mark that did not end (AL-208). A copy that stages is up and steady, but it stops soon.
 * - With `readAfter`, each other copy needs a read after that time (AL-208). The deploy gives the time of its own mark.
 *   Then two deploys that start at about the same time see the marks of each other, and both refuse.
 */
export function stopRefusal(copies: readonly CopyReadStatus[] | "down" | undefined, now: number, maxAge: number, alone: boolean, readAfter?: number): string | undefined {
  if (copies === "down") return undefined;
  if (copies === undefined) return "The status of the live runtime has no good list of the other copies. The deploy does not stop the runtime.";
  if (copies.length === 0) return alone ? undefined : "This runtime has no other copy, thus a stop leaves no copy up. Add `--alone` to accept the gap.";
  const old = copies.filter((read) => read.readAt === null || now - read.readAt > maxAge).map((read) => read.copy);
  if (old.length > 0) {
    return `The copies ${old.join(", ")} had no read in the last ${String(Math.round(maxAge / 1000))} s, thus a stop can leave no copy up. The deploy does not stop the runtime.`;
  }
  const unread = readAfter === undefined ? [] : copies.filter((read) => read.readAt === null || read.readAt <= readAfter).map((read) => read.copy);
  if (unread.length > 0) return `The copies ${unread.join(", ")} had no read after the deploy mark of this host. The deploy does not stop the runtime.`;
  const deploying = copies.filter((read) => read.deployUntil !== null && read.deployUntil > now).map((read) => read.copy);
  if (deploying.length > 0) return `The copies ${deploying.join(", ")} deploy at this time. The deploy does not stop the runtime. Deploy again after their deploy ends.`;
  const unsteady = copies.filter((read) => read.unsteadySince !== null).map((read) => read.copy);
  if (unsteady.length === 0) return undefined;
  return `The copies ${unsteady.join(", ")} are not steady: they started a short time ago. The deploy does not stop the runtime. Deploy again when they are steady.`;
}

/** The name of the deploy mark in the host folder (AL-208). The runtime tells the other copies the end of the mark. */
export const DEPLOY_MARK_FILE = "deploying.json";

/** The end of a deploy mark while a deploy command holds the deploy lock: 1 hour after the take of the lock (AL-208). */
export const DEPLOY_MARK_SPAN: number = 60 * 60_000;

/**
 * The end of a deploy mark after the release of the deploy lock: 2 minutes (AL-208). The mark thus also covers a restart after a
 * swap. After that time, the other copies have no read of a stopped copy in their `maxAge`, or a read that is not steady.
 */
export const DEPLOY_MARK_TAIL: number = 2 * 60_000;

/** The deploy mark of a host (AL-208): the take of the deploy lock and the end of the mark, in milliseconds since the epoch. */
export interface DeployMark {
  readonly since: number;
  readonly until: number;
}

/** This function gives the text of the file of a deploy mark. */
export const deployMarkText = (mark: DeployMark): string => `${JSON.stringify(mark)}\n`;

/** This function gives the end of the deploy mark of a file text, when it is after `now`. No file, a bad file or an old mark give `undefined`. */
export function deployMarkEnd(text: string | undefined, now: number): number | undefined {
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  const { since, until } = value;
  if (typeof since !== "number" || typeof until !== "number" || !Number.isFinite(since) || !Number.isFinite(until) || until < since) return undefined;
  return until > now ? until : undefined;
}

/** The arguments of `deploy.ts deploy` (AL-186): the commit, the build of the page, and the consent to a stop with no other copy. */
export interface DeployArgs {
  readonly commit: string;
  readonly page: boolean;
  readonly alone: boolean;
}

/** This function reads the arguments `<commit> [--page] [--alone]` of a deploy, or gives undefined for bad arguments. */
export function parseDeployArgs(args: readonly string[]): DeployArgs | undefined {
  const [commit, ...flags] = args;
  if (commit === undefined || !/^[0-9a-f]{7,40}$/u.test(commit)) return undefined;
  if (flags.some((flag) => flag !== "--page" && flag !== "--alone") || new Set(flags).size !== flags.length) return undefined;
  return { commit, page: flags.includes("--page"), alone: flags.includes("--alone") };
}

/** A step of the deploy after the stage (AL-186). `restart` is the restart of `install.ts`: the runtime stops and starts on the new code. */
export type DeployStep = "stop" | "swap" | "fold" | "start" | "restart";

/**
 * This function gives the steps of the deploy after the stage (AL-186). A fold needs a stopped runtime, because the fold
 * holds the lock of the home folder. With no fold, a running runtime takes the new code with one restart.
 */
export function stepsAfterStage(running: boolean, fold: boolean): readonly DeployStep[] {
  if (!running) return fold ? ["swap", "fold", "start"] : ["swap", "start"];
  return fold ? ["stop", "swap", "fold", "start"] : ["swap", "restart"];
}

/** This function tells if the steps take a running runtime down: a stop, or a restart for its start (AL-204). */
export const takesDown = (steps: readonly DeployStep[]): boolean => steps.includes("stop") || steps.includes("restart");

/**
 * This function gives the key step: `main.ts key` of a slot on the live home (AL-169). The step holds no lock and writes no
 * file, thus it runs next to the live runtime. The profile is the profile of the supervised runtime, as in `foldStep`.
 */
export function keyStep(runtime: string, home: string, node: string): StageStep {
  return { program: node, args: [join(runtime, "src", "main.ts"), "key"], env: { ALERTS_HOME: home, SERVICE_PROFILE: "daemon" } };
}

/** The context keys of the fold of the two sets of a start, from the mode key. The key of the good set is null with no good set. */
export interface StartKeys {
  readonly files: string;
  readonly good: string | null;
  /** The hash of each part of each key (AL-244). The code of a slot before AL-244 gives no parts. */
  readonly parts?: { readonly files: Readonly<Record<string, string>>; readonly good: Readonly<Record<string, string>> | null };
  /**
   * This field holds the snapshot upgrades of the code of the slot (AL-239). For each old version, it gives the event types
   * that only the new fold reads (`SNAPSHOT_UPGRADES`). The code of a slot before AL-239 gives no upgrades.
   */
  readonly upgrades?: Readonly<Record<string, readonly string[]>>;
  /**
   * This field holds the context key of the old fold of each upgrade with its own key parts, for each set (AL-306). The
   * code of a slot before AL-306 gives no old keys.
   */
  readonly old?: { readonly files: Readonly<Record<string, string>>; readonly good: Readonly<Record<string, string>> | null };
}

// A record of lists of strings, or undefined.
const upgradesOf = (value: unknown): Readonly<Record<string, readonly string[]>> | undefined =>
  isRecord(value) && Object.values(value).every((each) => Array.isArray(each) && each.every((type) => typeof type === "string"))
    ? (value as Record<string, readonly string[]>)
    : undefined;

// A record of strings, or undefined.
const partsOf = (value: unknown): Readonly<Record<string, string>> | undefined =>
  isRecord(value) && Object.values(value).every((each) => typeof each === "string") ? (value as Record<string, string>) : undefined;

/** This function reads the last line of the output of the mode key. An output of another form gives undefined. */
export function startKeysOf(stdout: string): StartKeys | undefined {
  const line = stdout.trim().split("\n").at(-1);
  if (line === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { files, good, parts, upgrades, old } = value as Record<string, unknown>;
  if (typeof files !== "string" || (good !== null && typeof good !== "string")) return undefined;
  const own = isRecord(parts) ? partsOf(parts["files"]) : undefined;
  const last = isRecord(parts) ? (parts["good"] === null ? null : partsOf(parts["good"])) : undefined;
  const known = upgradesOf(upgrades);
  const oldOwn = isRecord(old) ? partsOf(old["files"]) : undefined;
  const oldLast = isRecord(old) ? (old["good"] === null ? null : partsOf(old["good"])) : undefined;
  return {
    files,
    good,
    ...(own === undefined || last === undefined ? {} : { parts: { files: own, good: last } }),
    ...(known === undefined ? {} : { upgrades: known }),
    ...(oldOwn === undefined || oldLast === undefined ? {} : { old: { files: oldOwn, good: oldLast } }),
  };
}

// The fold version and the rest of a context key `<version>:<hash>`, or undefined for a key of another form.
const keyVersion = (key: string): { readonly version: string; readonly rest: string } | undefined => {
  const match = /^(\d+):(.+)$/u.exec(key);
  return match?.[1] === undefined || match[2] === undefined ? undefined : { version: match[1], rest: match[2] };
};

/**
 * This function gives the old fold version that the new code upgrades exactly, or undefined (AL-239). The keys of the two
 * slots must differ only in the fold version. The new code must upgrade a snapshot of the live version with no new event
 * type. An upgrade with new event types is exact only for a log with no such event, thus the stage still folds for it.
 * An upgrade with its own key parts gives the old key of each set (AL-306). Then that old key must be the live key.
 */
export function exactUpgrade(live: StartKeys, next: StartKeys): string | undefined {
  type KeySet = readonly [string | null, string | null, Readonly<Record<string, string>> | undefined];
  const sets: KeySet[] = [[live.files, next.files, next.old?.files], ...(next.good === null ? [] : [[live.good, next.good, next.old?.good ?? undefined] as KeySet])];
  const from = keyVersion(live.files)?.version;
  if (from === undefined || next.upgrades?.[from]?.length !== 0) return undefined;
  const same = sets.every(([before, after, old]) => {
    if (before === null || after === null) return false;
    const [was, will] = [keyVersion(before), keyVersion(after)];
    if (was === undefined || will === undefined || was.version !== from || will.version === from) return false;
    const oldKey = old?.[from];
    return oldKey === undefined ? was.rest === will.rest : oldKey === before;
  });
  return same ? from : undefined;
}

/**
 * This function gives the sources of the next slot that are new or changed, for each set (AL-306). The sources are not in
 * the snapshot key. A start folds the whole log when its snapshot has a fetch of such a source. The stage does not read the
 * snapshot, thus it takes each new or changed source as a fold. Then the fold reads the snapshot, and it is short when no
 * source with a fetch changes. A removed source keeps the snapshot.
 */
export function sourceChanges(live: StartKeys, next: StartKeys): string[] {
  if (live.parts === undefined || next.parts === undefined) return [];
  const pairs = [[live.parts.files, next.parts.files], ...(live.parts.good === null || next.parts.good === null ? [] : [[live.parts.good, next.parts.good]])] as const;
  const names = pairs.flatMap(([before, after]) => partChanges(before, after).filter((name) => /^the (new )?source /u.test(name)));
  return [...new Set(names)];
}

/**
 * This function tells if the next start can fold the whole log (AL-239). This occurs when a key changes with no exact
 * upgrade, or when a slot gave no key.
 */
export const keyFolds = (live: StartKeys | undefined, next: StartKeys | undefined): boolean =>
  live === undefined || next === undefined || ((live.files !== next.files || (next.good !== null && live.good !== next.good)) && exactUpgrade(live, next) === undefined) || sourceChanges(live, next).length > 0;

/**
 * This function gives the lines about the context keys of the fold from the live slot to the other slot (AL-169). A changed
 * key makes the next start fold the whole log. On a small host, that fold takes longer than the ready window. No change
 * gives no line. With no keys of the live slot, the line tells that the stage cannot compare. A new or changed source gives
 * lines of a fold with the same key (AL-306). Each set of lines of a fold has the text `deploy.ts fold`.
 */
export function keyChange(live: StartKeys | undefined, next: StartKeys | undefined): string[] {
  if (next === undefined) return ["The new code gave no key of the fold. Look at the output of `main.ts key` of the slot."];
  if (live === undefined) return ["The live code gave no key of the fold, thus the stage cannot tell if the next start folds the whole log."];
  const changed = [
    ...(live.files === next.files ? [] : ["the private files"]),
    ...(next.good === null || live.good === next.good ? [] : ["the last good set"]),
  ];
  const sources = sourceChanges(live, next);
  const upgraded = changed.length === 0 ? undefined : exactUpgrade(live, next);
  if (changed.length === 0 || upgraded !== undefined) {
    const to = keyVersion(next.files)?.version ?? "none";
    // This line has no text of the line of a changed key, thus a script that looks for that line does not fold.
    const upgrade = upgraded === undefined ? [] : [`The fold version goes from ${upgraded} to ${to}, and the new code upgrades each snapshot of version ${upgraded} exactly. The next start reads the old snapshot, thus no fold is necessary.`];
    if (sources.length === 0) return upgrade;
    // A new or changed source makes a snapshot with a fetch of that source invalid (AL-306). The second line is the line of a fold.
    const named = sources.length <= KEY_PARTS_NAMED ? sources : [...sources.slice(0, KEY_PARTS_NAMED), `and ${String(sources.length - KEY_PARTS_NAMED)} more`];
    return [
      ...upgrade,
      `The snapshot key stays, and the sources change: ${named.join(", ")}. A snapshot with a fetch of a new or changed source does not hold.`,
      "The next start can fold the whole log. On a small host, stop the runtime, swap, start `deploy.ts fold`, and then start the runtime.",
    ];
  }
  const named = live.parts === undefined || next.parts === undefined ? [] : namedChanges(live.parts, next.parts);
  return [
    `The snapshot key changes for ${changed.join(" and ")}: an expectation, the health options, the link policy, the retention or the fold version changes.`,
    ...(named.length === 0 ? [] : [`The parts that change: ${named.join(", ")}.`]),
    "The next start folds the whole log. On a small host, stop the runtime, swap, start `deploy.ts fold`, and then start the runtime.",
  ];
}

/** The most parts that the line of a key change names. The line gives the count of the others. */
export const KEY_PARTS_NAMED = 12;

// The names of the parts of each set that change, for each set with a changed key (AL-244).
function namedChanges(live: NonNullable<StartKeys["parts"]>, next: NonNullable<StartKeys["parts"]>): string[] {
  const all = [...partChanges(live.files, next.files), ...(live.good === null || next.good === null ? [] : partChanges(live.good, next.good))];
  const unique = [...new Set(all)];
  return unique.length <= KEY_PARTS_NAMED ? unique : [...unique.slice(0, KEY_PARTS_NAMED), `and ${String(unique.length - KEY_PARTS_NAMED)} more`];
}

/**
 * This function names each part of a context key that changes from `before` to `after` (AL-244). A part only in `after`
 * is new, a part only in `before` is removed, and a part with another hash changes.
 */
export function partChanges(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): string[] {
  const names: string[] = [];
  for (const [name, hash] of Object.entries(after)) {
    const old = before[name];
    if (old === undefined) names.push(`the new ${name}`);
    else if (old !== hash) names.push(name === "version" ? `the fold version (${old} to ${hash})` : `the ${name}`);
  }
  for (const name of Object.keys(before)) if (!(name in after)) names.push(`the removed ${name}`);
  return names;
}

/**
 * This function runs one program of a stage to its end. The variables of `env` go over the environment of this process.
 * A failure throws with the end of the output.
 */
export async function runStep(
  name: string,
  program: string,
  args: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string>> = {},
  timeout: number = STEP_TIMEOUT_MS,
): Promise<CommandResult> {
  const result = await runCommand(program, { args: [...args], cwd, env: { ...env }, timeout });
  if (!result.success) {
    const tail = `${result.stderr}\n${result.stdout}`.trim().split("\n").slice(-12).join("\n");
    throw new Error(`The step "${name}" failed with the code ${result.exitCode}${result.timedOut === true ? " (time-out)" : ""}.\n${tail}`);
  }
  return result;
}

/** The arguments of `deploy.ts files` (AL-220): the name of the private file, the file of its new text and the flag `--alone`. */
export interface FilesArgs {
  readonly name: string;
  readonly source: string;
  readonly alone: boolean;
}

// The private files that `deploy.ts files` writes: the configuration, the keys, the settings of the copy and each part.
const PRIVATE_NAMES = new Set(["config.json", "secrets.env", "copy.json"]);
const PART_NAME_FORM = /^parts\/[a-z0-9][a-z0-9-]*\.json$/u;

/** This function reads the arguments `<name> <source> [--alone]` of `deploy.ts files`, or gives undefined for bad arguments. */
export function parseFilesArgs(args: readonly string[]): FilesArgs | undefined {
  const [name, source, ...flags] = args;
  if (name === undefined || source === undefined || source === "" || source.startsWith("--")) return undefined;
  if (!PRIVATE_NAMES.has(name) && !PART_NAME_FORM.test(name)) return undefined;
  if (flags.some((flag) => flag !== "--alone") || flags.length > 1) return undefined;
  return { name, source, alone: flags.includes("--alone") };
}

/** This function reads the arguments `--held [--alone]` of `deploy.ts files` (AL-179), or gives undefined for other arguments. */
export function parseHeldArgs(args: readonly string[]): { readonly alone: boolean } | undefined {
  const [held, ...flags] = args;
  if (held !== "--held" || flags.length > 1 || flags.some((flag) => flag !== "--alone")) return undefined;
  return { alone: flags.length === 1 };
}

/** This function gives the path of a private file from its name in the home folder. The name is a name that `parseFilesArgs` accepts. */
export function privatePath(home: string, name: string): string {
  return join(home, ...name.split("/"));
}

/**
 * The outcome of the keys of the fold before and after the write of a private file (AL-220). `same` needs no fold. `fold`
 * needs a fold before the start, because the start reads no snapshot of the new key. `bad` puts the old text back.
 */
export type FilesOutcome = "same" | "fold" | "bad";

/**
 * This function compares the keys of the fold before and after the write of a private file (AL-220). New files that give no key
 * are bad. A new or changed source is not in the key, but it folds too (AL-306). With no key before the write, the write cannot tell, thus a fold comes before the start.
 */
export function filesOutcome(before: StartKeys | undefined, after: StartKeys | undefined): FilesOutcome {
  if (after === undefined) return "bad";
  if (before === undefined) return "fold";
  return before.files === after.files && before.good === after.good && sourceChanges(before, after).length === 0 ? "same" : "fold";
}
