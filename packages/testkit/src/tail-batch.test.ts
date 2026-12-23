/** The plan of a run of the start gate on `main`, and the halving of a red batch. */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { main, pullOf, readJobs, type Api, type Env } from "../scripts/tail-batch.ts";
import { BATCH_EVERY, FILES_MAX, firstParents, halve, HALVE_TITLE, NIGHT_GRACE, nightSlot, planCommit, planNight, planPush, RELEASE_FILE, type CommitInputs, type MainRun, type PushFacts, type TailResult, type WindowCommit } from "./tail-batch.ts";

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 21, 17, 0);
const STATE = "packages/runtime/src/state.ts";

const sha = (index: number): string => index.toString(16).padStart(40, "0");
const run = (id: string, over: Partial<MainRun> = {}): MainRun => ({ id, event: "push", status: "completed", conclusion: "success", created: NOW - 5 * HOUR, sha: sha(1), title: "Start gate", ...over });
const tails = (results: Readonly<Record<string, TailResult>>) => (each: MainRun): TailResult => results[each.id] ?? "none";
/** This function gives a line of merges from `from` (not in it) to `to`, each with one commit of a branch between. */
const line = (from: number, to: number): readonly WindowCommit[] =>
  Array.from({ length: to - from }, (_, index) => from + index + 1).flatMap((at) => [
    { sha: sha(1000 + at), parent: sha(at - 1), subject: "a commit of a branch" },
    { sha: sha(at), parent: sha(at - 1), subject: `Merge pull request #${String(at)} from owner/branch` },
  ]);

/** The green night run of the day of `NOW`. */
const NIGHT = run("night", { event: "schedule", created: Date.UTC(2026, 11, 21, 7, 35), sha: sha(0) });

const push = ({ runs = [run("last")], tailOf = tails({ last: "success" }), ...over }: Partial<PushFacts> = {}): PushFacts => ({
  now: NOW,
  head: sha(4),
  runs: [...runs, NIGHT],
  tailOf: (each) => (each === NIGHT ? "success" : tailOf(each)),
  startOf: () => false,
  paths: [STATE],
  windowOf: () => ({ commits: line(1, 4), files: [STATE] }),
  accepted: () => false,
  ...over,
});

