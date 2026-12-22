import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCommand } from "@procedures/shell/command";
import { afterEach, describe, expect, it } from "vitest";
import { BEFORE_VIEW_PHASES, blockCountsLines, readBlockCounts, VERDICT_WINDOW } from "./block-counts.ts";
import { BLOCK_PHASES, blockTally, type BlockPhase } from "./block-watch.ts";
import { memoryStatusPath, memoryStatusText } from "./memory-status.ts";

const READY = Date.UTC(2026, 11, 20, 6);
const CHILD = { rss: 1, heapUsed: 1, heapTotal: 1, external: 1, arrayBuffers: 1, heapLimit: 1 };

/** This function gives the text that the runtime writes, with one block of 3 s for each phase of the list. */
function statusText(phases: readonly BlockPhase[], window: number = VERDICT_WINDOW, ready = true): string {
  const blocks = blockTally();
  for (const phase of phases) blocks.add({ phase, ms: 3_000, at: READY });
  return memoryStatusText({ at: READY + window, startedAt: READY - 60_000, ...(ready ? { readyAt: READY } : {}), child: CHILD, blocks });
}
const read = (text: string) => {
  const counts = readBlockCounts(text);
  if (counts.tag === "err") throw new Error(counts.error);
  return counts.value;
};

const folders: string[] = [];
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("the counts of the long blocks", () => {
  it("knows each step before the view", () => {
    expect(BEFORE_VIEW_PHASES).toEqual(["pass: steps before the view", "before the view: blocks of the loop", "before the view: quotas and stores", "before the view: holds and old places"]);
  });

  it("gives the count and the rate of each phase in the file of the runtime", () => {
    const counts = read(statusText(["api: map", "delivery: routes", "api: map"]));
    expect(counts).toMatchObject({ window: VERDICT_WINDOW, least: 2_000, others: 0, beforeView: 0, verdict: "clear" });
    expect(counts.phases).toEqual([{ phase: "api: map", count: 2, perHour: 1 }, { phase: "delivery: routes", count: 1, perHour: 0.5 }]);
    expect(blockCountsLines(counts)).toEqual([
      "The run is 2.0 h long from its good start to 2026-12-20T08:00:00.000Z. The counts are of blocks over 2 s.",
      "api: map: 2 blocks, 1.0 in one hour.",
      "delivery: routes: 1 block, 0.5 in one hour.",
      "Before the view: 0 blocks. The steps before the view held the loop in no long block.",
    ]);
  });

  it("gives the verdict `blocks` for a block in each step before the view, also in a short run", () => {
    for (const phase of BEFORE_VIEW_PHASES) expect(read(statusText([phase as BlockPhase], 60_000))).toMatchObject({ beforeView: 1, verdict: "blocks" });
  });

  it("gives no clear verdict for a short run, or for a file that does not name each phase", () => {
    expect(read(statusText(["api: map"], VERDICT_WINDOW - 1)).verdict).toBe("short");
    const nine = BLOCK_PHASES.filter((phase) => !BEFORE_VIEW_PHASES.includes(phase)).slice(0, 9);
    expect(read(statusText(nine))).toMatchObject({ others: 1, verdict: "hidden" });
  });

  it("gives a problem for a bad file and for a runtime with no good start", () => {
    expect(readBlockCounts("made-up")).toEqual({ tag: "err", error: "The memory status file is not JSON." });
    expect(readBlockCounts('{"format":2}').tag).toBe("err");
    expect(readBlockCounts(statusText([], VERDICT_WINDOW, false))).toEqual({ tag: "err", error: "The runtime has no good start yet, thus it has no count." });
    expect(readBlockCounts(statusText([], 0)).tag).toBe("err");
  });
});

describe("scripts/block-counts.ts", () => {
  it("reads the file of the home folder, and its exit code is the verdict", async () => {
    const home = mkdtempSync(join(tmpdir(), "alerts-block-counts-"));
    folders.push(home);
    const path = memoryStatusPath(home);
    mkdirSync(dirname(path), { recursive: true });
    const script = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "block-counts.ts");
    const start = (...args: readonly string[]) => runCommand(process.execPath, { args: [script, ...args], env: { ALERTS_HOME: home }, timeout: 30_000 });
    const codes: number[] = [];
    for (const text of [statusText([]), statusText(["pass: steps before the view"]), statusText([], 60_000)]) {
      writeFileSync(path, text);
      codes.push((await start()).exitCode);
    }
    expect(codes).toEqual([0, 1, 3]);
    expect((await start("--what")).exitCode).toBe(2);
    expect((await start(join(home, "no-file.json"))).exitCode).toBe(3);
  }, 120_000);
});
