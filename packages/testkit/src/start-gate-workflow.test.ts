/**
 * The inputs of the start gate and Measure fold hold each file of the path that they measure
 * (CAP-111, AL-222, ci-trigger-cut-1203).
 *
 * A pull request starts a gate only when it changes a file of the measured path. The start gate measures the start case
 * of `capacity-app.json`, and Measure fold measures the rebuild of a log. Each night both run on main against a fixed
 * base, thus a change that the plan leaves out gets a measure within a day. The plan of `gate-plan.ts` reads the inputs
 * from the imports. This test holds the plan: no input imports a file that the plan leaves out.
 *
 * The import check reads the import graph of dependency-cruiser, with the options of `@mark1russell7/boundaries`. These
 * are the parser and the resolver of the boundaries check of the repository, thus they do not share a fault with the walk
 * of `gate-plan.ts`. A type-only import does not count, because it is not in the program that runs.
 *
 * The test also holds the cuts of AL-314: a draft runs no timed gate, and one job `changes` plans the gates of a
 * workflow. The workflow `gates.yml` holds four gates and calls Measure fold.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultOptions } from "@mark1russell7/boundaries";
import { matchesGlob } from "@mark1russell7/files";
import { isRecord } from "@mark1russell7/optional/read";
import { parseYaml } from "@procedures/json";
import { cruise } from "dependency-cruiser";
import { describe, expect, it } from "vitest";
import { GATES as PLAN_GATES, inputsOf, LOCK, NOT_REQUIRED } from "./gate-plan.ts";
import { HALVE_TITLE, NIGHT_AT, RELEASE_FILE } from "./tail-batch.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const START_WORKFLOW = parseYaml(readFileSync(join(ROOT, ".github/workflows/start-gate.yml"), "utf8"));
const FOLD_WORKFLOW = parseYaml(readFileSync(join(ROOT, ".github/workflows/measure-fold.yml"), "utf8"));
const GATES_WORKFLOW = parseYaml(readFileSync(join(ROOT, ".github/workflows/gates.yml"), "utf8"));

/** This function gives the record at a path of keys of a workflow, or throws when a key is missing. */
const recordIn = (workflow: unknown, ...keys: readonly string[]): Record<string, unknown> => {
  let value: unknown = workflow;
  for (const key of keys) {
    if (!isRecord(value)) throw new Error(`The workflow has no record at ${keys.join(".")}.`);
    value = value[key];
  }
  if (!isRecord(value)) throw new Error(`The workflow has no record at ${keys.join(".")}.`);
  return value;
};

/** This function gives the record at a path of keys of the start gate workflow. */
const recordAt = (...keys: readonly string[]): Record<string, unknown> => recordIn(START_WORKFLOW, ...keys);

/** This function gives the step with an id of the job changes of a workflow, or throws when the job has no such step. */
const stepOf = (workflow: unknown, id: string): Record<string, unknown> => {
  const steps = recordIn(workflow, "jobs", "changes")["steps"];
  const step = Array.isArray(steps) ? steps.find((each) => isRecord(each) && each["id"] === id) : undefined;
  if (!isRecord(step)) throw new Error(`The job changes has no step ${id}.`);
  return step;
};

/** This function gives the condition of a job of a workflow as a string. */
const conditionOf = (workflow: unknown, job: string): string => String(recordIn(workflow, "jobs", job)["if"]);

/** This function tells if a file selects a job, with the rule of on.pull_request.paths: the last pattern that matches a file decides. */
const selects = (patterns: readonly string[], file: string): boolean =>
  patterns.reduce((match, pattern) => (pattern.startsWith("!") ? (matchesGlob(file, pattern.slice(1)) ? false : match) : matchesGlob(file, pattern) || match), false);