describe("the plan of a push to main", () => {
  it("starts only the tail gate, from the last commit that a run measured", () => {
    expect(planPush(push())).toEqual({ start: false, tail: true, night: false, base: sha(1), good: sha(1), bad: sha(4), accept: false, reason: "A batch of 3 merges since the run last." });
  });

  it("waits when the last run of the tail gate started less than 2 hours ago, and not one moment more", () => {
    const at = (created: number) => planPush(push({ runs: [run("last", { created })] })).tail;
    expect(at(NOW - BATCH_EVERY + 1)).toBe(false);
    expect(at(NOW - BATCH_EVERY)).toBe(true);
  });

  it("does not wait for a release", () => {
    const facts = push({ runs: [run("last", { created: NOW - 1 })], windowOf: () => ({ commits: line(1, 4), files: [STATE, RELEASE_FILE] }) });
    expect(planPush(facts)).toMatchObject({ tail: true, reason: "A batch of 3 merges since the run last, with a release." });
  });

  it("does not take a push that measured nothing as the last run, thus its commits stay in the window", () => {
    const runs = [run("skipped", { created: NOW - 1, sha: sha(3) }), run("last", { created: NOW - 3 * HOUR })];
    expect(planPush(push({ runs }))).toMatchObject({ tail: true, good: sha(1) });
  });

  it("takes a red run as measured, thus the next batch names a new cause and not the old one", () => {
    const runs = [run("red", { sha: sha(2), conclusion: "failure" }), run("last", { created: NOW - 9 * HOUR })];
    expect(planPush(push({ runs, tailOf: tails({ red: "failure", last: "success" }), windowOf: () => ({ commits: line(2, 4), files: [STATE] }) }))).toMatchObject({ good: sha(2), bad: sha(4) });
  });

  it("does not take a halving run as the last run, because it measured a different commit than its head", () => {
    const runs = [run("halving", { event: "workflow_dispatch", title: `${HALVE_TITLE} ${sha(2)}`, sha: sha(4), created: NOW - 1 }), run("last")];
    expect(planPush(push({ runs, tailOf: tails({ halving: "success", last: "success" }) }))).toMatchObject({ tail: true, good: sha(1) });
  });

  it("measures nothing when no file of the tail gate changed, and does not trust a full list of files", () => {
    const files = (count: number) => planPush(push({ windowOf: () => ({ commits: line(1, 4), files: Array.from({ length: count }, (_, index) => `docs/${String(index)}.md`) }) })).tail;
    expect(files(2)).toBe(false);
    expect(files(FILES_MAX)).toBe(true);
  });

  it("measures nothing during a night run", () => {
    const runs = [run("late", { event: "schedule", status: "in_progress", conclusion: "", created: NOW - HOUR }), run("last")];
    expect(planPush(push({ runs }))).toMatchObject({ tail: false, reason: "The run late measures main now." });
  });

  it("halves no window when no run measured the tail", () => {
    // The night run of 08:00 is not due yet, thus a push with no run before it is a batch.
    expect(planPush({ ...push(), runs: [], now: Date.UTC(2026, 11, 21, 8, 0) })).toMatchObject({ start: false, tail: true, base: "", good: "", bad: "" });
  });

  it("gives the merges of main to the read of the labels, not the commits of the branches", () => {
    let seen: readonly string[] = [];
    const plan = planPush(push({ accepted: (merges) => ((seen = merges.map((each) => each.sha)), true) }));
    expect(plan.accept).toBe(true);
    expect(seen).toEqual([sha(2), sha(3), sha(4)]);
  });
});

describe("the plan of a night run", () => {
  const green = run("green", { event: "schedule", created: NOW - 27 * HOUR, sha: sha(7) });

  it("gives a run that a person or a tool starts on main the bases of a night run", () => {
    expect(planNight("workflow_dispatch", { now: NOW, runs: [green], tailOf: tails({ green: "success" }), startOf: () => false })).toMatchObject({ start: true, tail: true, night: true, base: sha(7) });
  });

  it("takes a green run of that kind as the next base", () => {
    const dispatched = run("dispatched", { event: "workflow_dispatch", created: NOW - 24 * HOUR, sha: sha(8) });
    expect(planNight("workflow_dispatch", { now: NOW, runs: [green, dispatched], tailOf: tails({ green: "success", dispatched: "success" }), startOf: () => false }).base).toBe(sha(8));
  });

  it("does not take a red night, a push or a night that measured nothing as the base", () => {
    const later = [run("red", { event: "schedule", conclusion: "failure", sha: sha(8) }), run("push", { sha: sha(9) }), run("empty", { event: "schedule", sha: sha(10) })].map((each) => ({ ...each, created: NOW - 24 * HOUR }));
    expect(planNight("workflow_dispatch", { now: NOW, runs: [...later, green], tailOf: tails({ red: "failure", push: "success", green: "success" }), startOf: () => false }).base).toBe(sha(7));
  });

  it("measures main one time when the late schedule comes after a different night run of the same day", () => {
    const done = run("done", { event: "workflow_dispatch", created: Date.UTC(2026, 11, 21, 8, 49), sha: sha(8) });
    const plan = (over: Partial<MainRun>, tail: TailResult) => planNight("schedule", { now: NOW, runs: [{ ...done, ...over }, green], tailOf: tails({ done: tail, green: "success" }), startOf: () => false });
    expect(plan({}, "success")).toMatchObject({ start: false, tail: false, reason: "The run done is the night run of this day." });
    expect(plan({ status: "in_progress", conclusion: "" }, "none").start).toBe(false);
    // A red night gets a second run, and a run of the day before is not the run of this day.
    expect(plan({ conclusion: "failure" }, "failure").start).toBe(true);
    expect(plan({ created: Date.UTC(2026, 11, 21, 7, 34) }, "success").start).toBe(true);
  });

  it("gives a run after midnight the night time of the day before", () => {
    expect(nightSlot(Date.UTC(2026, 11, 2, 4, 56))).toBe(Date.UTC(2026, 11, 1, 7, 35));
    expect(nightSlot(Date.UTC(2026, 11, 2, 7, 35))).toBe(Date.UTC(2026, 11, 2, 7, 35));
  });
});

