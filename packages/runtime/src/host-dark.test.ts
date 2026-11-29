import { fakeClock, frameClock, type Cancel, type FakeClock, type WallClock } from "@mark1russell7/algebra/clock";
import { CLOCK_STEP_ABOVE, DARK_ROUNDS, type LoopBlock, type PlaceId, type SourceId, type SourceProcedures, type WatchedPlace } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import type { RuntimeEvent } from "./events.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { openRuntime } from "./runtime.ts";
import { rebuild } from "./state.ts";

const T0 = Date.UTC(2026, 3, 1, 18, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// The sleep of the host in each test: six hours.
const SLEEP = 6 * HOUR;
const API = "api" as SourceId;
const PLACE: WatchedPlace = { id: "place:a" as PlaceId, codes: [{ system: "ugc", code: "XXZ001" }], bufferKm: 0 };

/** A wall clock on a monotonic clock. A step changes the wall clock only. The timers wait monotonic time. */
function steppingWall(monotonic: FakeClock): WallClock & { step(size: number): void } {
  let offset = 0;
  return {
    time: "wall",
    now: () => monotonic.now() + offset,
    after: (ms: number, run: () => void): Cancel => monotonic.after(ms, run),
    step(size) {
      offset += size;
    },
  };
}

// A source that polls each minute and gives no observation.
function quietSource(): SourceProcedures {
  return {
    describe: () => ({
      id: API,
      title: "The source api",
      origins: ["nws"],
      dependsOn: ["provider:api"],
      uses: ["internet", "dns", "power"],
      kinds: ["met"],
      coverage: [{ type: "code", system: "ugc", code: "XXZ001" }],
      transport: "poll",
      interval: MINUTE,
      slowAfter: 10_000,
      auth: "none",
    }),
    fetch: async () => ({ ok: true, observations: [], complete: true }),
    map: () => ({ reports: [], problems: [] }),
  };
}

// A runtime on a frame clock with the step limit of the instance, and the blocks of the event loop of `blocks`.
function open(log: RuntimeLog, start: number, blocks: () => readonly LoopBlock[] = () => []) {
  const monotonic = fakeClock(start);
  const wall = steppingWall(monotonic);
  const clock = frameClock(wall, monotonic, { driftLimit: CLOCK_STEP_ABOVE });
  const runtime = openRuntime({
    log,
    clock,
    sources: [quietSource()],
    watch: () => ({ places: [PLACE], kinds: ["met"] }),
    view: { places: [PLACE], kinds: ["met"], expectations: [], delay: { quantile: 0.9, level: 0.9 } },
    run: "run-0",
    blocks,
  });
  return { monotonic, wall, runtime };
}

const events = (log: RuntimeLog): RuntimeEvent[] => [...log.read()];
// The headlines of the system reports of the dark spans of this copy.
const darkHeadlines = (state: ReturnType<ReturnType<typeof open>["runtime"]["state"]>): string[] =>
  state.merge.reports.filter((entry) => entry.kind.code === "system.copy.dark").map((entry) => entry.headline);

describe("the dark spans of a host that sleeps 6 h (AL-236)", () => {
  it("tells a sleep of a Linux host: a forward step of the wall clock of 6 h, with no gap of the fetch rounds", async () => {
    const log = openRuntimeLog(":memory:");
    try {
      const t = open(log, T0);
      await t.runtime.pass();
      // The monotonic clock stops in a Linux sleep. Thus the wake gives only a step of the wall clock.
      t.wall.step(SLEEP);
      const pass = await t.runtime.pass();
      expect(pass.stepped).toBe(SLEEP);
      // The step moved the fetch records, thus the pass writes no gap.
      expect(events(log).filter((event) => event.type === "dark")).toEqual([]);
      expect(darkHeadlines(t.runtime.state())).toEqual([`This copy did not fetch from ${new Date(T0).toISOString()} to ${new Date(T0 + SLEEP).toISOString()}.`]);
      expect(t.runtime.state().lines.open["dark"]).toBeDefined();
      expect(rebuild(events(log), t.runtime.config)).toEqual(t.runtime.state());
    } finally {
      log.close();
    }
  });

  it("tells a sleep of a Windows host: a block of the event loop of 6 h and a late pass, with no step", async () => {
    const log = openRuntimeLog(":memory:");
    try {
      let blocks: readonly LoopBlock[] = [];
      const t = open(log, T0, () => blocks);
      await t.runtime.pass();
      // The monotonic clock runs in a Windows sleep. Thus the wake gives a block of the event loop and a late pass, and no step.
      await t.monotonic.advance(SLEEP);
      blocks = [{ at: T0 + 1_000, size: SLEEP - 1_000 }];
      const pass = await t.runtime.pass();
      expect(pass.stepped).toBeUndefined();
      expect(events(log).filter((event) => event.type === "dark")).toMatchObject([{ id: `dark:${String(T0 + SLEEP)}`, time: T0 + SLEEP, from: T0 }]);
      const state = t.runtime.state();
      expect(state.gaps).toEqual([{ at: T0, size: SLEEP }]);
      // The gap and the block are one span.
      expect(darkHeadlines(state)).toEqual([`This copy did not fetch from ${new Date(T0).toISOString()} to ${new Date(T0 + SLEEP).toISOString()}.`]);
      const [dark] = state.merge.reports.filter((entry) => entry.kind.code === "system.copy.dark");
      expect(dark!.parameters["causes"]).toEqual(["fetch", "block"]);
      expect(rebuild(events(log), t.runtime.config)).toEqual(state);
      // The next pass on time writes no gap.
      await t.monotonic.advance(MINUTE);
      await t.runtime.pass();
      expect(events(log).filter((event) => event.type === "dark")).toHaveLength(1);
    } finally {
      log.close();
    }
  });

  it("writes a gap of 6 h between two starts, with no step and no block", async () => {
    const log = openRuntimeLog(":memory:");
    try {
      const first = open(log, T0);
      await first.runtime.pass();
      await first.runtime.close();
      // The second start comes 6 h later. Its frame starts at its own time, thus the time between the starts is not a step.
      const second = open(log, T0 + SLEEP);
      const pass = await second.runtime.pass();
      expect(pass.stepped).toBeUndefined();
      expect(events(log).filter((event) => event.type === "dark")).toMatchObject([{ time: T0 + SLEEP, from: T0 }]);
      expect(darkHeadlines(second.runtime.state())).toHaveLength(1);
      expect(rebuild(events(log), second.runtime.config)).toEqual(second.runtime.state());
    } finally {
      log.close();
    }
  });

  it("writes no gap and no report for passes on time and for a late pass under DARK_ROUNDS poll periods", async () => {
    const log = openRuntimeLog(":memory:");
    try {
      const t = open(log, T0);
      await t.runtime.pass();
      await t.monotonic.advance(MINUTE);
      await t.runtime.pass();
      await t.monotonic.advance(DARK_ROUNDS * MINUTE - 1);
      await t.runtime.pass();
      expect(events(log).filter((event) => event.type === "dark")).toEqual([]);
      expect(darkHeadlines(t.runtime.state())).toEqual([]);
    } finally {
      log.close();
    }
  });
});
