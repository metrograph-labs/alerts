import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { describe, expect, it } from "vitest";
import { BLOCK_PHASES, BLOCK_RING, BLOCK_WATCH_LIMITS, blockBufferCells, blockReader, ringPhase, blockWatchSource, blockStep, blockWatchLine, phaseLabel, startBlockWatch, type BlockWatchState } from "./block-watch.ts";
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

  it("reads the shared buffer with a fake clock", () => {
    const view = new BigInt64Array(new SharedArrayBuffer(16));
    let mono = 5_000;
    const lines: string[] = [];
    Atomics.store(view, 0, 5_000n);
    Atomics.store(view, 1, 4n);
    const read = blockReader({ view, write: (line) => lines.push(line), mono: () => mono, wall: () => T0 + mono, limits: [10_000, 20_000] });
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

describe("the ring of the phases of the blocks (AL-222)", () => {
  /** This function gives a buffer with a heartbeat at `beat` and the code of a phase. */
  const buffer = (beat: number, phase: number): BigInt64Array => {
    const view = new BigInt64Array(new SharedArrayBuffer(blockBufferCells() * 8));
    Atomics.store(view, 0, BigInt(beat));
    Atomics.store(view, 1, BigInt(phase));
    return view;
  };

  it("names the phase of a block of less than the first limit, after its end", () => {
    const view = buffer(100_000, BLOCK_PHASES.indexOf("pass: observe step"));
    let mono = 100_000;
    const lines: string[] = [];
    const read = blockReader({ view, write: (line) => lines.push(line), mono: () => mono, wall: () => T0 + mono });
    for (const step of [1_000, 1_000, 1_000, 1_000]) {
      mono += step;
      read();
    }
    // The block of 4 s gives no line of the worker, but the ring holds its phase.
    expect(lines).toEqual([]);
    expect(ringPhase(view, 100_400)).toBe(BLOCK_PHASES.indexOf("pass: observe step"));
    // The heartbeat comes back, and the phase goes back. The entry of the block stays.
    Atomics.store(view, 0, BigInt(mono));
    Atomics.store(view, 1, BigInt(BLOCK_PHASES.indexOf("run after the good start")));
    mono += 1_000;
    read();
    expect(ringPhase(view, 100_400)).toBe(BLOCK_PHASES.indexOf("pass: observe step"));
  });

  it("keeps one entry for each block of a sequence of blocks, and gives no phase to a block with no entry", () => {
    const view = buffer(10_000, 0);
    let mono = 10_000;
    const read = blockReader({ view, write: () => undefined, mono: () => mono, wall: () => T0 + mono });
    const codes = [BLOCK_PHASES.indexOf("pass: fetch and fold of a source"), BLOCK_PHASES.indexOf("pass: view of the state"), BLOCK_PHASES.indexOf("pass: delivery step")];
    const starts: number[] = [];
    for (const code of codes) {
      // A heartbeat, then a block of 3 s in the phase.
      Atomics.store(view, 0, BigInt(mono));
      Atomics.store(view, 1, BigInt(code));
      starts.push(mono + 200);
      for (let tick = 0; tick < 3; tick += 1) {
        mono += 1_000;
        read();
      }
    }
    expect(starts.map((start) => ringPhase(view, start))).toEqual(codes);
    expect(ringPhase(view, mono + 60_000)).toBeUndefined();
  });

  it("keeps the last entries of the ring", () => {
    const view = buffer(10_000, 0);
    let mono = 10_000;
    const read = blockReader({ view, write: () => undefined, mono: () => mono, wall: () => T0 + mono });
    const starts: number[] = [];
    for (let block = 0; block < BLOCK_RING + 2; block += 1) {
      Atomics.store(view, 0, BigInt(mono));
      Atomics.store(view, 1, BigInt(block % BLOCK_PHASES.length));
      starts.push(mono + 100);
      mono += 2_000;
      read();
    }
    expect(ringPhase(view, starts[0] ?? 0)).toBeUndefined();
    expect(ringPhase(view, starts[2] ?? 0)).toBe(2);
    expect(ringPhase(view, starts.at(-1) ?? 0)).toBe((BLOCK_RING + 1) % BLOCK_PHASES.length);
  });

  it("names the phase of a real block of the main thread after its end", { timeout: 20_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "alerts-ring-"));
    const watch = startBlockWatch({ target: join(dir, "out.log"), beatEvery: 100, readEvery: 100 });
    try {
      await watch.ready;
      await new Promise((resolve) => setTimeout(resolve, 300));
      const start = Number(process.hrtime.bigint() / 1_000_000n);
      watch.within("pass: view of the state", () => {
        const end = Date.now() + 2_500;
        while (Date.now() < end) {
          // A block of the main thread.
        }
      });
      expect(watch.phaseOf(start)).toBe("pass: view of the state");
    } finally {
      await watch.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
