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
  it("names the phase of each block of a sequence of blocks with the default heartbeat", { timeout: 40_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "alerts-phase-e2e-"));
    const watch = startBlockWatch({ target: join(dir, "out.log") });
    const found: { block: LoopBlock; phase: string | undefined }[] = [];
    const loop = startLoopWatch({
      watch: watchEventLoop({ limitMs: LOOP_BLOCK_LIMIT }),
      mono: () => performance.now(),
      wall: () => Date.now(),
      onBlock: (block) => {
        const from = monoNow() - (Date.now() - block.at);
        found.push({ block, phase: watch.phasesOf(from, from + block.size)[0]?.phase });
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
      console.log(JSON.stringify(found.map((each) => [each.block.size, each.phase])));
      expect(found.map((each) => each.phase)).toEqual(["pass: view of the state", "pass: observe step", "run after the good start"]);
    } finally {
      loop.stop();
      await watch.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
