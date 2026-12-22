/**
 * The filters of the start gate and the Measure fold workflows select each change of the path that they measure
 * (CAP-111, AL-222, ci-trigger-cut-1203).
 *
 * A pull request starts a gate only when it changes a file of the measured path. The start gate measures the start case
 * of `capacity-app.json`, and Measure fold measures the rebuild of a log. Each night both run on main against a fixed
 * base, thus a change that a filter leaves out gets a measure within a day. This test holds the filters. No file of a
 * filter imports a file that the filter leaves out. A change of only the lock file starts both gates.
 *
 * The import check reads the import graph of dependency-cruiser, with the options of `@mark1russell7/boundaries`. These
 * are the parser and the resolver of the boundaries check of the repository. A type-only import does not count, because
 * it is not in the program that runs.
 *
 * The test also holds the cuts of AL-314: a draft runs no start gate and no fold measure, and one job `changes` reads
 * the files for each gate of a workflow. The workflow `gates.yml` holds four gates with one job `changes`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultOptions } from "@mark1russell7/boundaries";
import { matchesGlob } from "@mark1russell7/files";
import { isRecord } from "@mark1russell7/optional/read";
import { parseYaml } from "@procedures/json";
import { cruise } from "dependency-cruiser";
import { describe, expect, it } from "vitest";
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

/** This function gives the patterns of a step of the action changes in the job changes of a workflow. */
const patternsIn = (workflow: unknown, id: string): readonly string[] => {
  const step = stepOf(workflow, id);
  const paths = isRecord(step["with"]) ? step["with"]["paths"] : undefined;
  if (typeof paths !== "string") throw new Error(`The step ${id} has no paths.`);
  return paths.split("\n").map((line) => line.trim()).filter((line) => line !== "");
};

/** This function gives the patterns of a step of the job changes of the start gate workflow. */
const patternsOf = (id: string): readonly string[] => patternsIn(START_WORKFLOW, id);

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
const START = patternsOf("changes");
const FOLD = ((): readonly string[] => {
  const paths = recordIn(FOLD_WORKFLOW, "on", "pull_request")["paths"];
  if (!Array.isArray(paths) || !paths.every((each) => typeof each === "string")) throw new Error("Measure fold has no list of paths.");
  return paths;
})();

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

/** This function gives the relative import closure of some files. */
const closureOf = (entries: readonly string[]): readonly string[] => {
  const seen = new Set<string>();
  const stack = [...entries];
  while (stack.length > 0) {
    const file = stack.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    stack.push(...relativeImportsOf(file));
  }
  return [...seen].sort();
};

/** This function gives each script of the start case of `capacity-app.json`, as a repository path. */
const caseScripts = (): readonly string[] => {
  const scripts: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const each of value) visit(each);
      return;
    }
    if (!isRecord(value)) return;
    const argv = value["argv"];
    const cwd = value["cwd"];
    if (Array.isArray(argv) && typeof cwd === "string") {
      for (const arg of argv) if (typeof arg === "string" && arg.endsWith(".ts")) scripts.push(posix.normalize(posix.join(cwd, arg)));
    }
    for (const each of Object.values(value)) visit(each);
  };
  visit(JSON.parse(readFileSync(join(ROOT, "capacity-app.json"), "utf8")));
  return scripts;
};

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

  it("is a part of the filter of the start gate, thus a change that starts the tail gate also starts the start gate", () => {
    for (const pattern of TAIL) expect(selects(START, pattern), pattern).toBe(true);
  });
});