describe("a push of a day with no night run", () => {
  const SLOT = Date.UTC(2026, 11, 21, 7, 35);
  const green = run("green", { event: "schedule", created: SLOT - 24 * HOUR, sha: sha(7) });
  const facts = (over: Partial<PushFacts> = {}): PushFacts => ({ ...push(), runs: [green], tailOf: tails({ green: "success" }), windowOf: () => ({ commits: [], files: ["docs/a.md"] }), ...over });

  it("is the night run: both gates, with the head of the last green night as the base and no halving", () => {
    expect(planPush(facts())).toEqual({ start: true, tail: true, night: true, base: sha(7), good: "", bad: "", accept: false, reason: "The time table started no night run: this push is the night run. The base is the head of the green night run green." });
  });

  it("gives the time table its grace, and not one moment more", () => {
    const at = (now: number) => planPush(facts({ now })).night;
    expect(at(SLOT + NIGHT_GRACE - 1)).toBe(false);
    expect(at(SLOT + NIGHT_GRACE)).toBe(true);
    // A push before the night time of its day belongs to the night of the day before.
    expect(at(SLOT - 1)).toBe(false);
  });

  it("is the night run one time: the next push finds it, also while it runs or when it is red", () => {
    const first = run("first", { created: SLOT + 3 * HOUR, sha: sha(3) });
    const next = (over: Partial<MainRun>, tail: TailResult) => planPush(facts({ runs: [{ ...first, ...over }, green], tailOf: tails({ first: tail, green: "success" }), startOf: (each) => each.id === "first" })).night;
    expect(next({}, "success")).toBe(false);
    expect(next({ conclusion: "failure" }, "failure")).toBe(false);
    expect(next({ status: "in_progress", conclusion: "" }, "none")).toBe(false);
    // A cancelled night measured nothing.
    expect(next({ conclusion: "cancelled" }, "none")).toBe(true);
  });

  it("does not take a batch of the tail gate as the night run", () => {
    const batch = run("batch", { created: SLOT + HOUR, sha: sha(3) });
    expect(planPush(facts({ runs: [batch, green], tailOf: tails({ batch: "success", green: "success" }) }))).toMatchObject({ night: true, base: sha(7) });
  });

  it("stops the late run of the time table, and is the base of the next night when it is green", () => {
    const first = run("first", { created: SLOT + 3 * HOUR, sha: sha(3) });
    const own = { runs: [first, green], tailOf: tails({ first: "success", green: "success" }), startOf: (each: MainRun) => each.id === "first" };
    expect(planNight("schedule", { now: NOW, ...own })).toMatchObject({ start: false, tail: false, reason: "The run first is the night run of this day." });
    expect(planNight("schedule", { now: NOW + 24 * HOUR, ...own })).toMatchObject({ start: true, base: sha(3) });
  });

  it("reads no jobs of a push when the time table ran", () => {
    const read: string[] = [];
    planPush(push({ runs: [run("last"), run("old", { created: SLOT - HOUR })], startOf: (each) => (read.push(each.id), false) }));
    expect(read.filter((id) => id === "old")).toEqual([]);
  });
});

