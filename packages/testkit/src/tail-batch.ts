/**
 * The plan of a run of the start gate workflow on `main`, and the halving of a red batch.
 *
 * The tail gate takes 5 runners for approximately 25 minutes. Thus it does not run on each pull request. A push to
 * `main` starts it for the commits since the last run that measured the tail: a batch. The batch starts only when that
 * run started `BATCH_EVERY` ago or more, or when the batch has a release. A push that starts no batch waits for the
 * next push or for the night run.
 *
 * A red batch names no commit. The halving measures the middle commit of the window in a new run, and it halves the
 * window until one commit stays. A window has the merges of `main` only: the first parents.
 *
 * GitHub drops and delays the time of the night run. Then a tool or a person starts the workflow on `main`. That run is
 * a night run too: it takes the same bases. When the late night run comes after it, the late run measures nothing.
 *
 * A push needs no time table and no person. When a day has no night run `NIGHT_GRACE` after its night time, the next push
 * to `main` is the night run of that day. A day with no push has no new commit to measure.
 *
 * This file has no import: the workflow starts it with no install. The calls of GitHub are in `scripts/tail-batch.ts`.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The least time between the starts of two batches. */
export const BATCH_EVERY: number = 2 * HOUR;

/** The time of day of the night run in UTC. The test of the workflow holds it equal to the `cron` line. */
export const NIGHT_AT: { readonly hour: number; readonly minute: number } = { hour: 7, minute: 35 };

/**
 * The time that a push gives the night run to start. GitHub starts a late time table within approximately 2 hours, or not
 * at all. After this time, a push is the night run.
 */
export const NIGHT_GRACE: number = 2 * HOUR;

/** The file that each release changes. */
export const RELEASE_FILE = "packages/core/CHANGELOG.md";

/** GitHub gives at most this count of files of a comparison. A full list is not a proof that a file did not change. */
export const FILES_MAX = 300;

/** The start of the title of a halving run. Such a run measures a commit that is not the head of its run. */
export const HALVE_TITLE = "Start gate: halve at";

/** The result of the tail gate in a run: `none` when the run did not measure the tail. */
export type TailResult = "success" | "failure" | "none";

/** One run of the workflow on `main`. */
export interface MainRun {
  readonly id: string;
  readonly event: string;
  readonly status: string;
  readonly conclusion: string;
  readonly created: number;
  readonly sha: string;
  readonly title: string;
}

/** One commit of a comparison, with its first parent. */
export interface WindowCommit {
  readonly sha: string;
  readonly parent: string;
  readonly subject: string;
}

/** The commits and the files between two commits. */
export interface Window {
  readonly commits: readonly WindowCommit[];
  readonly files: readonly string[];
}

/** The plan of a run. `start` is the start gate and `tail` is the tail gate. */
export interface Plan {
  readonly start: boolean;
  readonly tail: boolean;
  /** A night run takes the fixed base for the start gate. */
  readonly night: boolean;
  /** The base of the tail gate. Empty is the commit of the limits. */
  readonly base: string;
  /** The window that a red run halves: from `good` (not in it) to `bad` (in it). Empty is no halving. */
  readonly good: string;
  readonly bad: string;
  readonly accept: boolean;
  readonly reason: string;
}

const NOTHING: Plan = { start: false, tail: false, night: false, base: "", good: "", bad: "", accept: false, reason: "" };

/** This function gives the plan of a merge group. The step `changes` selects its start gate, thus the plan has only the accept. */
export const planGroup = (accept: boolean): Plan => ({
  ...NOTHING,
  accept,
  reason: accept ? "A pull request of the merge group has the label that accepts a change of the start." : "No pull request of the merge group accepts a change of the start.",
});

/** This function tells if a text is a full commit id. */
export const isSha = (text: string): boolean => /^[0-9a-f]{40}$/.test(text);

/** This function tells if a run measured, or measures, the head of `main` and not a middle commit of a window. */
const ofHead = (run: MainRun): boolean => !run.title.startsWith(HALVE_TITLE);