describe("the filter of the start gate", () => {
  it("selects each file that the start can read: source, the fixture of the fake feeds, the lock file and the case of the app", () => {
    for (const file of ["packages/runtime/src/instance.ts", "packages/source-nws-api/src/fetch.ts", "packages/source-nws-api/fixtures/nws-flw.json", "packages/testkit/src/seed-home.ts", "pnpm-lock.yaml", "capacity-app.json"]) {
      expect(selects(START, file), file).toBe(true);
    }
  });

  it("selects each script of the start case of capacity-app.json", () => {
    const scripts = caseScripts();
    expect(scripts.length).toBeGreaterThanOrEqual(4);
    for (const file of scripts) {
      expect(existsSync(join(ROOT, file)), file).toBe(true);
      expect(selects(START, file), file).toBe(true);
    }
  });

  // ci-trigger-cut-1203: the nightly run measures these files. A pull request that changes only them runs no start gate.
  it("does not select a runtime file after the start, or a source or channel that the fakes of the case do not serve", () => {
    for (const file of ["packages/runtime/src/deploy.ts", "packages/runtime/src/supervise.ts", "packages/runtime/src/main.ts", "packages/source-osv/src/index.ts", "packages/channel-email/src/index.ts"]) {
      expect(selects(START, file), file).toBe(false);
    }
  });

  it("names only files that exist, thus a renamed file breaks this test", () => {
    for (const file of filesOf(START)) expect(existsSync(join(ROOT, file)), file).toBe(true);
  });

  it("selects each file that a selected file imports, thus no file of the start is out of the filter", () => {
    const selected = allSources().filter((file) => selects(START, file));
    expect(selected).toContain("packages/runtime/src/instance.ts");
    for (const file of [...selected, ...caseScripts()]) {
      for (const imported of relativeImportsOf(file)) expect(selects(START, imported), `${file} imports ${imported}`).toBe(true);
    }
  });

  // On 2026-12-02 the gate took 3 runners for each push of a release pull request or a pull request of tests (AL-290).
  it("does not select a document, a change log, a test or a report of an API", () => {
    for (const file of ["packages/core/README.md", "packages/core/CHANGELOG.md", "packages/runtime/src/instance.test.ts", "packages/core/test/api/public-api.txt", "README.md", ".changeset/al290.md"]) {
      expect(selects(START, file), file).toBe(false);
    }
  });

  it("does not count a change of only the version of a package.json, thus the release pull request runs no gate jobs", () => {
    const step = stepOf(START_WORKFLOW, "changes");
    expect(isRecord(step["with"]) ? step["with"]["version-bumps"] : undefined).toBe("skip");
  });
});

describe("the filter of Measure fold", () => {
  // The child of fold-pair.ts measures rebuild of state.ts on a log of openRuntimeLog of log.ts. The core is in the list.
  const ENTRIES = ["packages/runtime/src/state.ts", "packages/runtime/src/log.ts", "packages/testkit/scripts/fold-profile.ts", "packages/testkit/scripts/fold-pair.ts"];

  it("selects each file of the fold and the measure, the core and the lock file", () => {
    for (const file of [...ENTRIES, "packages/testkit/src/seed-store.ts", "packages/testkit/src/cpu-profile.ts", "packages/core/src/merge.ts", "pnpm-lock.yaml"]) {
      expect(selects(FOLD, file), file).toBe(true);
    }
  });

  it("does not select a runtime file outside the fold, a source or a test", () => {
    for (const file of ["packages/runtime/src/deploy.ts", "packages/runtime/src/instance.ts", "packages/source-nws-api/src/fetch.ts", "packages/runtime/src/state.test.ts"]) {
      expect(selects(FOLD, file), file).toBe(false);
    }
  });

  it("names only files that exist, thus a renamed file breaks this test", () => {
    for (const file of filesOf(FOLD)) expect(existsSync(join(ROOT, file)), file).toBe(true);
  });

  it("selects each file that the fold and the measure import", () => {
    const closure = closureOf(ENTRIES);
    expect(closure.length).toBeGreaterThan(ENTRIES.length);
    for (const file of closure) expect(selects(FOLD, file), file).toBe(true);
  });

  // The parent seeds one log, and the base and the head rebuild the same log. Thus a package that only the seed imports
  // changes the work of both arms, not their ratio. The code of the child is the closure of state.ts and log.ts.
  it("give the child a closure that imports no package of the workspace other than the core", () => {
    for (const file of closureOf(ENTRIES.slice(0, 2))) {
      for (const { specifier } of importsOf(file).filter((each) => each.specifier.startsWith("@mark1russell7/alerts"))) {
        expect(specifier === "@mark1russell7/alerts" || specifier.startsWith("@mark1russell7/alerts/"), `${file} imports ${specifier}`).toBe(true);
      }
    }
  });
});

