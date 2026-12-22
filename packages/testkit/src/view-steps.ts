/**
 * This module measures the steps of a pass before the view of the state. On 2026-12-04 these steps held the event loop of a
 * small host for up to 3 s in the first passes after a start. The liveness probe has a time-out of 2 s, thus one such step
 * fails one probe.
 *
 * The fixture has the two loads of that host:
 *
 * - A person watches a place with no position, in states whose outlines are only in the cache file. The start does not read
 *   them, thus the first pass is the first work that can.
 * - The watch of the event loop has many blocks in the last hour.
 *
 * The measure takes the CPU time of the thread in each step, not the wall time. A wait for the disk or for the runner is not
 * the work of the step. The steps that read the outlines after the pass are in the measure too. Thus a change that only moves
 * the long read to a different step does not pass.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AlertConfig, Duration, LoopBlock, PlaceConfig, PlaceId } from "@mark1russell7/alerts";
import { CONFIG_FILE, openMeasuredRuntime, type PhaseScope } from "@mark1russell7/alerts-runtime";
import { SHAPES_FILE } from "@mark1russell7/alerts-shapes-nws";
import { wallClock } from "@mark1russell7/algebra/clock";
import { LIVE_FILES, seedShapes } from "./seed-files.ts";
import { seedHome } from "./seed-home.ts";

/** The steps of a pass before the view of the state, in their order. A measure with no record of one of them is no read. */
export const VIEW_STEPS = ["pass: steps before the view", "before the view: blocks of the loop", "before the view: quotas and stores", "before the view: holds and old places"] as const;

/** The steps after a pass that read the outlines for the basemap. */
export const OUTLINE_STEPS = ["shapes: steps after a pass", "shapes: step of the basemap build"] as const;
const BUILD_STEP = OUTLINE_STEPS[1];

/** The states of the fixture. Their outlines are made up. */
const FIXTURE_STATES = ["KS", "NE", "OK", "MO", "IA", "AR"] as const;

const MINUTE = 60_000;

/** The longest wait for the reads of the outlines, in milliseconds. */
const READ_LIMIT = MINUTE;

/** The options of `measureViewSteps`. */
export interface ViewStepsOptions {
  /** The byte size of the cache of the outlines. Default: the size of one live copy. */
  readonly shapes?: number;
  /** The count of the blocks of the event loop in the last hour. Default: 2000. */
  readonly blocks?: number;
  /** The count of the passes, 1 or more. Default: 4. */
  readonly passes?: number;
  /** The seed of the draws. Default: a fixed name. */
  readonly seed?: number | string;
}

/** The time of one named step in a measure. */
export interface StepTime {
  /** The name of the step. */
  readonly step: string;
  /** The count of the runs of the step. */
  readonly runs: number;
  /** The most CPU time of the thread in one run of the step, in milliseconds. */
  readonly cpuMs: number;
  /** The most wall time of one run of the step, in milliseconds. */
  readonly wallMs: number;
}

/** The result of `measureViewSteps`. */
export interface ViewStepsRecord {
  /** The count of the zones of the fixture. */
  readonly zones: number;
  /** The count of the blocks of the fixture. */
  readonly blocks: number;
  /** The count of the passes. */
  readonly passes: number;
  /** One record for each step of `VIEW_STEPS` and `OUTLINE_STEPS`, in that order. */
  readonly steps: readonly StepTime[];
}

/**
 * This function seeds a home in the empty folder `dir`, opens it with `openMeasuredRuntime`, and gives the time of each step.
 *
 * @throws RangeError when the count of the passes or of the blocks is not a whole number in its range.
 */