const newestFirst = (runs: readonly MainRun[]): readonly MainRun[] => [...runs].filter(ofHead).sort((a, b) => b.created - a.created);

/** This function gives the newest time of the night run that is not after `now`. */
export function nightSlot(now: number): number {
  const date = new Date(now);
  const today = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), NIGHT_AT.hour, NIGHT_AT.minute);
  return today <= now ? today : today - 24 * HOUR;
}

/** The facts that the plan of a night run and of a batch read. `runs` does not have the run of the plan. */
export interface MainFacts {
  readonly now: number;
  readonly runs: readonly MainRun[];
  readonly tailOf: (run: MainRun) => TailResult;
  /** This function tells if a run has a job of the start gate that is not skipped. A push has one only as a night run. */
  readonly startOf: (run: MainRun) => boolean;
}

/**
 * This function finds the newest night run that passes a test. It tests the runs of the time table and of a dispatch first,
 * because a push needs a read of its jobs. It reads only the pushes after the run that it found.
 */
function findNight(facts: MainFacts, runs: readonly MainRun[], test: (run: MainRun) => boolean): MainRun | undefined {
  const own = runs.find((run) => (run.event === "schedule" || run.event === "workflow_dispatch") && test(run));
  return runs.find((run) => run.event === "push" && run.created > (own?.created ?? -Infinity) && facts.startOf(run) && test(run)) ?? own;
}

/** This function gives the plan of a night run: the two gates. The base of the tail gate is the head of the last green night. */
function nightPlan(facts: MainFacts, runs: readonly MainRun[], why = ""): Plan {
  const green = findNight(facts, runs, (run) => run.status === "completed" && facts.tailOf(run) === "success");
  const base = green === undefined ? "No green night run: the base is the commit of the limits." : `The base is the head of the green night run ${green.id}.`;
  return { ...NOTHING, start: true, tail: true, night: true, base: green?.sha ?? "", reason: `${why}${base}` };
}

/**
 * This function plans a night run. The base of the tail gate is the head of the last night run with a green tail.
 * A run of the time table measures nothing when a different night run since the last night time passed or still runs.
 */
export function planNight(event: "schedule" | "workflow_dispatch", facts: MainFacts): Plan {
  const runs = newestFirst(facts.runs);
  if (event === "schedule") {
    const slot = nightSlot(facts.now);
    const done = findNight(facts, runs, (run) => run.created >= slot && (run.status !== "completed" || (run.conclusion === "success" && facts.tailOf(run) === "success")));
    if (done !== undefined) return { ...NOTHING, reason: `The run ${done.id} is the night run of this day.` };
  }
  return nightPlan(facts, runs);
}

/** The facts that only a batch reads. */
export interface PushFacts extends MainFacts {
  readonly head: string;
  /** The files that the tail gate measures. */
  readonly paths: readonly string[];
  readonly windowOf: (base: string, head: string) => Window;
  /** This function tells if a merged pull request of the window has the label that accepts a change of the start. */
  readonly accepted: (merges: readonly WindowCommit[]) => boolean;
}

/**
 * This function tells if the time table left out the night run of this day. It gives a run `NIGHT_GRACE` to start. A red
 * night is a night run too, thus a push does not measure it again. A night that a person cancelled measured nothing.
 */
function nightIsMissing(facts: MainFacts, runs: readonly MainRun[]): boolean {
  const slot = nightSlot(facts.now);
  if (facts.now - slot < NIGHT_GRACE) return false;
  return findNight(facts, runs, (run) => run.created >= slot && (run.status !== "completed" || facts.tailOf(run) !== "none")) === undefined;
}

