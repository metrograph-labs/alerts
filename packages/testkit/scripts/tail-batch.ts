/**
 * This script plans a run of the start gate workflow on `main` and halves a red batch of the tail gate.
 * The rules are in `src/tail-batch.ts`. This file has the calls of GitHub, through the `gh` command of the runner.
 *
 * Usage, in `.github/workflows/start-gate.yml`:
 *
 * - `node packages/testkit/scripts/tail-batch.ts plan` writes the plan to the outputs of the step.
 * - `node packages/testkit/scripts/tail-batch.ts halve` starts the run of the next middle commit, or names the commit.
 *   A named commit fails the job, thus the run is red and its summary has the name.
 *
 * The inputs are environment variables, because the text of an input is not a part of a command.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { firstParents, halve, planBranch, planCommit, planGroup, planNight, planPush, type MainRun, type Plan, type TailResult, type Window, type WindowCommit } from "../src/tail-batch.ts";

const DAY = 24 * 3_600_000;

/** The days of runs that the plan reads. An older green night is not a base. */
const RUN_DAYS = 7;

/** The label of a pull request that changes the start on purpose. */
const ACCEPT_LABEL = "start-change";

/** A call of `gh api` with its arguments. It gives the text of the answer. */
export type Api = (...args: readonly string[]) => string;

const ghApi: Api = (...args) => execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

const rowsOf = (text: string): readonly (readonly string[])[] => text.split("\n").filter((line) => line !== "").map((line) => line.split("\t"));

/** This function reads the runs of the workflow on `main` of the last days, without the run `self`. */
export function readRuns(api: Api, repo: string, self: string, now: number): readonly MainRun[] {
  const since = new Date(now - RUN_DAYS * DAY).toISOString();
  const text = api("-X", "GET", "--paginate", `repos/${repo}/actions/workflows/start-gate.yml/runs`, "-f", "branch=main", "-f", `created=>=${since}`, "-f", "per_page=100",
    "--jq", '.workflow_runs[] | select(.event != "pull_request") | [.id, .event, .status, (.conclusion // ""), .created_at, .head_sha, .display_title] | @tsv');
  return rowsOf(text)
    .map(([id = "", event = "", status = "", conclusion = "", created = "", sha = "", title = ""]) => ({ id, event, status, conclusion, created: Date.parse(created), sha, title }))
    .filter((run) => run.id !== self);
}

/** The facts of the jobs of a run: the result of the tail gate, and if the run has a job of the start gate. */
export interface RunJobs {
  readonly tail: TailResult;
  readonly start: boolean;
}

/** This function reads the jobs of a run. A skipped job of the start gate has the name `start-gate`, and a job that runs has a longer name. */
export function readJobs(api: Api, repo: string, run: string): RunJobs {
  const rows = rowsOf(api("--paginate", `repos/${repo}/actions/runs/${run}/jobs?per_page=100`, "--jq", '.jobs[] | [.name, (.conclusion // "")] | @tsv'));
  const tail = rows.find(([name]) => name === "start-gate-tail / gate")?.[1];
  return { tail: tail === "success" || tail === "failure" ? tail : "none", start: rows.some(([name = "", result]) => name.startsWith("start-gate / ") && result !== "skipped") };
}

/** This function reads the commits and the files between two commits. A moved file gives its old name too. */
export function readWindow(api: Api, repo: string, base: string, head: string): Window {
  const text = api("--paginate", `repos/${repo}/compare/${base}...${head}?per_page=100`,
    "--jq", '(.commits[] | ["commit", .sha, (.parents[0].sha // ""), (.commit.message | split("\\n")[0])]), (.files[]? | ["file", .filename, (.previous_filename // "")]) | @tsv');
  const commits: WindowCommit[] = [];
  const files: string[] = [];
  for (const [kind, first = "", second = "", third = ""] of rowsOf(text)) {
    if (kind === "commit") commits.push({ sha: first, parent: second, subject: third });
    else files.push(first, ...(second === "" ? [] : [second]));
  }
  return { commits, files };
}