/** This function gives the patterns that name one file: no glob character. */
const filesOf = (patterns: readonly string[]): readonly string[] => patterns.map((pattern) => pattern.replace(/^!/, "")).filter((pattern) => !/[*?[{]/.test(pattern));

/** The files of the tail gate: the variable that the step plan reads. */
const TAIL = ((): readonly string[] => {
  const env = stepOf(START_WORKFLOW, "plan")["env"];
  const paths = isRecord(env) ? env["TAIL_PATHS"] : undefined;
  if (typeof paths !== "string") throw new Error("The step plan has no paths.");
  return paths.split("\n").map((line) => line.trim()).filter((line) => line !== "");
})();

/** This function gives the files that start a gate. The lock file starts it when it changes a package of the gate. */
const inputFiles = (id: string): readonly string[] => {
  const gate = PLAN_GATES.find((each) => each.id === id);
  if (gate === undefined) throw new Error(`The plan has no gate ${id}.`);
  return inputsOf(ROOT, gate).files;
};
const START = inputFiles("start-gate");
const FOLD = inputFiles("fold");
/** This function gives the source files of a folder of the repository and its subfolders, with no tests. */
const sourcesIn = (folder: string): readonly string[] => {
  if (!existsSync(join(ROOT, folder))) return [];
  return readdirSync(join(ROOT, folder), { recursive: true, encoding: "utf8" })
    .map((name) => `${folder}/${name.split("\\").join("/")}`)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
};

/** This function gives each source file of each package and of the scripts of the testkit. */
const allSources = (): readonly string[] => [
  ...readdirSync(join(ROOT, "packages")).flatMap((name) => sourcesIn(`packages/${name}/src`)),
  ...sourcesIn("packages/testkit/scripts"),
];

/** One import of a file at run time: the specifier as the file writes it, and the repository path that it gives. */
interface Import {
  readonly specifier: string;
  readonly resolved: string;
}

/** The imports at run time of each source file and of each file that a source file imports. */
const IMPORTS: ReadonlyMap<string, readonly Import[]> = await (async () => {
  const { output } = await cruise([...allSources()], { ...defaultOptions(ROOT), baseDir: ROOT });
  if (typeof output === "string") throw new Error("dependency-cruiser gave a text, not a graph.");
  return new Map(
    output.modules.map(({ source, dependencies }) => [
      source,
      dependencies.filter(({ dependencyTypes }) => !dependencyTypes.includes("type-only")).map(({ module, resolved }) => ({ specifier: module, resolved })),
    ]),
  );
})();

/** This function gives the imports of a file at run time, or throws when the graph does not have the file. */
const importsOf = (file: string): readonly Import[] => {
  const imports = IMPORTS.get(file);
  if (imports === undefined) throw new Error(`The import graph has no file ${file}.`);
  return imports;
};

/** This function gives the files that a file imports relatively at run time, or throws when no file exists there. */
const relativeImportsOf = (file: string): readonly string[] =>
  importsOf(file)
    .filter(({ specifier }) => specifier.startsWith("."))
    .map(({ specifier, resolved }) => {
      if (!existsSync(join(ROOT, resolved))) throw new Error(`The import ${specifier} of ${file} names no file.`);
      return resolved;
    });

describe("the filter of the tail gate", () => {
  it("names only files that exist, thus a renamed file of the start path breaks this test", () => {
    for (const pattern of TAIL) expect(existsSync(join(ROOT, pattern)), pattern).toBe(true);
  });

  it("selects the file of the fix of AL-222 (alerts PR 667) and each snapshot file of the runtime", () => {
    const snapshots = readdirSync(join(ROOT, "packages/runtime/src"))
      .filter((name) => name.includes("snapshot") && name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => `packages/runtime/src/${name}`);
    expect(snapshots.length).toBeGreaterThan(0);
    for (const file of ["packages/runtime/src/instance.ts", "packages/testkit/src/seed-home.ts", "pnpm-lock.yaml", ...snapshots]) expect(selects(TAIL, file), file).toBe(true);
  });

  it("does not select a source, a channel, a test or a document", () => {
    for (const file of ["packages/source-nws-api/src/fetch.ts", "packages/channel-pushover/src/index.ts", "packages/runtime/src/instance.test.ts", "README.md"]) {
      expect(selects(TAIL, file), file).toBe(false);
    }
  });

  // The step plan compares whole names: a glob character selects no file.
  it("has no pattern with a glob character, and the file of a release exists", () => {
    expect(filesOf(TAIL)).toEqual(TAIL);
    expect(existsSync(join(ROOT, RELEASE_FILE))).toBe(true);
  });

  it("is a part of the inputs of the start gate, thus a change that starts the tail gate also starts the start gate", () => {
    expect(TAIL.filter((file) => file !== LOCK && !START.includes(file))).toEqual([]);
  });
});

/** This function gives each import of an input, inside its package, that is not an input. */
const outsideOf = (inputs: readonly string[]): readonly string[] =>
  inputs
    .filter((file) => /^packages\/[\w-]+\/(?:src|scripts)\/.*\.ts$/.test(file))
    .flatMap((file) => relativeImportsOf(file).filter((imported) => !imported.endsWith("/package.json") && !inputs.includes(imported)).map((imported) => `${file} imports ${imported}`));

describe("the inputs of the start gate", () => {
  it("hold each file that the start can read: source, the fixture of the fake feeds, the case of the app and its scripts", () => {
    expect(START).toEqual(
      expect.arrayContaining([
        "packages/runtime/src/instance.ts",
        "packages/source-nws-api/src/fetch.ts",
        "packages/source-gtfs-alerts/src/fetch.ts",
        "packages/source-gdelt/src/fetch.ts",
        "packages/channel-twilio/src/index.ts",
        "packages/source-nws-api/fixtures/nws-flw.json",
        "packages/core/src/data/priors.json",
        "capacity-app.json",
        ...["seed-home", "lab-runtime", "fake-feeds", "fake-channels"].map((name) => `packages/testkit/scripts/${name}.ts`),
      ]),
    );
  });

  // ci-trigger-cut-1203: the nightly run measures these files. A pull request that changes only them runs no start gate.
  it("do not hold a runtime file after the start, a source or channel that the fakes of the case do not serve, a document or a test", () => {
    for (const file of ["packages/runtime/src/deploy.ts", "packages/runtime/src/supervise.ts", "packages/runtime/src/main.ts", "packages/source-osv/src/index.ts", "packages/channel-email/src/index.ts", "packages/core/README.md", "packages/runtime/src/instance.test.ts"]) {
      expect(START, file).not.toContain(file);
    }
  });

  it("hold each file that an input imports, thus no file of the start is out of the plan", () => {
    expect(outsideOf(START)).toEqual([]);
  });
});

describe("the inputs of Measure fold", () => {
  it("hold each file of the fold and the measure, and the core", () => {
    expect(FOLD).toEqual(expect.arrayContaining(["packages/runtime/src/state.ts", "packages/runtime/src/log.ts", "packages/testkit/scripts/fold-profile.ts", "packages/testkit/scripts/fold-pair.ts", "packages/testkit/src/seed-store.ts", "packages/testkit/src/cpu-profile.ts", "packages/core/src/merge.ts"]));
  });

  it("do not hold a runtime file outside the fold, a source or a test", () => {
    for (const file of ["packages/runtime/src/deploy.ts", "packages/runtime/src/instance.ts", "packages/source-nws-api/src/fetch.ts", "packages/runtime/src/state.test.ts"]) expect(FOLD, file).not.toContain(file);
  });

  it("hold each file that an input imports", () => {
    expect(outsideOf(FOLD)).toEqual([]);
  });

  // The parent seeds one log, and the base and the head rebuild the same log. Thus a package that only the seed imports
  // changes the work of both arms, not their ratio. The code of the child is the closure of state.ts and log.ts.
  it("give the child a closure that imports no package of the workspace other than the core", () => {
    const child = FOLD.filter((file) => file.startsWith("packages/runtime/src/"));
    expect(child).toContain("packages/runtime/src/log-check.ts");
    for (const file of child) {
      for (const { specifier } of importsOf(file).filter((each) => each.specifier.startsWith("@mark1russell7/alerts"))) {
        expect(specifier === "@mark1russell7/alerts" || specifier.startsWith("@mark1russell7/alerts/"), `${file} imports ${specifier}`).toBe(true);
      }
    }
  });
});

describe("the triggers of the two gates", () => {
  it("plan the start gate of a pull request in its own workflow, and call Measure fold from the gates workflow", () => {
    expect(String(stepOf(START_WORKFLOW, "changes")["run"])).toContain('gate-plan.ts "$BASE"');
    // The base of a pull request is the first parent of its merge commit.
    expect(String(stepOf(START_WORKFLOW, "base")["run"])).toContain('if [ -z "$GROUP_BASE" ]; then base=$(git rev-parse HEAD^1)');
    expect(stepOf(START_WORKFLOW, "changes")["env"]).toEqual({ BASE: "${{ steps.base.outputs.commit }}", GATES: "start-gate", GH_TOKEN: "${{ github.token }}" });
    expect(recordIn(GATES_WORKFLOW, "jobs", "fold")["uses"]).toBe("./.github/workflows/measure-fold.yml");
    expect(Object.keys(recordIn(FOLD_WORKFLOW, "on"))).toEqual(["workflow_call", "schedule", "workflow_dispatch"]);
  });

  // The gates took a large part of the minutes of CI when more events and more paths started them. Thus a trigger that
  // comes back, or a new one, fails here. A person who wants it changes this list, with the reason.
  it("start the gates only on these events, and a pull request only on these types, and a push only on main", () => {
    expect(Object.keys(recordAt("on")).sort()).toEqual(["merge_group", "pull_request", "push", "schedule", "workflow_dispatch"]);
    expect(recordAt("on", "pull_request")).toEqual({ types: ["opened", "synchronize", "reopened", "labeled", "ready_for_review"] });
    expect(recordAt("on", "push")).toEqual({ branches: ["main"] });
    expect(Object.keys(recordIn(GATES_WORKFLOW, "on")).sort()).toEqual(["merge_group", "pull_request", "push", "workflow_dispatch"]);
    expect(recordIn(GATES_WORKFLOW, "on", "pull_request")).toEqual({ types: ["opened", "synchronize", "reopened", "ready_for_review"] });
    const push = recordIn(GATES_WORKFLOW, "on", "push");
    expect(Object.keys(push).sort()).toEqual(["branches", "paths"]);
    expect(push["branches"]).toEqual(["main"]);
    // Each path names one package, the lockfile or the workflow. A path that no input of the two push gates needs fails.
    const paths: unknown = push["paths"];
    if (!Array.isArray(paths)) throw new Error("The push of the gates workflow has no paths.");
    expect(paths.map(String).filter((path) => !/^packages\/[a-z0-9-]+\/\*\*$/.test(path)).sort()).toEqual([".github/workflows/gates.yml", "pnpm-lock.yaml"]);
    const inputs = [...inputFiles("faults"), ...inputFiles("nwr"), LOCK, ".github/workflows/gates.yml"];
    expect(paths.map(String).filter((path) => !inputs.some((input) => selects([path], input)))).toEqual([]);
  });

  it("start only its own part in each nightly run: no fold in the start gate, and only the pair jobs in Measure fold", () => {
    // The list of the jobs is exact, thus a new job with its own steps fails here too.
    expect(Object.keys(recordAt("jobs")).sort()).toEqual(["changes", "halve", "start-gate", "start-gate-tail", "summary"]);
    expect(JSON.stringify(recordAt("jobs"))).not.toMatch(/fold-(?:pair|profile)\.ts/);
    const calls = Object.values(recordAt("jobs")).flatMap((job) => (isRecord(job) && job["uses"] !== undefined ? [String(job["uses"]).split("@")[0]] : []));
    expect(new Set(calls)).toEqual(new Set(["metrograph-labs/capacity/.github/workflows/start-gate.yml"]));
    const jobs = Object.keys(recordIn(FOLD_WORKFLOW, "jobs"));
    expect(jobs.filter((job) => conditionOf(FOLD_WORKFLOW, job).includes("schedule"))).toEqual(["pair", "pair-verdict"]);
    // A job with no condition starts on each event, thus each other job names the events that start it.
    for (const job of jobs.filter((each) => !["pair", "pair-verdict"].includes(each))) {
      expect(conditionOf(FOLD_WORKFLOW, job), job).toMatch(/^\(github\.event_name == 'pull_request' && [^|]+\) \|\| \(github\.event_name == 'workflow_dispatch' && [^|]+\)$/);
    }
  });

  it("run both gates each night on main against one fixed base, a full commit of a day that is not in the future", () => {
    const bases = [START_WORKFLOW, FOLD_WORKFLOW].map((workflow) => recordIn(workflow, "env"));
    for (const env of bases) {
      expect(String(env["NIGHT_BASE"])).toMatch(/^[0-9a-f]{40}$/);
      expect(String(env["NIGHT_BASE_DAY"])).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
      expect(Date.parse(String(env["NIGHT_BASE_DAY"]))).toBeLessThanOrEqual(Date.now());
      expect(Number(env["NIGHT_BASE_DAYS"])).toBe(14);
    }
    expect(bases[0]?.["NIGHT_BASE"]).toBe(bases[1]?.["NIGHT_BASE"]);
    expect(bases[0]?.["NIGHT_BASE_DAY"]).toBe(bases[1]?.["NIGHT_BASE_DAY"]);
    for (const workflow of [START_WORKFLOW, FOLD_WORKFLOW]) {
      const schedule = recordIn(workflow, "on")["schedule"];
      expect(Array.isArray(schedule) && schedule.length).toBe(1);
    }
  });

  it("give the nightly start gate the fixed base, and the nightly tail gate the last green night", () => {
    expect(recordAt("jobs", "start-gate")["if"]).not.toContain("schedule");
    expect(recordAt("jobs", "start-gate")["needs"]).toBe("changes");
    expect(recordAt("jobs", "start-gate", "with")["base"]).toContain("needs.changes.outputs.fixed");
    expect(recordAt("jobs", "start-gate-tail")["if"]).not.toContain("schedule");
    expect(recordAt("jobs", "start-gate-tail", "with")["base"]).toContain("needs.changes.outputs.sha");
    expect(recordAt("jobs", "changes", "outputs")["fixed"]).toBe("${{ steps.fixed.outputs.sha }}");
    expect(recordAt("jobs", "changes", "outputs")["sha"]).toBe("${{ steps.plan.outputs.base }}");
    expect(stepOf(START_WORKFLOW, "fixed")["if"]).toBe("steps.plan.outputs.night == 'true'");
  });

  // GitHub drops the schedule on more than half of the days. The plan of the script tells which run is a night run.
  it("give the script the time of the schedule", () => {
    const schedule = recordAt("on")["schedule"];
    const cron = Array.isArray(schedule) && isRecord(schedule[0]) ? schedule[0]["cron"] : undefined;
    expect(cron).toBe(`${String(NIGHT_AT.minute)} ${String(NIGHT_AT.hour)} * * *`);
  });

  // the tail gate is a batch on main. A pull request starts it only with the label.
  it("start the tail gate on a push to main and not on a pull request with no label", () => {
    expect(recordAt("on", "push")).toEqual({ branches: ["main"] });
    const tail = String(recordAt("jobs", "changes", "outputs")["tail"]);
    expect(tail).toContain("github.event_name == 'pull_request' && contains(github.event.pull_request.labels.*.name, 'tail-gate')");
    expect(stepOf(START_WORKFLOW, "plan")["if"]).toBe("github.event_name != 'pull_request'");
    expect(stepOf(START_WORKFLOW, "changes")["if"]).toBe("github.event_name == 'pull_request' || github.event_name == 'merge_group'");
    // The match is true or false for each event. A run of main measures the start when its plan says so.
    expect(recordAt("jobs", "changes", "outputs")["match"]).toBe("${{ contains(steps.changes.outputs.gates, 'start-gate') || github.event_name != 'pull_request' && github.event_name != 'merge_group' && steps.plan.outputs.start != 'false' }}");
  });

  it("cancel only an old run of a pull request, and hold the pushes to main in one line", () => {
    const concurrency = recordAt("concurrency");
    expect(concurrency["cancel-in-progress"]).toBe("${{ github.event_name == 'pull_request' }}");
    expect(String(concurrency["group"])).toContain("github.event_name == 'push' && 'main' || github.run_id");
  });

  it("give each halving run the title that the script reads, and the commit of its input", () => {
    expect(String(isRecord(START_WORKFLOW) ? START_WORKFLOW["run-name"] : "")).toContain(`format('${HALVE_TITLE} {0}', inputs.commit)`);
    expect(Object.keys(recordAt("on", "workflow_dispatch", "inputs"))).toEqual(["commit", "good", "bad"]);
    expect(String(recordAt("jobs", "start-gate-tail", "with")["commit"])).toContain("inputs.commit || github.sha");
    expect(String(recordAt("jobs", "halve")["if"])).toContain("needs.start-gate-tail.result == 'failure'");
    expect(recordAt("jobs", "halve", "permissions")).toEqual({ actions: "write", contents: "read" });
  });

  it("give the nightly pair jobs of Measure fold the fixed base and the limits of a pull request", () => {
    expect(recordIn(FOLD_WORKFLOW, "jobs", "pair")["if"]).toContain("schedule");
    expect(conditionOf(FOLD_WORKFLOW, "pair-verdict")).toContain("schedule");
    const steps = recordIn(FOLD_WORKFLOW, "jobs", "pair")["steps"];
    const pair = Array.isArray(steps) ? steps.find((each) => isRecord(each) && isRecord(each["env"]) && "BASE" in each["env"]) : undefined;
    expect(isRecord(pair) && isRecord(pair["env"]) ? String(pair["env"]["BASE"]) : "").toContain("env.NIGHT_BASE");
    const verdicts = recordIn(FOLD_WORKFLOW, "jobs", "pair-verdict")["steps"];
    const verdict = Array.isArray(verdicts) ? verdicts.find((each) => isRecord(each) && isRecord(each["env"]) && "FOLD_RATIO_LIMITS" in each["env"]) : undefined;
    expect(isRecord(verdict) && isRecord(verdict["env"]) ? String(verdict["env"]["FOLD_RATIO_LIMITS"]) : "").toContain("github.event_name != 'workflow_dispatch' && env.PR_LIMITS");
  });
});

describe("the jobs of the start gate workflow", () => {
  it("give the tail gate its own limits file, and pin one commit of capacity in each uses line and input", () => {
    expect(recordAt("jobs", "start-gate-tail", "with")["limits"]).toBe("alerts-tail-gate.limits.json");
    expect(recordAt("jobs", "start-gate", "with")["limits"]).toBeUndefined();
    const pins = ["start-gate", "start-gate-tail"].flatMap((job) => {
      const record = recordAt("jobs", job);
      return [String(record["uses"]).split("@")[1], recordAt("jobs", job, "with")["capacity"]];
    });
    expect(new Set(pins).size).toBe(1);
    expect(pins[0]).toMatch(/^[0-9a-f]{40}$/);
  });

  it("wait in the summary for each job of the two gates", () => {
    expect(recordAt("jobs", "summary")["needs"]).toEqual(["changes", "start-gate", "start-gate-tail", "halve"]);
  });

  // On 2026-11-30 the summary failed on the skip of start-gate-tail when the tail filter found no file (PR 713). The
  // summary reads only the output match of the job changes. Thus each job behind another output must be in allow-skip.
  it("let the summary pass the skip of each job that an output other than match selects", () => {
    const jobs = recordAt("jobs");
    const needs = recordAt("jobs", "summary")["needs"];
    const filtered = (Array.isArray(needs) ? needs : []).filter((job): job is string => {
      if (typeof job !== "string" || !isRecord(jobs[job])) return false;
      const outputs = [...String(jobs[job]["if"]).matchAll(/needs\.changes\.outputs\.([a-z-]+)/g)].map((match) => match[1]);
      return outputs.some((output) => output !== "match");
    });
    expect(filtered).toEqual(["start-gate-tail", "halve"]);
    const steps = recordAt("jobs", "summary")["steps"];
    const step = Array.isArray(steps) ? steps.find((each) => isRecord(each) && String(each["uses"]).includes("/gate-summary@")) : undefined;
    const allowed = isRecord(step) && isRecord(step["with"]) ? String(step["with"]["allow-skip"] ?? "").split(/\s+/) : [];
    for (const job of filtered) expect(allowed, job).toContain(job);
  });
});

describe("the drafts (AL-314)", () => {
  const workflowOf = (name: string): unknown => parseYaml(readFileSync(join(ROOT, ".github/workflows", name), "utf8"));

  it("start each gate and measure again when a person marks a draft ready for review", () => {
    for (const workflow of [START_WORKFLOW, GATES_WORKFLOW, workflowOf("measure-snapshot.yml"), workflowOf("measure-start.yml")]) {
      expect(recordIn(workflow, "on", "pull_request")["types"]).toEqual(expect.arrayContaining(["opened", "synchronize", "reopened", "ready_for_review"]));
    }
  });

  // A job that needs a skipped job does not start, unless its condition has a status function.
  it("run no job on a draft", () => {
    for (const workflow of [START_WORKFLOW, GATES_WORKFLOW, workflowOf("measure-snapshot.yml"), workflowOf("measure-start.yml")]) {
      for (const [name, job] of Object.entries(recordIn(workflow, "jobs"))) {
        if (!isRecord(job)) continue;
        const condition = String(job["if"] ?? "");
        const waits = job["needs"] !== undefined && !condition.includes("cancelled()");
        // These jobs read an output of the job changes, which is empty on a draft.
        const reads = condition.includes("contains(needs.changes.outputs.gates, ") || condition.includes("needs.changes.outputs.good != ''");
        expect(condition.includes("!github.event.pull_request.draft") || waits || reads, name).toBe(true);
      }
    }
  });

  // GitHub gives a skipped job the pass of a required check. The name of a skipped job is the text of its expression, thus
  // the ruleset finds no check with the required name on a draft, and the draft cannot merge.
  it("give a draft no check Start gate OK and no check Faults OK", () => {
    expect(recordAt("jobs", "summary")["name"]).toBe("${{ github.event.pull_request.draft && 'The start gate waits for ready' || 'Start gate OK' }}");
    expect(recordIn(GATES_WORKFLOW, "jobs", "faults-ok")["name"]).toBe("${{ github.event.pull_request.draft && 'The gates wait for ready' || 'Faults OK' }}");
    for (const job of [recordAt("jobs", "summary"), recordIn(GATES_WORKFLOW, "jobs", "faults-ok")]) expect(job["if"]).toBe("${{ !cancelled() && !github.event.pull_request.draft }}");
  });
});

describe("the merge queue", () => {
  const FOLDER = join(ROOT, ".github/workflows");
  const triggersOf = (file: string): Record<string, unknown> => recordIn(parseYaml(readFileSync(join(FOLDER, file), "utf8")), "on");

  // A required check that no run of the merge group gives holds the queue until its time limit.
  it("starts each workflow with a check of the ruleset on a merge group, with no filter", () => {
    const required = readdirSync(FOLDER).filter((file) => /^\s+name: .*\b(?:OK\b|'[\w ]+ OK')|reusable-rigs\.yml@/m.test(readFileSync(join(FOLDER, file), "utf8")));
    expect(required.sort()).toEqual(["ci.yml", "gates.yml", "rigs.yml", "security.yml", "start-gate.yml"]);
    for (const file of required) {
      const triggers = triggersOf(file);
      expect(Object.keys(triggers), file).toEqual(expect.arrayContaining(["pull_request", "merge_group"]));
      expect(triggers["merge_group"], file).toBeNull();
    }
  });

  it("compares a merge group with its base, and starts each gate that has a check of the ruleset", () => {
    const env = recordIn(stepOf(GATES_WORKFLOW, "plan"), "env");
    const group = /github\.event_name == 'merge_group' && '([^']+)'/.exec(String(env["GATES"]))?.[1]?.split(" ");
    expect(group).toEqual(PLAN_GATES.map(({ id }) => id).filter((id) => id !== "start-gate" && !NOT_REQUIRED.includes(id)));
    expect(recordIn(stepOf(GATES_WORKFLOW, "base"), "env")["BEFORE"]).toBe("${{ github.event.merge_group.base_sha || github.event.before }}");
    expect(recordIn(stepOf(START_WORKFLOW, "base"), "env")["GROUP_BASE"]).toBe("${{ github.event.merge_group.base_sha }}");
    expect(String(recordAt("jobs", "start-gate", "with")["base"])).toContain("github.event.pull_request.base.sha || github.event.merge_group.base_sha ||");
  });

  it("reads the source of the group for the plan, and the labels of its pull requests for the accept", () => {
    const steps = recordAt("jobs", "changes")["steps"];
    const checkout = Array.isArray(steps) ? steps.find((each) => isRecord(each) && String(each["uses"]).startsWith("actions/checkout@")) : undefined;
    expect(String(recordIn(checkout, "with")["sparse-checkout"])).toBe("${{ github.event_name != 'pull_request' && github.event_name != 'merge_group' && 'packages/testkit' || '' }}");
    expect(recordIn(stepOf(START_WORKFLOW, "plan"), "env")["GROUP_BASE"]).toBe("${{ github.event.merge_group.base_sha }}");
    expect(recordAt("jobs", "start-gate", "with")["accept"]).toBe("${{ contains(github.event.pull_request.labels.*.name, 'start-change') || github.event_name == 'merge_group' && needs.changes.outputs.accept == 'true' }}");
  });

  it("gives the plan the token that reads the rules of the branch", () => {
    for (const [workflow, step] of [[GATES_WORKFLOW, "plan"], [START_WORKFLOW, "changes"]] as const) expect(recordIn(stepOf(workflow, step), "env")["GH_TOKEN"]).toBe("${{ github.token }}");
  });
});

