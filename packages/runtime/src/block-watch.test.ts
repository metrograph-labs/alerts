import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { describe, expect, it } from "vitest";
import { BLOCK_PHASES, BLOCK_WATCH_LIMITS, blockBufferCells, blockReader, markedAnswers, phasedSteps, phaseRecord, type PassPhase, type PhaseScope, STEP_KEPT, STEP_RECORD, targetWrite, blockWatchSource, blockStep, blockWatchLine, phaseLabel, startBlockWatch, type BlockWatchState } from "./block-watch.ts";
import { timedLogger } from "./output.ts";

const T0 = Date.UTC(2026, 10, 24, 9, 15, 0, 0);

/** This function runs the decision over a list of read times for one heartbeat at 0, and gives the sizes of the lines. */
function linesAt(times: readonly number[], limits?: readonly number[]): (number | undefined)[] {
  let state: BlockWatchState = { beat: 0, told: 0 };
  return times.map((now) => {
    const step = blockStep(state, 0, now, limits);
    state = step.state;
    return step.size;
  });
}

describe("the decision of the watch of long blocks (AL-119)", () => {
  it("gives one line at 10 s and one line at 20 s for one block", () => {
    expect(BLOCK_WATCH_LIMITS).toEqual([10_000, 20_000]);
    expect(linesAt([1_000, 9_999, 10_000, 11_000, 19_000, 20_500, 25_000, 40_000])).toEqual([undefined, undefined, 10_000, undefined, undefined, 20_500, undefined, undefined]);
  });

  it("gives one line for a read that passes two limits", () => {
    expect(linesAt([2_000, 25_000, 26_000])).toEqual([undefined, 25_000, undefined]);
  });

  it("gives no line when the heartbeat comes back, and a new block starts a new count", () => {
    let state: BlockWatchState = { beat: 0, told: 0 };
    const sizes: (number | undefined)[] = [];
    for (const [beat, now] of [[0, 12_000], [12_500, 13_000], [13_000, 14_000], [13_000, 23_000], [13_000, 33_500]] as const) {
      const step = blockStep(state, beat, now);
      state = step.state;
      sizes.push(step.size);
    }
    expect(sizes).toEqual([12_000, undefined, undefined, 10_000, 20_500]);
  });

  it("takes other limits", () => {
    expect(linesAt([100, 200, 300, 450], [200, 400])).toEqual([undefined, 200, undefined, 450]);
  });

  it("writes the line in the format of the log of the runtime", () => {
    const lines: string[] = [];
    const message = 'The event loop of the runtime is blocked for 10 s from 2026-11-24T09:14:50.000Z, in the phase "start: open and fold of the log". The block continues.';
    timedLogger({ wall: fakeWallClock(T0), console: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: (text: unknown) => lines.push(`${String(text)}\n`) } }).log("error", message, {});
    expect(blockWatchLine(T0, 10_000, 2)).toBe(lines[0]);
    expect(blockWatchLine(T0, 2_340, 0)).toContain("blocked for 2.3 s");
  });

  it("names each phase, and an unknown code by its number", () => {
    expect(BLOCK_PHASES.map((_, code) => phaseLabel(code))).toEqual([...BLOCK_PHASES]);
    expect(phaseLabel(BLOCK_PHASES.length)).toBe(`code ${String(BLOCK_PHASES.length)}`);
  });

  // A new phase goes at the end. Thus the code of each phase in an old line stays the same (AL-222).
  it("keeps the code of each phase, and adds the parts of the work after a pass at the end", () => {
    expect(BLOCK_PHASES.indexOf("pass: work after the pass")).toBe(12);
    expect(BLOCK_PHASES.indexOf("loop watch: report of a block")).toBe(38);
    expect(BLOCK_PHASES.slice(39)).toEqual([
      "after pass: keep of the pass",
      "snapshot: due check of the write",
      "snapshot: counts of the log",
      "snapshot: cut of the state",
      "snapshot: start of the write",
      "snapshot: chunk of the write",
      "checkpoint: note of the worker",
      "indicators: signals of the series",
      "indicators: breadth",
      "indicators: histories of the units",
      "indicators: record of the units",
      "status: memory file",
      "pass: events of the up time",
      "delivery: incidents of the merge",
      "delivery: cut of the incidents",
      "delivery: holds of the places",
      "delivery: routes",
      "delivery: route of the incidents",
      "delivery: send limits",
      "delivery: throttle",
      "api: feed",
      "before the view: blocks of the loop",
      "before the view: quotas and stores",
      "before the view: holds and old places",
      "intake: ledger of the drills",
      "intake: ledger of the gaps",
      "intake: record of the news reader",
    ]);
  });

  it("reads the shared buffer with a fake clock", () => {
    const view = new BigInt64Array(new SharedArrayBuffer(16));
    let mono = 5_000;
    const lines: string[] = [];
    Atomics.store(view, 0, 5_000n);
    Atomics.store(view, 1, 4n);
    const read = blockReader({ view, write: (line) => {
        lines.push(line);
      }, mono: () => mono, wall: () => T0 + mono, limits: [10_000, 20_000] });
    for (const step of [1_000, 9_000, 5_000, 5_000, 5_000]) {
      mono += step;
      read();
    }
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('blocked for 10 s from 2026-11-24T09:15:05.000Z, in the phase "run after the good start"');
    expect(lines[1]).toContain("blocked for 20 s");
    // The heartbeat comes back, and the next block gives its own lines.
    Atomics.store(view, 0, BigInt(mono));
    mono += 10_000;
    read();
    expect(lines).toHaveLength(3);
  });

  it("gives a worker source that imports only node:fs and node:worker_threads", () => {
    const source = blockWatchSource();
    expect([...source.matchAll(/^import .* from "([^"]+)";$/gmu)].map((match) => match[1])).toEqual(["node:fs", "node:worker_threads"]);
    expect(source).not.toMatch(/__vite|require\(/u);
  });
});

describe("the worker of the watch of long blocks (AL-119)", () => {
  it("writes a line while a block of the main thread continues, and nothing after its end", async () => {
    const dir = await mkdtemp(join(tmpdir(), "block-watch-"));
    const target = join(dir, "runtime.log");
    const watch = startBlockWatch({ target, limits: [200, 400], beatEvery: 20, readEvery: 20 });
    try {
      await watch.ready;
      watch.phase("start: open and fold of the log");
      // A busy loop blocks the main thread. Only the worker runs.
      const end = performance.now() + 800;
      while (performance.now() < end);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const lines = (await readFile(target, "utf8")).split("\n").filter((line) => line !== "");
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z The event loop of the runtime is blocked for 0\.\d s from .*, in the phase "start: open and fold of the log"\. The block continues\.$/u);
    } finally {
      await watch.stop();
      await watch.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("names the step of a block with within(), and puts back the phase before the step, also after a throw (AL-222)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "block-watch-"));
    const target = join(dir, "runtime.log");
    const watch = startBlockWatch({ target, limits: [200, 400], beatEvery: 20, readEvery: 20 });
    const block = (size: number): void => {
      const end = performance.now() + size;
      while (performance.now() < end);
    };
    const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 300));
    try {
      await watch.ready;
      watch.phase("run after the good start");
      expect(watch.within("pass: view of the state", () => (block(500), 7))).toBe(7);
      await settle();
      expect(() => watch.within("pass: observe step", () => { throw new Error("a fault of the step"); })).toThrow("a fault of the step");
      block(500);
      await settle();
      const lines = (await readFile(target, "utf8")).split("\n").filter((line) => line !== "");
      expect(lines.map((line) => /in the phase "([^"]+)"/u.exec(line)?.[1])).toEqual(["pass: view of the state", "pass: view of the state", "run after the good start", "run after the good start"]);
    } finally {
      await watch.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps a phase that a step sets after the step, and names the work until the next turn (AL-222)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "block-watch-"));
    const target = join(dir, "runtime.log");
    const watch = startBlockWatch({ target, limits: [200, 400], beatEvery: 20, readEvery: 20 });
    const block = (size: number): void => {
      const end = performance.now() + size;
      while (performance.now() < end);
    };
    const settle = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 300));
    try {
      await watch.ready;
      watch.phase("start: service and first pass");
      // The hooks after a pass set the phase of the run inside a step. The phase of the run stays after the step.
      watch.within("pass: work after the pass", () => watch.phase("run after the good start"));
      block(500);
      await settle();
      watch.untilTurn("host: work after an answer");
      block(500);
      await settle();
      block(500);
      await settle();
      const lines = (await readFile(target, "utf8")).split("\n").filter((line) => line !== "");
      const phases = lines.map((line) => /in the phase "([^"]+)"/u.exec(line)?.[1]);
      expect(phases.filter((phase, index) => phase !== phases[index - 1])).toEqual(["run after the good start", "host: work after an answer", "run after the good start"]);
    } finally {
      await watch.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("runs in a fresh Node process that strips the types of this module, as the runtime does", { timeout: 30_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "block-watch-"));
    const target = join(dir, "runtime.log");
    const module = new URL("./block-watch.ts", import.meta.url).href;
    const script = [
      `const { startBlockWatch } = await import(${JSON.stringify(module)});`,
      `const watch = startBlockWatch({ target: ${JSON.stringify(target)}, limits: [200, 400], beatEvery: 20, readEvery: 20 });`,
      "await watch.ready;",
      'watch.phase("run after the good start");',
      "const end = performance.now() + 800;",
      "while (performance.now() < end);",
      "await new Promise((resolve) => setTimeout(resolve, 300));",
      "await watch.stop();",
    ].join("\n");
    try {
      await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", script], { timeout: 25_000 });
      const lines = (await readFile(target, "utf8")).split("\n").filter((line) => line !== "");
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain('in the phase "run after the good start". The block continues.');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("the record of the phases of the main thread (AL-222)", () => {
  /** This function gives a record on a clock that the test moves. */
  const fixture = () => {
    let now = 1_000;
    const record = phaseRecord(() => now);
    return { record, step: (ms: number) => { now += ms; }, now: () => now };
  };

  it("gives each time of a block to the innermost step, and other time to the phase of the runtime", () => {
    const { record, step, now } = fixture();
    record.phase("run after the good start");
    const from = now();
    step(500);
    record.within("pass: view of the state", () => {
      step(3_000);
      record.within("pass: observe step", () => step(1_000));
      step(500);
    });
    step(1_000);
    expect(record.phasesOf(from, now())).toEqual([
      { phase: "pass: view of the state", ms: 3_500 },
      { phase: "run after the good start", ms: 1_500 },
      { phase: "pass: observe step", ms: 1_000 },
    ]);
  });

  it("gives the time to an inner step that starts or ends in the same millisecond as its outer step (AL-300)", () => {
    const { record, step, now } = fixture();
    record.phase("run after the good start");
    const from = now();
    // On 2026-12-03 the first part of the routes part started in the same millisecond as the routes part. The end lines
    // named the outer part for the time of the inner part.
    record.within("delivery: routes", () => {
      record.within("delivery: route of the incidents", () => step(3_000));
      record.within("delivery: send limits", () => step(STEP_KEPT));
      step(300);
    });
    // An inner step with the same start and the same end as its outer step.
    record.within("pass: delivery step", () => record.within("delivery: throttle", () => step(1_000)));
    expect(record.phasesOf(from, now())).toEqual([
      { phase: "delivery: route of the incidents", ms: 3_000 },
      { phase: "delivery: throttle", ms: 1_000 },
      { phase: "delivery: routes", ms: 300 },
      { phase: "delivery: send limits", ms: STEP_KEPT },
    ]);
  });

  it("names each block of a sequence of blocks with no gap (the fault of the ring of heartbeats)", () => {
    const { record, step, now } = fixture();
    record.phase("run after the good start");
    const blocks: [number, number][] = [];
    for (const phase of ["pass: view of the state", "pass: observe step"] as const) {
      const from = now();
      record.within(phase, () => step(3_000));
      blocks.push([from, now()]);
    }
    const from = now();
    step(2_500);
    blocks.push([from, now()]);
    expect(blocks.map(([start, stop]) => record.phasesOf(start, stop)[0]?.phase)).toEqual(["pass: view of the state", "pass: observe step", "run after the good start"]);
  });

  it("keeps no step of less than STEP_KEPT, the last STEP_RECORD steps, and a step that throws", () => {
    const { record, step, now } = fixture();
    record.phase("run after the good start");
    const first = now();
    record.within("pass: delivery step", () => step(STEP_KEPT - 1));
    expect(record.phasesOf(first, now())).toEqual([{ phase: "run after the good start", ms: STEP_KEPT - 1 }]);
    const thrown = now();
    expect(() =>
      record.within("pass: observe step", () => {
        step(1_000);
        throw new Error("a fault");
      }),
    ).toThrow("a fault");
    expect(record.phasesOf(thrown, now())).toEqual([{ phase: "pass: observe step", ms: 1_000 }]);
    for (let index = 0; index < STEP_RECORD; index += 1) record.within("pass: view of the state", () => step(STEP_KEPT));
    // The step that threw left the record. Its time goes to the phase of the runtime.
    expect(record.phasesOf(thrown, thrown + 1_000)).toEqual([{ phase: "run after the good start", ms: 1_000 }]);
  });

  it("keeps an open step of STEP_KEPT or longer until its end, and no shorter open step (AL-222)", () => {
    const { record, step, now } = fixture();
    record.phase("run after the good start");
    const from = now();
    const end = record.open("host: work after an answer");
    step(1_500);
    end();
    const short = record.open("host: work after an answer");
    step(STEP_KEPT - 1);
    short();
    expect(record.phasesOf(from, now())).toEqual([
      { phase: "host: work after an answer", ms: 1_500 },
      { phase: "run after the good start", ms: STEP_KEPT - 1 },
    ]);
  });

  it("names the phases of the start before the phase of the run, and none before the first phase", () => {
    const { record, step, now } = fixture();
    const from = now();
    step(100);
    record.phase("start: open and fold of the log");
    step(2_000);
    record.phase("run after the good start");
    step(400);
    expect(record.phasesOf(from, now())).toEqual([
      { phase: "start: open and fold of the log", ms: 2_000 },
      { phase: "run after the good start", ms: 400 },
      { phase: "none", ms: 100 },
    ]);
  });

  it("counts each read of the worker and each line that the worker did not write", () => {
    const view = new BigInt64Array(new SharedArrayBuffer(blockBufferCells() * 8));
    let mono = 1_000;
    Atomics.store(view, 0, BigInt(mono));
    const fails = Object.assign(new Error("a full pipe"), { code: "EAGAIN" });
    const write = targetWrite(2, () => {
      throw fails;
    });
    const read = blockReader({ view, write, mono: () => mono, wall: () => T0 + mono, limits: [10_000, 20_000] });
    for (let tick = 0; tick < 25; tick += 1) {
      mono += 1_000;
      read();
    }
    expect(Atomics.load(view, 2)).toBe(25n);
    expect(Atomics.load(view, 3)).toBe(2n);
    expect(targetWrite(2, () => undefined)("a line")).toBe(true);
    expect(targetWrite(2, () => {
      throw new Error("a closed target");
    })("a line")).toBe(false);
  });

  it("names the phase of a real block of the main thread after its end", { timeout: 20_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "alerts-phases-"));
    const watch = startBlockWatch({ target: join(dir, "out.log"), beatEvery: 100, readEvery: 100 });
    try {
      await watch.ready;
      watch.phase("run after the good start");
      const start = Number(process.hrtime.bigint() / 1_000_000n);
      watch.within("pass: view of the state", () => {
        const end = Date.now() + 1_500;
        while (Date.now() < end) {
          // A block of the main thread.
        }
      });
      const [first] = watch.phasesOf(start, start + 1_500);
      expect(first?.phase).toBe("pass: view of the state");
      expect(first?.ms).toBeGreaterThan(1_300);
      // The worker reads on its own thread in the block. A heartbeat after the block gives its counts.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const counts = watch.workerOf(start, start + 1_500);
      expect(counts?.reads).toBeGreaterThanOrEqual(10);
      expect(counts?.lost).toBe(0);
    } finally {
      await watch.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("the named steps of a generator and of the answers of a host (AL-222)", () => {
  /** This function gives a scope that keeps the phase of each step. */
  const scope = (): { within: PhaseScope; seen: PassPhase[] } => {
    const seen: PassPhase[] = [];
    return { seen, within: (phase, work) => (seen.push(phase), work()) };
  };

  it("runs each step of the generator inside the scope, and gives its values and its result", () => {
    const { within, seen } = scope();
    function* steps(): Generator<number, string, undefined> {
      yield 1;
      yield 2;
      return "done";
    }
    const named = phasedSteps(within, "shapes: step of the basemap build", steps());
    expect([named.next(), named.next(), named.next()]).toEqual([{ value: 1, done: false }, { value: 2, done: false }, { value: "done", done: true }]);
    expect(seen).toEqual(["shapes: step of the basemap build", "shapes: step of the basemap build", "shapes: step of the basemap build"]);
  });

  it("closes the inner generator at an early return, and gives the error of a step", () => {
    const { within } = scope();
    let closed = 0;
    function* steps(): Generator<number, void, undefined> {
      try {
        yield 1;
        yield 2;
        throw new Error("a fault of a step");
      } finally {
        closed += 1;
      }
    }
    const early = phasedSteps(within, "snapshot: rows of the start snapshot", steps());
    early.next();
    early.return(undefined);
    expect(closed).toBe(1);
    expect(() => [...phasedSteps(within, "snapshot: rows of the start snapshot", steps())]).toThrow("a fault of a step");
    expect(closed).toBe(2);
  });

  it("marks each answer before the work of the caller, and no failed call", async () => {
    const order: string[] = [];
    const call = markedAnswers(async (ok: boolean) => {
      if (!ok) throw new Error("no answer");
      return 7;
    }, () => order.push("note"));
    const value = await call(true);
    order.push("caller");
    expect(value).toBe(7);
    await expect(call(false)).rejects.toThrow("no answer");
    expect(order).toEqual(["note", "caller"]);
  });
});