describe("the plan of one commit", () => {
  it("measures the tail of the commit, with a halving only for a window", () => {
    expect(planCommit({ commit: sha(3), good: "", bad: "" })).toMatchObject({ start: false, tail: true, base: "", good: "" });
    expect(planCommit({ commit: sha(3), good: sha(1), bad: sha(4) })).toMatchObject({ tail: true, base: sha(1), good: sha(1), bad: sha(4) });
  });

  it("refuses an input that is not a full commit id", () => {
    expect(() => planCommit({ commit: "main", good: "", bad: "" })).toThrow(RangeError);
    expect(() => planCommit({ commit: sha(3), good: sha(1), bad: "" })).toThrow(RangeError);
  });
});

describe("the halving of a red window", () => {
  // Each window and each red merge of it: the halving names that merge in at most the base-2 logarithm of the size.
  it("names the first red merge of each window of 1 to 20 merges", () => {
    for (let size = 1; size <= 20; size += 1) {
      const commits = line(0, size);
      for (let red = 1; red <= size; red += 1) {
        let at: CommitInputs = { commit: sha(size), good: sha(0), bad: sha(size) };
        let runs = 0;
        for (;;) {
          const step = halve(Number.parseInt(at.commit, 16) >= red ? "failure" : "success", at, commits);
          if ("named" in step) {
            expect(step.named.sha).toBe(sha(red));
            break;
          }
          at = step.next;
          runs += 1;
        }
        expect(runs).toBeLessThanOrEqual(Math.ceil(Math.log2(size)));
      }
    }
  });

  it("refuses a list of commits that does not reach the good end", () => {
    expect(() => firstParents(line(2, 4), sha(1), sha(4))).toThrow(RangeError);
  });
});