describe("the triggers of the two gates", () => {
  // ci-trigger-cut-1203: a lock file change can change each dependency of the start and of the fold.
  it("start both gates for a pull request that changes only the lock file", () => {
    expect(selects(START, "pnpm-lock.yaml")).toBe(true);
    expect(selects(TAIL, "pnpm-lock.yaml")).toBe(true);
    expect(selects(FOLD, "pnpm-lock.yaml")).toBe(true);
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
    expect(stepOf(START_WORKFLOW, "changes")["if"]).toBe("steps.plan.outputs.start != 'false'");
    // A skipped step gives no output, and the summary needs true or false.
    expect(String(recordAt("jobs", "changes", "outputs")["match"])).toContain("steps.changes.outcome == 'skipped' && 'false'");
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
  it("start the start gate and Measure fold again when a person marks a draft ready for review", () => {
    for (const workflow of [START_WORKFLOW, FOLD_WORKFLOW]) {
      expect(recordIn(workflow, "on", "pull_request")["types"]).toEqual(expect.arrayContaining(["opened", "synchronize", "reopened", "ready_for_review"]));
    }
  });

  it("run no gate job of the start gate and no job of Measure fold on a draft", () => {
    for (const job of ["start-gate", "start-gate-tail"]) expect(conditionOf(START_WORKFLOW, job), job).toContain("!github.event.pull_request.draft");
    for (const job of ["measure", "pair", "pair-verdict"]) expect(conditionOf(FOLD_WORKFLOW, job), job).toContain("!github.event.pull_request.draft");
  });

  // A skip is a pass for a required check. Thus Start gate OK fails on a draft that changes a file of the gate.
  it("fail Start gate OK with the reason on a draft that changes a file of the gate", () => {
    const steps = recordAt("jobs", "summary")["steps"];
    const first = Array.isArray(steps) ? steps[0] : undefined;
    expect(isRecord(first) ? String(first["if"]) : "").toBe("github.event.pull_request.draft && needs.changes.outputs.match == 'true'");
    expect(isRecord(first) ? String(first["run"]) : "").toContain("exit 1");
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

  it("has one job changes with one output for each gate, and no other job of the action changes", () => {
    expect(Object.keys(recordIn(GATES_WORKFLOW, "jobs", "changes", "outputs")).sort()).toEqual(Object.keys(GATES).sort());
    for (const [job, record] of Object.entries(jobs)) {
      if (job === "changes" || !isRecord(record)) continue;
      expect(JSON.stringify(record["steps"] ?? []), job).not.toContain("/actions/changes@");
    }
    for (const gate of Object.keys(GATES)) {
      expect(recordIn(GATES_WORKFLOW, "jobs", "changes", "outputs")[gate]).toBe(`${"${{"} steps.${gate}.outcome == 'skipped' && 'false' || steps.${gate}.outputs.match }}`);
      expect(patternsIn(GATES_WORKFLOW, gate)).toContain(".github/workflows/gates.yml");
    }
  });

  it("keeps the name of each summary check, and gives each summary the output of its own gate", () => {
    const names = Object.values(jobs).filter(isRecord).map((record) => record["name"]).filter((name) => typeof name === "string" && name.endsWith(" OK"));
    expect(names.sort()).toEqual(Object.values(GATES).map((gate) => gate.name).sort());
    for (const [gate, { summary, name, jobs: own }] of Object.entries(GATES)) {
      const record = recordIn(GATES_WORKFLOW, "jobs", summary);
      expect(record["name"]).toBe(name);
      expect(record["if"]).toBe("${{ !cancelled() }}");
      expect(record["needs"]).toEqual(["changes", ...own]);
      const steps = record["steps"];
      const step = Array.isArray(steps) ? steps.find((each) => isRecord(each) && String(each["uses"]).includes("/gate-summary@")) : undefined;
      const needs = isRecord(step) && isRecord(step["with"]) ? String(step["with"]["needs"]) : "";
      expect(needs).toContain(`"match": "${"${{"} needs.changes.outputs.${gate} }}"`);
      expect(needs).toContain(`"result": "${"${{"} needs.changes.result }}"`);
      for (const job of own) {
        expect(needs).toContain(`"${job}": ${"${{"} toJSON(needs.${job}) }}`);
        expect(conditionOf(GATES_WORKFLOW, job)).toBe(`needs.changes.outputs.${gate} == 'true'`);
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
        expression === "needs.changes.result" ? "success" : expression.startsWith("needs.changes.outputs.") ? "false" : JSON.stringify({ result: "skipped", outputs: {} }, null, 2),
      );
      const parsed: unknown = JSON.parse(filled);
      expect(parsed, gate).toEqual({ changes: { result: "success", outputs: { match: "false" } }, ...Object.fromEntries(own.map((job) => [job, { result: "skipped", outputs: {} }])) });
    }
  });

  it("starts Measure blocks and Measure merge on no push, and reads the files of a push for Faults and NWR decoder", () => {
    for (const gate of ["blocks", "merge"]) expect(String(stepOf(GATES_WORKFLOW, gate)["if"])).toContain("github.event_name != 'push'");
    for (const gate of ["faults", "nwr"]) {
      const step = stepOf(GATES_WORKFLOW, gate);
      expect(isRecord(step["with"]) ? step["with"]["push-files"] : undefined).toBe("true");
      const push = recordIn(GATES_WORKFLOW, "on", "push")["paths"];
      for (const pattern of patternsIn(GATES_WORKFLOW, gate)) expect(push, pattern).toContain(pattern);
    }
  });

  it("lets a dispatch name each gate", () => {
    const options = recordIn(GATES_WORKFLOW, "on", "workflow_dispatch", "inputs", "gate")["options"];
    expect(options).toEqual(["all", ...Object.keys(GATES)]);
    for (const gate of Object.keys(GATES)) expect(String(stepOf(GATES_WORKFLOW, gate)["if"])).toContain(`inputs.gate == '${gate}'`);
  });
});
