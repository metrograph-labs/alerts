/** The plan of the timed gates of a pull request: a change of an input starts its gate, and an unknown path starts each gate. */
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { changedPaths, planBetween, queuedGates, type Api } from "../scripts/gate-plan.ts";
import { closureOf, GATES, GATES_FILE, hasMergeQueue, importsOf, inputsOfEach, LOCK, lockReason, manifestChanges, onlyPlanPins, opaqueImports, planOf, programsOf, type Gate, type LockReader } from "./gate-plan.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ALL = GATES.map(({ id }) => id);

/** The walk reads each module of the gates, so the tests start it one time. */
const INPUTS = inputsOfEach(ROOT);

/** This function gives the gates that a change starts. The lock file changes no package of a gate. */
const startedBy = (...changed: readonly string[]): readonly string[] => [...planOf(INPUTS, changed, () => undefined)].flatMap(([id, reason]) => (reason === undefined ? [] : [id]));

describe("the plan of the gates", () => {
  it("starts no gate for a document, a test, the site, another workflow and a source that no gate fakes", () => {
    expect(startedBy("README.md", "docs/ROADMAP.md", ".changeset/a.md", "packages/core/src/merge.test.ts", "packages/site/src/app.tsx", ".github/workflows/pages.yml", "packages/source-osv/src/map.ts")).toEqual([]);
  });

  it("starts each gate that loads a changed file, and no other gate", () => {
    expect(startedBy("packages/core/src/merge.ts")).toEqual(["faults", "blocks", "merge", "fold", "start-gate"]);
    expect(startedBy("packages/core/src/baseline.ts", "packages/runtime/src/deploy.ts")).toEqual(["faults", "fold", "start-gate"]);
    expect(startedBy("packages/runtime/src/instance.ts")).toEqual(["faults", "blocks", "start-gate"]);
    expect(startedBy("packages/runtime/src/state.ts")).toEqual(["faults", "blocks", "fold", "start-gate"]);
    expect(startedBy("packages/source-nwr/scripts/same-fixture.ts")).toEqual(["nwr"]);
    expect(startedBy("packages/source-gdelt/src/map.ts")).toEqual(["start-gate"]);
    expect(startedBy("packages/testkit/src/two-copies.ts")).toEqual(["faults"]);
    // The channels behind the fault proxy: a change of one starts its own fault case.
    for (const channel of ["channel-sounder", "channel-webhook"]) expect(startedBy(`packages/${channel}/src/index.ts`), channel).toEqual(["faults"]);
    expect(startedBy("packages/testkit/scripts/merge-add.ts")).toEqual(["merge"]);
  });

  it("starts the gates that name a changed file in a string: a fixture, a data file and the program of a child process", () => {
    expect(startedBy("packages/source-nws-api/fixtures/nws-flw.json")).toEqual(["start-gate"]);
    expect(startedBy("packages/core/src/data/priors.json")).toEqual(["faults", "start-gate"]);
    expect(startedBy("packages/testkit/src/kill-life.ts")).toEqual(["faults"]);
  });

  it("starts the gates of a changed workflow and of the start case", () => {
    expect(startedBy(GATES_FILE)).toEqual(["faults", "nwr", "blocks", "merge", "fold"]);
    expect(startedBy(".github/workflows/measure-fold.yml")).toEqual(["fold"]);
    expect(startedBy(".github/workflows/start-gate.yml")).toEqual(["start-gate"]);
    expect(startedBy("capacity-app.json")).toEqual(["start-gate"]);
  });

  it("starts each gate for a path of no known class, and for a change of the plan", () => {
    for (const path of ["tools/new.ts", "packages/core/native/add.c", "packages/new-package/build.rs", "packages/testkit/src/gate-plan.ts", "packages/testkit/scripts/gate-plan.ts"]) expect(startedBy(path), path).toEqual(ALL);
  });

  it("starts a gate whose walk fails, and leaves the other gates", () => {
    const broken: Gate = { id: "broken", workflow: GATES_FILE, jobs: ["no-such-job"] };
    const plan = planOf([...inputsOfEach(ROOT, [broken]), ...INPUTS], ["README.md"], () => undefined, [broken, ...GATES]);
    expect(plan.get("broken")).toContain("no job no-such-job");
    expect([...plan].filter(([, reason]) => reason !== undefined)).toHaveLength(1);
  });

  it("starts each gate of a run with no base commit, and only the gates that the event names", () => {
    const none = (): string => {
      throw new Error("The plan of a run with no base calls no git.");
    };
    expect([...planBetween(none, ROOT, "", "HEAD", undefined, ["faults", "nwr"]).keys()]).toEqual(["faults", "nwr"]);
    expect([...planBetween(none, ROOT, "", "HEAD", undefined, ["blocks"]).values()]).toEqual(["the run has no base commit"]);
  });
});