export async function measureViewSteps(dir: string, options: ViewStepsOptions = {}): Promise<ViewStepsRecord> {
  const { shapes: bytes = LIVE_FILES.shapes, blocks: count = 2_000, passes = 4, seed = "view-steps" } = options;
  if (!Number.isInteger(passes) || passes < 1) throw new RangeError(`The count of the passes is ${String(passes)}, not a whole number, 1 or more.`);
  if (!Number.isInteger(count) || count < 0) throw new RangeError(`The count of the blocks is ${String(count)}, not a whole number, 0 or more.`);
  const home = await seedHome(dir, { log: 300_000, seed, files: { shapes: 100_000, transit: 100_000 } });
  // The seeded home has outlines of states that no place watches. The fixture has the outlines of the states of its place.
  for (const suffix of ["", "-wal", "-shm"]) rmSync(join(dir, `${SHAPES_FILE}${suffix}`), { force: true });
  const outlines = await seedShapes(dir, { bytes, seed, fetched: home.end, states: FIXTURE_STATES });
  const path = join(dir, CONFIG_FILE);
  const config = JSON.parse(readFileSync(path, "utf8")) as AlertConfig;
  const place: PlaceConfig = { id: "place-states" as PlaceId, label: "States", codes: FIXTURE_STATES.map((code) => ({ system: "state", code })), bufferKm: 0 };
  const watched: AlertConfig = { ...config, places: [...config.places, place], people: config.people.map((person) => ({ ...person, watch: { ...person.watch, places: [...person.watch.places, place.id] } })) };
  writeFileSync(path, JSON.stringify(watched));

  const times = new Map<string, { runs: number; cpuMs: number; wallMs: number }>([...VIEW_STEPS, ...OUTLINE_STEPS].map((step) => [step, { runs: 0, cpuMs: 0, wallMs: 0 }]));
  const phase: PhaseScope = (name, work) => {
    const time = times.get(name);
    // The first steps of the build each read one outline. The later steps are the simplification, with its own gate of the turns.
    if (time === undefined || (name === BUILD_STEP && time.runs >= outlines.zones)) return work();
    const wall = performance.now();
    const cpu = process.threadCpuUsage();
    try {
      return work();
    } finally {
      const used = process.threadCpuUsage(cpu);
      time.runs += 1;
      time.cpuMs = Math.max(time.cpuMs, (used.user + used.system) / 1000);
      time.wallMs = Math.max(time.wallMs, performance.now() - wall);
    }
  };
  const every: Duration = count === 0 ? 0 : (55 * MINUTE) / count;
  const blocks: readonly LoopBlock[] = Array.from({ length: count }, (_, index) => ({ at: Math.round(home.end - 55 * MINUTE + index * every), size: 300 }));
  const measured = await openMeasuredRuntime(dir, { wall: wallClock({ start: home.end }), phase, loopBlocks: () => blocks });
  try {
    for (let at = 1; at < passes; at += 1) await measured.pass();
    // The build reads one outline in each step, before its simplification. The simplification of a whole state takes minutes,
    // and it is not a part of this measure. Thus the close stops the build after the reads.
    const until = performance.now() + READ_LIMIT;
    while (times.get(BUILD_STEP)!.runs < outlines.zones && performance.now() < until) await sleep(20);
  } finally {
    await measured.close();
  }
  return { zones: outlines.zones, blocks: count, passes, steps: [...times].map(([step, time]) => ({ step, ...time })) };
}

/** The verdict of the gate of a measure. */
export interface ViewStepsVerdict {
  readonly ok: boolean;
  /** The line of the verdict for the output of the gate. */
  readonly text: string;
}

const ms = (value: number): string => String(Math.round(value * 10) / 10);

/**
 * This function gives the verdict of a measure. A step above `limitMs` of CPU time of the thread fails the gate. A step
 * before the view with fewer runs than passes also fails it, and so does a build with fewer steps than outlines. A gate that
 * cannot read the case is no pass.
 */
export function viewStepsVerdict(record: ViewStepsRecord, limitMs: number): ViewStepsVerdict {
  if (!(limitMs > 0)) throw new RangeError(`The limit is ${String(limitMs)}, not a number of milliseconds above 0.`);
  const long = record.steps.filter((step) => step.cpuMs > limitMs);
  if (long.length > 0) return { ok: false, text: `gate: block. ${long.map((step) => `The step "${step.step}" has ${ms(step.cpuMs)} ms of work of the thread.`).join(" ")} The limit is ${ms(limitMs)} ms.` };
  const missing = VIEW_STEPS.filter((name) => (record.steps.find((step) => step.step === name)?.runs ?? 0) < record.passes);
  if (missing.length > 0) return { ok: false, text: `gate: no read. These steps ran in fewer than ${String(record.passes)} passes: ${missing.join(", ")}.` };
  const reads = record.steps.find((step) => step.step === BUILD_STEP)?.runs ?? 0;
  if (reads < record.zones) return { ok: false, text: `gate: no read. The build of the basemap has ${String(reads)} steps, fewer than the ${String(record.zones)} zones of the fixture.` };
  return { ok: true, text: `gate: pass. Each step has at most ${ms(Math.max(...record.steps.map((step) => step.cpuMs)))} ms of work of the thread, and the limit is ${ms(limitMs)} ms.` };
}
