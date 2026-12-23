/**
 * This script writes the timed gates that a change starts. The rules are in `src/gate-plan.ts`.
 *
 * Usage, in the job `changes` of `gates.yml` and `start-gate.yml`:
 *
 * - `node packages/testkit/scripts/gate-plan.ts <base>` compares the commit `base` with `HEAD`. It writes the output
 *   `gates` of the step, and a table with the reason of each gate. With no `base`, each gate starts.
 * - `node packages/testkit/scripts/gate-plan.ts --list` writes the inputs of each gate.
 *
 * The variable `GATES` names the gates that the event can start. The variable `LOCK_READER` names the file of
 * `@mark1russell7/package-id/lockfile`.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GATES, inputsOf, inputsOfEach, LOCK, lockReason, manifestChanges, onlyPlanPins, planOf, type LockReader } from "../src/gate-plan.ts";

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

/** This function starts the script. */
async function main(args: readonly string[], env: Readonly<Record<string, string | undefined>>): Promise<void> {
  if (args.includes("--list")) {
    for (const gate of GATES) process.stdout.write(`${[gate.id, ...inputsOf(ROOT, gate).files.map((file) => `  ${file}`)].join("\n")}\n`);
    return;
  }
  const file = env["LOCK_READER"];
  const reader = file !== undefined && existsSync(file) ? ((await import(pathToFileURL(file).href)) as LockReader) : undefined;
  const plan = [...planBetween(git, ROOT, args[0] ?? "", args[1] ?? "HEAD", reader, env["GATES"]?.split(" "))];
  const table = ["| Gate | Starts | Reason |", "| --- | --- | --- |", ...plan.map(([id, reason]) => `| ${id} | ${reason === undefined ? "no" : "yes"} | ${reason ?? "No input changed."} |`)].join("\n");
  process.stdout.write(`${table}\n`);
  if (env["GITHUB_STEP_SUMMARY"]) appendFileSync(env["GITHUB_STEP_SUMMARY"], `${table}\n`);
  if (env["GITHUB_OUTPUT"]) appendFileSync(env["GITHUB_OUTPUT"], `gates=${plan.flatMap(([id, reason]) => (reason === undefined ? [] : [id])).join(" ")}\n`);
}

if (import.meta.main) await main(process.argv.slice(2), process.env);