describe("the gates that wait for the merge queue", () => {
  const PULL = { GITHUB_EVENT_NAME: "pull_request", GITHUB_REPOSITORY: "owner/repo", GITHUB_BASE_REF: "main" };
  const QUEUE = JSON.stringify([{ type: "required_status_checks" }, { type: "merge_queue" }]);

  it("are the gates of the ruleset, for a pull request into a branch with a merge queue", () => {
    const paths: string[] = [];
    const api: Api = (path) => {
      paths.push(path);
      return QUEUE;
    };
    expect(queuedGates(PULL, api)).toEqual(["faults", "nwr", "blocks", "merge", "start-gate"]);
    expect(paths).toEqual(["repos/owner/repo/rules/branches/main?per_page=100"]);
  });

  it("are none for a branch with no merge queue, and none when the read of the rules fails", () => {
    const broken: Api = () => {
      throw new Error("no answer");
    };
    expect(queuedGates(PULL, () => JSON.stringify([{ type: "required_status_checks" }]))).toEqual([]);
    expect(queuedGates(PULL, broken)).toEqual([]);
    expect(queuedGates(PULL, () => "no JSON")).toEqual([]);
  });

  it("are none for each other event, with no read of the rules", () => {
    let reads = 0;
    const api: Api = () => {
      reads += 1;
      return QUEUE;
    };
    for (const event of ["merge_group", "push", "workflow_dispatch"]) expect(queuedGates({ ...PULL, GITHUB_EVENT_NAME: event }, api), event).toEqual([]);
    expect(reads).toBe(0);
  });

  it("need a list of rules with the type of the queue", () => {
    for (const rules of [undefined, {}, { type: "merge_queue" }, [], [null, "merge_queue"]]) expect(hasMergeQueue(rules)).toBe(false);
  });
});

describe("the walk", () => {
  it("reads each form of import that runs, and leaves out a type import and a comment", () => {
    const source = 'import a from "a";\nimport type { B } from "b";\nimport {\n  c,\n} from "./c.ts";\nexport * from "./d.ts";\nimport "e";\n// import f from "f";\ntype G = typeof import("g");\nconst h = await import("h");\nconst o = {\n  import: 1,\n};\n';
    expect(importsOf(source)).toEqual(["a", "./c.ts", "./d.ts", "e", "h"]);
    expect(opaqueImports(source)).toBe(0);
  });

  it("counts an import that it cannot read", () => {
    for (const source of ["const a = await import(name);", 'const a = require("a");', "new Worker(url);"]) expect(opaqueImports(source), source).toBe(1);
  });

  it("goes through the packages of the workspace, and throws for a file that does not exist", () => {
    const { files, npm } = closureOf(ROOT, ["packages/testkit/scripts/merge-add.ts"]);
    expect(files).toContain("packages/core/src/merge.ts");
    expect(npm.get("packages/testkit")).toContain("@mark1russell7/rigor-bench");
    expect(npm.get("packages/core")).toContain("zod");
    expect(() => closureOf(ROOT, ["packages/testkit/scripts/none.ts"])).toThrow("no file");
  });

  it("gives the programs of a job, from the folder of the job, with no comment and no program of another job", () => {
    const text = "jobs:\n  a:\n    steps:\n      # - run: node scripts/no.ts\n      - working-directory: packages/x\n        run: node scripts/one.ts\n  b:\n    steps:\n      - run: node packages/y/scripts/two.ts\n";
    expect(programsOf(text, ["a"])).toEqual(["packages/x/scripts/one.ts"]);
    expect(programsOf(text, ["b"])).toEqual(["packages/y/scripts/two.ts"]);
    expect(() => programsOf(text, ["c"])).toThrow("no job c");
  });
});

describe("the changes that start nothing", () => {
  const npm = new Map([["packages/a", ["x"]]]);

  /** This function gives a reader of a false lock file: the text is the keys of the packages of `packages/a`. */
  const reader = (seen: string[][]): LockReader => ({
    parsePnpmLock: (text) => ({ importers: new Map([["packages/a", { packages: text.split(" ") }]]) }),
    closureChange: (before, after) => {
      const [old, now] = [before, after].map((lock) => [...(lock.importers.get("packages/a")?.packages ?? [])]);
      seen.push(old ?? [], now ?? []);
      return { settings: [], packages: (now ?? []).filter((key) => !(old ?? []).includes(key)).map((purl) => ({ purl })) };
    },
  });

  it("a lock file that changes a tool starts no gate, and a package that the gate imports starts it", () => {
    const seen: string[][] = [];
    expect(lockReason(reader(seen), "x@1 tool@1", "x@1 tool@2", npm)).toBeUndefined();
    expect(seen).toEqual([["x@1"], ["x@1"]]);
    expect(lockReason(reader([]), "x@1 tool@1", "x@2 tool@1", npm)).toBe(`x@2 in ${LOCK}`);
  });

  it("a lock file with no reader, or with no entry of an imported package, starts the gate", () => {
    expect(lockReason(undefined, "x@1", "x@1", npm)).toContain("no reader");
    expect(lockReason(reader([]), "y@1", "y@1", npm)).toContain("the reader failed");
  });

  it("a manifest counts only for a field that Node reads", () => {
    expect(manifestChanges('{"name":"a","version":"1.0.0"}', '{"name":"a","version":"1.0.1","dependencies":{"x":"1"}}')).toBe(false);
    expect(manifestChanges('{"name":"a","main":"a.ts"}', '{"name":"a","main":"b.ts"}')).toBe(true);
    expect(manifestChanges(undefined, '{"name":"a"}')).toBe(true);
  });

  it("a workflow counts, unless only the pins of the plan actions change", () => {
    const pin = (sign: string, action: string, commit: string): string => `${sign}      - uses: mark1russell7/template/.github/actions/${action}@${commit.repeat(40)} # main\n`;
    const changed = (diff: string): readonly string[] => changedPaths((...args) => (args[1] === "--name-only" ? `${GATES_FILE}\n` : diff), "a", "b");
    expect(changed(pin("-", "gate-summary", "a") + pin("+", "gate-summary", "b"))).toEqual([]);
    expect(changed(pin("-", "setup-pnpm", "a") + pin("+", "setup-pnpm", "b"))).toEqual([GATES_FILE]);
    expect(onlyPlanPins(`${pin("-", "changes", "a")}${pin("+", "changes", "b")}+    timeout-minutes: 5\n`)).toBe(false);
    expect(onlyPlanPins("")).toBe(false);
  });
});
