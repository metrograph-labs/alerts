/**
 * The start gate workflow selects its tail gate for each change of the start path (CAP-111, AL-222).
 *
 * The tail gate starts the runtime from an old snapshot with a tail of events, and then starts the same home again. Its
 * jobs take approximately 25 min more than the start gate. Thus it runs each night on main, and for a pull request that
 * changes a file of its filter. This test holds the filter. A change of the start path selects the tail gate. A change
 * of a source does not select it. Each pattern names a file that exists.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { matchesGlob } from "@mark1russell7/files";
import { isRecord } from "@mark1russell7/optional/read";
import { parseYaml } from "@procedures/json";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const WORKFLOW = parseYaml(readFileSync(join(ROOT, ".github/workflows/start-gate.yml"), "utf8"));

/** This function gives the record at a path of keys of the workflow, or throws when a key is missing. */
const recordAt = (...keys: readonly string[]): Record<string, unknown> => {
  let value: unknown = WORKFLOW;
  for (const key of keys) {
    if (!isRecord(value)) throw new Error(`The workflow has no record at ${keys.join(".")}.`);
    value = value[key];
  }
  if (!isRecord(value)) throw new Error(`The workflow has no record at ${keys.join(".")}.`);
  return value;
};

/** This function gives the patterns of the changes step of a job. */
const patternsOf = (job: string): readonly string[] => {
  const steps = recordAt("jobs", job)["steps"];
  const step = Array.isArray(steps) ? steps.find((each) => isRecord(each) && each["id"] === "changes") : undefined;
  const paths = isRecord(step) && isRecord(step["with"]) ? step["with"]["paths"] : undefined;
  if (typeof paths !== "string") throw new Error(`The job ${job} has no changes step with paths.`);
  return paths.split("\n").map((line) => line.trim()).filter((line) => line !== "");
};

/** This function gives the patterns of the changes step of a job, or `undefined` when the job has no such step. */
const patternsOrNone = (job: string): readonly string[] | undefined => {
  try {
    return patternsOf(job);
  } catch {
    return undefined;
  }
};

/** This function tells if a file selects a job, with the rule of on.pull_request.paths: the last pattern that matches a file decides. */
const selects = (patterns: readonly string[], file: string): boolean =>
  patterns.reduce((match, pattern) => (pattern.startsWith("!") ? (matchesGlob(file, pattern.slice(1)) ? false : match) : matchesGlob(file, pattern) || match), false);

const TAIL = patternsOf("tail-changes");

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

  it("is a part of the filter of the start gate, thus a change that starts the tail gate also starts the start gate", () => {
    const start = patternsOf("changes");
    for (const pattern of TAIL) expect(selects(start, pattern), pattern).toBe(true);
  });
});

describe("the filter of the start gate", () => {
  const START = patternsOf("changes");

  it("selects each file that the start can read: source, fixtures, the lock file and the case of the app", () => {
    for (const file of ["packages/runtime/src/instance.ts", "packages/source-nws-api/src/fetch.ts", "packages/core/fixtures/burst-2026-11-18.json", "packages/testkit/src/seed-home.ts", "pnpm-lock.yaml", "capacity-app.json"]) {
      expect(selects(START, file), file).toBe(true);
    }
  });

  // On 2026-12-02 the gate took 3 runners for each push of a release pull request or a pull request of tests (AL-290).
  it("does not select a document, a change log, a test or a report of an API", () => {
    for (const file of ["packages/core/README.md", "packages/core/CHANGELOG.md", "packages/runtime/src/instance.test.ts", "packages/core/test/api/public-api.txt", "README.md", ".changeset/al290.md"]) {
      expect(selects(START, file), file).toBe(false);
    }
  });

  it("does not count a change of only the version of a package.json, thus the release pull request runs no gate jobs", () => {
    const steps = recordAt("jobs", "changes")["steps"];
    const step = Array.isArray(steps) ? steps.find((each) => isRecord(each) && each["id"] === "changes") : undefined;
    expect(isRecord(step) && isRecord(step["with"]) ? step["with"]["version-bumps"] : undefined).toBe("skip");
  });
});

describe("the jobs of the start gate workflow", () => {
  it("run the tail gate each night on main, and the start gate only for a pull request or a dispatch", () => {
    const schedule = recordAt("on")["schedule"];
    expect(Array.isArray(schedule) && schedule.length).toBe(1);
    expect(recordAt("jobs", "start-gate")["if"]).toContain("github.event_name != 'schedule'");
    expect(recordAt("jobs", "start-gate-tail")["if"]).not.toContain("schedule");
  });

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
    expect(recordAt("jobs", "summary")["needs"]).toEqual(["changes", "tail-changes", "start-gate", "start-gate-tail"]);
  });

  // On 2026-11-30 the summary failed on the skip of start-gate-tail when tail-changes found no file (PR 713). The input
  // changes of the summary covers only the job changes. Thus each job behind another filter must be in allow-skip.
  it("let the summary pass the skip of each job that a filter other than the job changes selects", () => {
    const jobs = recordAt("jobs");
    const filters = Object.keys(jobs).filter((job) => job !== "changes" && patternsOrNone(job) !== undefined);
    const needs = recordAt("jobs", "summary")["needs"];
    const filtered = (Array.isArray(needs) ? needs : []).filter((job): job is string => {
      if (typeof job !== "string" || !isRecord(jobs[job])) return false;
      const own = jobs[job]["needs"];
      const list = Array.isArray(own) ? own : [own];
      return list.some((need) => typeof need === "string" && filters.includes(need));
    });
    expect(filtered).toEqual(["start-gate-tail"]);
    const steps = recordAt("jobs", "summary")["steps"];
    const step = Array.isArray(steps) ? steps.find((each) => isRecord(each) && String(each["uses"]).includes("/gate-summary@")) : undefined;
    const allowed = isRecord(step) && isRecord(step["with"]) ? String(step["with"]["allow-skip"] ?? "").split(/\s+/) : [];
    for (const job of filtered) expect(allowed, job).toContain(job);
  });
});