describe("the script", () => {
  const outputOf = (env: Env, api: Api, mode = "plan"): { readonly code: number; readonly output: string; readonly summary: string } => {
    const folder = mkdtempSync(join(tmpdir(), "tail-batch-"));
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
    const [output, summary] = [join(folder, "output"), join(folder, "summary")];
    const code = main(mode, { GITHUB_REPOSITORY: "owner/repo", GITHUB_REF: "refs/heads/main", GITHUB_RUN_ID: "9", GITHUB_SHA: sha(4), TAIL_PATHS: `\n${STATE}\n`, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, ...env }, api, NOW, () => undefined);
    const read = (file: string): string => {
      try {
        return readFileSync(file, "utf8");
      } catch {
        return "";
      }
    };
    return { code, output: read(output), summary: read(summary) };
  };
  const answers = (calls: string[][] = []): Api => (...args) => {
    calls.push([...args]);
    const path = args.find((arg) => arg.startsWith("repos/")) ?? "";
    if (path.endsWith("/runs")) return [["9", "push", "in_progress", "", new Date(NOW).toISOString(), sha(4), "x"], ["5", "schedule", "completed", "success", new Date(NOW - 3 * HOUR).toISOString(), sha(1), "Start gate"]].map((row) => row.join("\t")).join("\n");
    if (path.includes("/jobs")) return "changes\tsuccess\nstart-gate / gate\tsuccess\nstart-gate-tail / gate\tsuccess\n";
    if (path.includes("/compare/")) return [...line(1, 4).map((each) => ["commit", each.sha, each.parent, each.subject]), ["file", "packages/runtime/src/new.ts", STATE]].map((row) => row.join("\t")).join("\n");
    if (path.endsWith("/issues/3/labels")) return "start-change\n";
    return "";
  };

  it("writes the plan of a push to the outputs: a moved file counts with its old name, and a label accepts the change", () => {
    const { code, output, summary } = outputOf({ GITHUB_EVENT_NAME: "push" }, answers());
    expect(code).toBe(0);
    expect(output).toBe(`start=false\ntail=true\nnight=false\nbase=${sha(1)}\ngood=${sha(1)}\nbad=${sha(4)}\naccept=true\n`);
    expect(summary).toBe("A batch of 3 merges since the run 5.\n");
  });

  it("gives a merge group only the accept of its pull requests, from their labels", () => {
    const group = { GITHUB_EVENT_NAME: "merge_group", GITHUB_REF: "refs/heads/gh-readonly-queue/main/pr-4", GROUP_BASE: sha(1) };
    expect(outputOf(group, answers()).output).toBe("start=false\ntail=false\nnight=false\nbase=\ngood=\nbad=\naccept=true\n");
    const other: Api = (...args) => (args.some((arg) => arg.endsWith("/labels")) ? "bug\n" : answers()(...args));
    expect(outputOf(group, other).output).toContain("accept=false\n");
    expect(() => outputOf({ ...group, GROUP_BASE: "" }, answers())).toThrow(RangeError);
  });

  it("reads the jobs of a run: a skipped start gate is no night run", () => {
    const jobs = (text: string) => readJobs(() => text, "owner/repo", "5");
    expect(jobs("changes\tsuccess\nstart-gate\tskipped\nstart-gate-tail / plan\tsuccess\nstart-gate-tail / gate\tfailure\n")).toEqual({ tail: "failure", start: false });
    expect(jobs("start-gate / plan\tsuccess\nstart-gate / gate\t\nstart-gate-tail / gate\t\n")).toEqual({ tail: "none", start: true });
  });

  it("makes a push the night run of a day that the time table left out", () => {
    const api: Api = (...args) => {
      const path = args.find((arg) => arg.startsWith("repos/")) ?? "";
      if (path.endsWith("/runs")) return ["5", "schedule", "completed", "success", new Date(NOW - 33 * HOUR).toISOString(), sha(1), "Start gate"].join("\t");
      return "start-gate / gate\tsuccess\nstart-gate-tail / gate\tsuccess\n";
    };
    expect(outputOf({ GITHUB_EVENT_NAME: "push" }, api).output).toBe(`start=true\ntail=true\nnight=true\nbase=${sha(1)}\ngood=\nbad=\naccept=false\n`);
  });

  it("starts a night run also when the read of the runs fails, and stops a batch", () => {
    const broken: Api = () => {
      throw new Error("no answer");
    };
    expect(outputOf({ GITHUB_EVENT_NAME: "schedule" }, broken).output).toContain("start=true\ntail=true\nnight=true\nbase=\n");
    expect(() => outputOf({ GITHUB_EVENT_NAME: "push" }, broken)).toThrow("no answer");
  });

  it("starts the run of the middle commit with the ends of the window", () => {
    const calls: string[][] = [];
    const { code, summary } = outputOf({ RESULT: "failure", COMMIT: sha(4), GOOD: sha(1), BAD: sha(4) }, answers(calls), "halve");
    expect(code).toBe(0);
    expect(summary).toContain(`A new run measures the middle commit ${sha(3)}.`);
    expect(calls.at(-1)).toEqual(["-X", "POST", "repos/owner/repo/actions/workflows/start-gate.yml/dispatches", "-f", "ref=main", "-f", `inputs[commit]=${sha(3)}`, "-f", `inputs[good]=${sha(1)}`, "-f", `inputs[bad]=${sha(4)}`]);
  });

  it("fails with the name of the merge when one is left", () => {
    const { code, summary } = outputOf({ RESULT: "success", COMMIT: sha(3), GOOD: sha(1), BAD: sha(4) }, answers(), "halve");
    expect(code).toBe(1);
    expect(summary).toBe(`The tail gate is red since the commit ${sha(4)}: Merge pull request #4 from owner/branch\n`);
  });

  it("reads the number of a merge and of a squash", () => {
    expect(pullOf("Merge pull request #936 from owner/branch")).toBe("936");
    expect(pullOf("fix(runtime): the page follows a change of the link (#941)")).toBe("941");
    expect(pullOf("Version the packages")).toBeUndefined();
  });
});