/** This function plans the run of a push to `main`: the night run that the time table left out, a batch, or nothing. */
export function planPush(facts: PushFacts): Plan {
  const runs = newestFirst(facts.runs);
  const running = runs.find((run) => run.event !== "push" && run.status !== "completed" && facts.now - run.created < BATCH_EVERY);
  if (running !== undefined) return { ...NOTHING, reason: `The run ${running.id} measures main now.` };
  if (nightIsMissing(facts, runs)) return nightPlan(facts, runs, "The time table started no night run: this push is the night run. ");
  const last = runs.find((run) => run.status === "completed" && facts.tailOf(run) !== "none");
  if (last === undefined) return { ...NOTHING, tail: true, reason: "No run measured the tail: the base is the commit of the limits." };
  const { commits, files } = facts.windowOf(last.sha, facts.head);
  if (files.length < FILES_MAX && !files.some((file) => facts.paths.includes(file))) return { ...NOTHING, reason: `No file of the tail gate changed since the run ${last.id}.` };
  const minutes = Math.floor((facts.now - last.created) / MINUTE);
  const release = files.includes(RELEASE_FILE);
  if (facts.now - last.created < BATCH_EVERY && !release) return { ...NOTHING, reason: `The last run of the tail gate started ${String(minutes)} minutes ago: the next push or the night run measures this push.` };
  const merges = firstParents(commits, last.sha, facts.head);
  return {
    ...NOTHING,
    tail: true,
    base: last.sha,
    good: last.sha,
    bad: facts.head,
    accept: facts.accepted(merges),
    reason: `A batch of ${String(merges.length)} merges since the run ${last.id}${release ? ", with a release" : ""}.`,
  };
}

/** The inputs of a run that a person or the halving starts for one commit. */
export interface CommitInputs {
  readonly commit: string;
  readonly good: string;
  readonly bad: string;
}

/** This function plans the run of one commit. With a window, a halving follows. A bad commit id is an error. */
export function planCommit({ commit, good, bad }: CommitInputs): Plan {
  if (!isSha(commit)) throw new RangeError("The input commit is not a full commit id.");
  if (good === "" && bad === "") return { ...NOTHING, tail: true, reason: "The tail gate of one commit." };
  if (!isSha(good) || !isSha(bad)) throw new RangeError("Give the two inputs good and bad as full commit ids, or none of them.");
  return { ...NOTHING, tail: true, base: good, good, bad, reason: "The tail gate of the middle commit of a red window." };
}

/** This function plans a run of a branch that is not `main`: both gates, with the commit of the limits as the base. */
export function planBranch(): Plan {
  return { ...NOTHING, start: true, tail: true, reason: "A run of a branch: the base is the commit of the limits." };
}

/**
 * This function gives the merges of a window from the oldest to the newest: the first parents of `bad`, down to `good`.
 * A list of commits that does not reach `good` is an error, because a halving of a part of the window names a wrong commit.
 */
export function firstParents(commits: readonly WindowCommit[], good: string, bad: string): readonly WindowCommit[] {
  const byId = new Map(commits.map((commit) => [commit.sha, commit]));
  const chain: WindowCommit[] = [];
  for (let at = bad; at !== good; ) {
    const commit = byId.get(at);
    if (commit === undefined) throw new RangeError(`The commits do not reach from ${bad} to ${good}.`);
    chain.unshift(commit);
    at = commit.parent;
  }
  return chain;
}

/** The next step of a halving: one named commit, or one more run. */
export type Halving = { readonly named: WindowCommit } | { readonly next: CommitInputs; readonly left: number };

/**
 * This function halves a window after the result of the tail gate at `commit`. A pass moves `good` to the commit, and a
 * failure moves `bad` to it. A window of one merge names that merge.
 */
export function halve(result: "success" | "failure", at: CommitInputs, commits: readonly WindowCommit[]): Halving {
  const good = result === "success" ? at.commit : at.good;
  const bad = result === "failure" ? at.commit : at.bad;
  const chain = firstParents(commits, good, bad);
  const [first] = chain;
  if (first === undefined) throw new RangeError("The window has no commit.");
  if (chain.length === 1) return { named: first };
  const middle = chain[Math.floor((chain.length - 1) / 2)] ?? first;
  return { next: { commit: middle.sha, good, bad }, left: chain.length };
}