/** This function gives the number of the pull request in the subject of a merge or of a squash. */
export function pullOf(subject: string): string | undefined {
  return (/^Merge pull request #(\d+) /.exec(subject) ?? /\(#(\d+)\)$/.exec(subject))?.[1];
}

/** This function tells if a merge of the window has the label that accepts a change of the start. */
export function readAccepted(api: Api, repo: string, merges: readonly WindowCommit[]): boolean {
  return merges.some(({ subject }) => {
    const pull = pullOf(subject);
    return pull !== undefined && rowsOf(api(`repos/${repo}/issues/${pull}/labels`, "--jq", ".[].name")).some(([name]) => name === ACCEPT_LABEL);
  });
}

/** The print of a line to the log of the job. A line that starts with `::` is a command of the runner, thus a test gives its own print. */
export type Print = (text: string) => void;

/** The environment of the script. */
export type Env = Readonly<Record<string, string | undefined>>;

const need = (env: Env, name: string): string => {
  const value = env[name];
  if (value === undefined || value === "") throw new RangeError(`The variable ${name} is empty.`);
  return value;
};

/** This function plans the run of the environment. */
export function planRun(env: Env, api: Api, now: number): Plan {
  const event = need(env, "GITHUB_EVENT_NAME");
  const repo = need(env, "GITHUB_REPOSITORY");
  const commit = env["COMMIT"] ?? "";
  if (event === "workflow_dispatch" && commit !== "") return planCommit({ commit, good: env["GOOD"] ?? "", bad: env["BAD"] ?? "" });
  if (event === "merge_group") {
    const [base, head] = [need(env, "GROUP_BASE"), need(env, "GITHUB_SHA")];
    return planGroup(readAccepted(api, repo, firstParents(readWindow(api, repo, base, head).commits, base, head)));
  }
  if (need(env, "GITHUB_REF") !== "refs/heads/main") return planBranch();
  const known = new Map<string, RunJobs>();
  const jobsOf = (run: MainRun): RunJobs => {
    const jobs = known.get(run.id) ?? readJobs(api, repo, run.id);
    known.set(run.id, jobs);
    return jobs;
  };
  const facts = { now, runs: readRuns(api, repo, need(env, "GITHUB_RUN_ID"), now), tailOf: (run: MainRun) => jobsOf(run).tail, startOf: (run: MainRun) => jobsOf(run).start };
  if (event === "schedule" || event === "workflow_dispatch") return planNight(event, facts);
  if (event !== "push") throw new RangeError(`The event ${event} has no plan.`);
  return planPush({
    ...facts,
    head: need(env, "GITHUB_SHA"),
    paths: need(env, "TAIL_PATHS").split("\n").map((line) => line.trim()).filter((line) => line !== ""),
    windowOf: (base, head) => readWindow(api, repo, base, head),
    accepted: (commits) => readAccepted(api, repo, commits),
  });
}

/**
 * This function plans the run, and a failed read does not stop a night run: it measures with the commit of the limits.
 * A failed read stops a batch with an error, because the next push plans the same commits again.
 */
function planOrNight(env: Env, api: Api, now: number, print: Print): Plan {
  try {
    return planRun(env, api, now);
  } catch (error) {
    const night = env["GITHUB_EVENT_NAME"] === "schedule" || (env["GITHUB_EVENT_NAME"] === "workflow_dispatch" && (env["COMMIT"] ?? "") === "");
    if (!night) throw error;
    print("::warning title=Night run::The read of the last runs failed. The base of the tail gate is the commit of the limits.\n");
    return planNight("workflow_dispatch", { now, runs: [], tailOf: () => "none", startOf: () => false });
  }
}

/** This function does one step of the halving. It gives the text of the step, and `named` when one commit is left. */
export function halveRun(env: Env, api: Api): { readonly named: boolean; readonly text: string } {
  const repo = need(env, "GITHUB_REPOSITORY");
  const result = need(env, "RESULT");
  if (result !== "success" && result !== "failure") throw new RangeError(`The result ${result} of the tail gate halves no window.`);
  const at = { commit: need(env, "COMMIT"), good: need(env, "GOOD"), bad: need(env, "BAD") };
  const step = halve(result, at, readWindow(api, repo, at.good, at.bad).commits);
  if ("named" in step) return { named: true, text: `The tail gate is red since the commit ${step.named.sha}: ${step.named.subject}` };
  const { commit, good, bad } = step.next;
  api("-X", "POST", `repos/${repo}/actions/workflows/start-gate.yml/dispatches`, "-f", "ref=main", "-f", `inputs[commit]=${commit}`, "-f", `inputs[good]=${good}`, "-f", `inputs[bad]=${bad}`);
  return { named: false, text: `The red window has ${String(step.left)} merges. A new run measures the middle commit ${commit}.` };
}

const append = (file: string | undefined, text: string): void => {
  if (file !== undefined && file !== "") appendFileSync(file, `${text}\n`);
};

/** This function starts the script. It gives the exit code. */
export function main(mode: string | undefined, env: Env, api: Api = ghApi, now: number = Date.now(), print: Print = (text) => process.stdout.write(text)): number {
  if (mode === "plan") {
    const { reason, ...values } = planOrNight(env, api, now, print);
    append(env["GITHUB_OUTPUT"], Object.entries(values).map(([name, value]) => `${name}=${String(value)}`).join("\n"));
    append(env["GITHUB_STEP_SUMMARY"], reason);
    print(`${reason}\n`);
    return 0;
  }
  if (mode === "halve") {
    const { named, text } = halveRun(env, api);
    append(env["GITHUB_STEP_SUMMARY"], text);
    print(named ? `::error title=Tail gate::${text}\n` : `${text}\n`);
    return named ? 1 : 0;
  }
  process.stderr.write("Give the mode plan or halve.\n");
  return 2;
}

if (import.meta.main) process.exitCode = main(process.argv[2], process.env);
