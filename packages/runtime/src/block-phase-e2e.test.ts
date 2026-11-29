import { watchEventLoop } from "@mark1russell7/lag/node";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { monoNow, startBlockWatch } from "./block-watch.ts";
import { LOOP_BLOCK_LIMIT, type LoopBlock } from "@mark1russell7/alerts";
import { startLoopWatch } from "./loop-watch.ts";

/** This function holds the main thread for `ms` milliseconds. */
const hold = (ms: number): void => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // A block of the main thread.
  }
};

describe("the phase of a block from the loop watch, as main.ts reads it (AL-222)", () => {
  it("names the time of each phase in a sequence of blocks with no gap, with the default heartbeat", { timeout: 40_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "alerts-phase-e2e-"));
    const watch = startBlockWatch({ target: join(dir, "out.log") });
    const found: { block: LoopBlock; phases: readonly { phase: string; ms: number }[] }[] = [];
    const loop = startLoopWatch({
      watch: watchEventLoop({ limitMs: LOOP_BLOCK_LIMIT }),
      mono: () => performance.now(),
      wall: () => Date.now(),
      onBlock: (block) => {
        const from = monoNow() - (Date.now() - block.at);
        found.push({ block, phases: watch.phasesOf(from, from + block.size) });
      },
    });
    try {
      await watch.ready;
      watch.phase("run after the good start");
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      watch.within("pass: view of the state", () => hold(3_000));
      await new Promise((resolve) => setImmediate(resolve));
      watch.within("pass: observe step", () => hold(2_500));
      await new Promise((resolve) => setImmediate(resolve));
      hold(2_500);
      await new Promise((resolve) => setTimeout(resolve, 6_000));
      loop.read();
      // The loop watch can see two blocks with no gap as one block. Thus the test sums the time of each phase over the blocks.
      const total = new Map<string, number>();
      for (const each of found) for (const share of each.phases) total.set(share.phase, (total.get(share.phase) ?? 0) + share.ms);
      expect(found.length).toBeGreaterThanOrEqual(1);
      expect(total.get("pass: view of the state")).toBeGreaterThan(2_800);
      expect(total.get("pass: observe step")).toBeGreaterThan(2_300);
      expect(total.get("run after the good start")).toBeGreaterThan(2_300);
      // Each block names its longest phase first.
      for (const each of found) expect(each.phases[0]?.ms).toBe(Math.max(...each.phases.map((share) => share.ms)));
    } finally {
      loop.stop();
      await watch.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
