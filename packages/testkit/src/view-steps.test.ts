import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { measureViewSteps, OUTLINE_STEPS, VIEW_STEPS, viewStepsVerdict, type ViewStepsRecord } from "./view-steps.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "view-steps-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const record = (change: Partial<ViewStepsRecord> = {}): ViewStepsRecord => ({
  zones: 10,
  blocks: 5,
  passes: 2,
  steps: [...VIEW_STEPS, ...OUTLINE_STEPS].map((step) => ({ step, runs: step === "shapes: step of the basemap build" ? 10 : 2, cpuMs: 4, wallMs: 5 })),
  ...change,
});

describe("the measure of the steps before the view", () => {
  // The test reads no time: the job of the gate does that in CI.
  it("gives a record of each step in each pass, and one step for each outline", { timeout: 60_000 }, async () => {
    const measured = await measureViewSteps(dir, { shapes: 700_000, blocks: 40, passes: 2 });
    expect(existsSync(join(dir, "shapes.sqlite"))).toBe(true);
    expect(measured.zones).toBeGreaterThan(5);
    expect(measured.steps.map((step) => step.step)).toEqual([...VIEW_STEPS, ...OUTLINE_STEPS]);
    expect(viewStepsVerdict(measured, 1e9)).toMatchObject({ ok: true });
  });

  it("refuses a count that is not a whole number", async () => {
    await expect(measureViewSteps(dir, { passes: 0 })).rejects.toThrow(/passes is 0/u);
    await expect(measureViewSteps(dir, { blocks: 1.5 })).rejects.toThrow(/blocks is 1.5/u);
  });

  it("passes a record with each step under the limit, and fails a step above it", () => {
    expect(viewStepsVerdict(record(), 4)).toEqual({ ok: true, text: "gate: pass. Each step has at most 4 ms of work of the thread, and the limit is 4 ms." });
    const steps = record().steps.map((step, index) => (index === 1 ? { ...step, cpuMs: 4.26 } : step));
    expect(viewStepsVerdict(record({ steps }), 4)).toEqual({ ok: false, text: `gate: block. The step "${VIEW_STEPS[1]}" has 4.3 ms of work of the thread. The limit is 4 ms.` });
    expect(() => viewStepsVerdict(record(), Number.NaN)).toThrow(RangeError);
  });

  it("gives no pass to a record that misses a step or an outline", () => {
    expect(viewStepsVerdict(record({ steps: record().steps.slice(1) }), 100)).toMatchObject({ ok: false, text: expect.stringContaining("no read") as string });
    expect(viewStepsVerdict(record({ passes: 3 }), 100)).toMatchObject({ ok: false, text: expect.stringContaining("fewer than 3 passes") as string });
    expect(viewStepsVerdict(record({ zones: 11 }), 100)).toMatchObject({ ok: false, text: expect.stringContaining("fewer than the 11 zones") as string });
  });
});
