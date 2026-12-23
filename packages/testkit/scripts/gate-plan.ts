/**
 * This script writes the timed gates that a change starts. The rules are in `src/gate-plan.ts`.
 *
 * Usage, in the job `changes` of `gates.yml` and `start-gate.yml`:
 *
 * - `node packages/testkit/scripts/gate-plan.ts <base>` compares the commit `base` with `HEAD`. It writes the output
 *   `gates` of the step, and a table with the reason of each gate. With no `base`, each gate starts.
 * - `node packages/testkit/scripts/gate-plan.ts --list` writes the inputs of each gate.
 *
 * On a pull request, the script reads the rules of the base branch. When the branch has a merge queue, the queue starts the
 * gates of the ruleset on the merge result, and the pull request starts only the gates of `NOT_REQUIRED`. When the read
 * fails, the pull request starts each gate as before.
 *
 * The variable `GATES` names the gates that the event can start. The variable `LOCK_READER` names the file of
 * `@mark1russell7/package-id/lockfile`.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GATES, hasMergeQueue, inputsOf, inputsOfEach, LOCK, lockReason, manifestChanges, NOT_REQUIRED, onlyPlanPins, planOf, type LockReader } from "../src/gate-plan.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The workflows of the gates. */
const WORKFLOWS: ReadonlySet<string> = new Set(GATES.map(({ workflow }) => workflow));

/** A call of `git` with its arguments. It gives the text of the answer. */
export type Git = (...args: readonly string[]) => string;

const git: Git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "pipe"] });

/** This function gives a file at a commit, or undefined when the commit does not have it. */
function showOf(call: Git, commit: string, file: string): string | undefined {
  try {
    return call("show", `${commit}:${file}`);
  } catch {
    return undefined;
  }
}

/** This function gives the changed paths that can start a gate. It leaves out a workflow with only new pins of the plan, and a manifest that gives the same files. */
export function changedPaths(call: Git, base: string, head: string): readonly string[] {
  return call("diff", "--name-only", "--no-renames", base, head)
    .split("\n")
    .filter((path) => path !== "")
    .filter((path) => !WORKFLOWS.has(path) || !onlyPlanPins(call("diff", "--unified=0", base, head, "--", path)))
    .filter((path) => !/^packages\/[\w-]+\/package\.json$/.test(path) || manifestChanges(showOf(call, base, path), showOf(call, head, path)));
}

/** This function gives the plan between two commits, for the gates that `only` names. */
export function planBetween(call: Git, root: string, base: string, head: string, reader: LockReader | undefined, only?: readonly string[]): ReadonlyMap<string, string | undefined> {
  const gates = GATES.filter(({ id }) => only === undefined || only.includes(id));
  if (base === "") return new Map(gates.map(({ id }) => [id, "the run has no base commit"]));
  return planOf(inputsOfEach(root, gates), changedPaths(call, base, head), (npm) => lockReason(reader, call("show", `${base}:${LOCK}`), call("show", `${head}:${LOCK}`), npm), gates);
}

/** A call of `gh api` with its path. It gives the text of the answer. */
export type Api = (path: string) => string;

const ghApi: Api = (path) => execFileSync("gh", ["api", path], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** This function gives the gates that wait for the merge queue, from the event and the rules of the base branch. */
export function queuedGates(env: Readonly<Record<string, string | undefined>>, api: Api): readonly string[] {
  const { GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: repo = "", GITHUB_BASE_REF: branch = "" } = env;
  if (event !== "pull_request") return [];
  try {
    if (!hasMergeQueue(JSON.parse(api(`repos/${repo}/rules/branches/${encodeURIComponent(branch)}?per_page=100`)))) return [];
  } catch {
    process.stdout.write("::warning::The read of the rules of the branch failed. The pull request starts its gates.\n");
    return [];
  }
  return GATES.map(({ id }) => id).filter((id) => !NOT_REQUIRED.includes(id));
}

/** This function starts the script. */
async function main(args: readonly string[], env: Readonly<Record<string, string | undefined>>): Promise<void> {
  if (args.includes("--list")) {
    for (const gate of GATES) process.stdout.write(`${[gate.id, ...inputsOf(ROOT, gate).files.map((file) => `  ${file}`)].join("\n")}\n`);
    return;
  }
  const file = env["LOCK_READER"];
  const reader = file !== undefined && existsSync(file) ? ((await import(pathToFileURL(file).href)) as LockReader) : undefined;
  const queued = queuedGates(env, ghApi);
  const own = (env["GATES"]?.split(" ") ?? GATES.map(({ id }) => id)).filter((id) => !queued.includes(id));
  if (queued.length > 0) process.stdout.write("The merge queue starts the gates of the ruleset on the merge result.\n");
  const plan = [...planBetween(git, ROOT, args[0] ?? "", args[1] ?? "HEAD", reader, own)];
  const table = ["| Gate | Starts | Reason |", "| --- | --- | --- |", ...plan.map(([id, reason]) => `| ${id} | ${reason === undefined ? "no" : "yes"} | ${reason ?? "No input changed."} |`)].join("\n");
  process.stdout.write(`${table}\n`);
  if (env["GITHUB_STEP_SUMMARY"]) appendFileSync(env["GITHUB_STEP_SUMMARY"], `${table}\n`);
  if (env["GITHUB_OUTPUT"]) appendFileSync(env["GITHUB_OUTPUT"], `gates=${plan.flatMap(([id, reason]) => (reason === undefined ? [] : [id])).join(" ")}\n`);
}

if (import.meta.main) await main(process.argv.slice(2), process.env);