describe("the gates workflow (AL-314)", () => {
  // Each gate keeps the name of its summary check, thus the ruleset does not change.
  const GATES: Readonly<Record<string, { readonly summary: string; readonly name: string; readonly jobs: readonly string[] }>> = {
    faults: { summary: "faults-ok", name: "Faults OK", jobs: ["faults-cases"] },
    nwr: { summary: "nwr-ok", name: "NWR decoder OK", jobs: ["nwr-decode"] },
    blocks: { summary: "blocks-ok", name: "Measure blocks OK", jobs: ["blocks-measure"] },
    merge: { summary: "merge-ok", name: "Measure merge OK", jobs: ["merge-measure"] },
  };
  const jobs = recordIn(GATES_WORKFLOW, "jobs");

  it("has one job changes with one plan for each gate, and names each gate that the plan can start", () => {
    expect(recordIn(GATES_WORKFLOW, "jobs", "changes", "outputs")).toEqual({ gates: "${{ steps.plan.outputs.gates }}" });
    expect(JSON.stringify(jobs)).not.toContain("/actions/changes@");
    const env = stepOf(GATES_WORKFLOW, "plan")["env"];
    const names = isRecord(env) ? String(env["GATES"]) : "";
    expect(names).toContain("github.event_name == 'pull_request' && 'faults nwr blocks merge fold'");
    // The start gate has its own workflow. A new gate of the plan needs a workflow that starts it.
    expect(PLAN_GATES.map(({ id }) => id).sort()).toEqual([...Object.keys(GATES), "fold", "start-gate"].sort());
    expect(conditionOf(GATES_WORKFLOW, "fold")).toBe("contains(needs.changes.outputs.gates, 'fold')");
  });

  it("keeps the name of each summary check, and gives each summary the output of its own gate", () => {
    const names = Object.values(jobs).filter(isRecord).map((record) => record["name"]).filter((name) => typeof name === "string" && name.endsWith(" OK"));
    expect(names.sort()).toEqual(Object.values(GATES).map((gate) => gate.name).filter((name) => name !== "Faults OK").sort());
    for (const [gate, { summary, name, jobs: own }] of Object.entries(GATES)) {
      const record = recordIn(GATES_WORKFLOW, "jobs", summary);
      // Faults OK runs for each pull request that is ready, thus a plan that fails blocks the merge.
      expect(String(record["name"])).toContain(name);
      expect(record["if"]).toBe(gate === "faults" ? "${{ !cancelled() && !github.event.pull_request.draft }}" : `${"${{"} !cancelled() && contains(needs.changes.outputs.gates, '${gate}') }}`);
      expect(record["needs"]).toEqual(["changes", ...own]);
      const steps = record["steps"];
      const step = Array.isArray(steps) ? steps.find((each) => isRecord(each) && String(each["uses"]).includes("/gate-summary@")) : undefined;
      const needs = isRecord(step) && isRecord(step["with"]) ? String(step["with"]["needs"]) : "";
      expect(needs).toContain(`"match": "${"${{"} contains(needs.changes.outputs.gates, '${gate}') }}"`);
      expect(needs).toContain(`"result": "${"${{"} needs.changes.result }}"`);
      for (const job of own) {
        expect(needs).toContain(`"${job}": ${"${{"} toJSON(needs.${job}) }}`);
        expect(conditionOf(GATES_WORKFLOW, job)).toBe(`contains(needs.changes.outputs.gates, '${gate}')`);
      }
    }
  });

  // The template of the needs gives JSON after GitHub puts in each value. This test puts in values of a run.
  it("gives gate-summary a needs that parses as JSON with the record of each job", () => {
    for (const [gate, { summary, jobs: own }] of Object.entries(GATES)) {
      const steps = recordIn(GATES_WORKFLOW, "jobs", summary)["steps"];
      const step = Array.isArray(steps) ? steps.find((each) => isRecord(each) && String(each["uses"]).includes("/gate-summary@")) : undefined;
      const template = isRecord(step) && isRecord(step["with"]) ? String(step["with"]["needs"]) : "";
      const filled = template.replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_, expression: string) =>
        expression === "needs.changes.result" ? "success" : expression.startsWith("contains(needs.changes.outputs.gates, ") ? "false" : JSON.stringify({ result: "skipped", outputs: {} }, null, 2),
      );
      const parsed: unknown = JSON.parse(filled);
      expect(parsed, gate).toEqual({ changes: { result: "success", outputs: { match: "false" } }, ...Object.fromEntries(own.map((job) => [job, { result: "skipped", outputs: {} }])) });
    }
  });

  it("starts only Faults and NWR decoder on a push, for each file of their inputs and for the lock file", () => {
    const env = stepOf(GATES_WORKFLOW, "plan")["env"];
    expect(isRecord(env) ? String(env["GATES"]) : "").toContain("github.event_name == 'push' && 'faults nwr' ||");
    const push = recordIn(GATES_WORKFLOW, "on", "push")["paths"];
    const patterns = Array.isArray(push) ? push.filter((each) => typeof each === "string") : [];
    for (const file of [...inputFiles("faults"), ...inputFiles("nwr"), LOCK]) expect(selects(patterns, file), file).toBe(true);
  });

  it("lets a dispatch name each gate", () => {
    const options = recordIn(GATES_WORKFLOW, "on", "workflow_dispatch", "inputs", "gate")["options"];
    expect(options).toEqual(["all", ...Object.keys(GATES)]);
    const env = stepOf(GATES_WORKFLOW, "plan")["env"];
    expect(isRecord(env) ? String(env["GATES"]) : "").toContain(`inputs.gate == 'all' && '${Object.keys(GATES).join(" ")}' || inputs.gate }}`);
  });
});
