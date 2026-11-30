import { supervisorNote } from "@mark1russell7/service/host";
import { describe, expect, it } from "vitest";
import { LOOP_STOPS, LOOP_WINDOW } from "./loop-notice.ts";
import { directReadProblem, loopsAt, loopStopRefusal, runFactsOf, type DirectRead, type RunFacts } from "./loop-deploy.ts";
import type { ReceivedEntries } from "./peers.ts";

const T0 = Date.parse("2026-11-30T05:00:00.000Z");
const MINUTE = 60_000;

const stop = (at: number): string => supervisorNote(at, "warn", "runtime stopped: its liveness probe failed 3 times in sequence, then it exited with the code 1");
const ready = (at: number): string => supervisorNote(at, "info", "runtime is ready");
const line = (at: number, text: string): string => `${new Date(at).toISOString()} ${text}\n`;

const answer = (over: Partial<ReceivedEntries> = {}): ReceivedEntries => ({ page: { entries: [], next: 0 } as unknown as ReceivedEntries["page"], time: T0, configHash: "h", steady: true, ...over });
const good = (copy: string): DirectRead => ({ copy, answer: answer() });
// A copy of an older build gives no steady value: the field is absent.
const olderBuild = (): ReceivedEntries => {
  const { steady, ...rest } = answer();
  void steady;
  return rest;
};

// The loop of the cloud copy on 2026-11-30: a ready start, then a liveness stop, three times in 13 minutes.
const LOOP = ready(T0) + stop(T0 + 6 * MINUTE) + ready(T0 + 7 * MINUTE) + stop(T0 + 8 * MINUTE) + line(T0 + 8 * MINUTE, "The pass ran.") + ready(T0 + 9 * MINUTE) + stop(T0 + 13 * MINUTE);
const NOW = T0 + 14 * MINUTE;

describe("the facts of the runtime from the notes of the supervisor (AL-238)", () => {
  it("gives the times of the stops and of the last ready start, and skips the lines of the runtime", () => {
    expect(runFactsOf(LOOP)).toEqual({ stops: [T0 + 6 * MINUTE, T0 + 8 * MINUTE, T0 + 13 * MINUTE], lastReady: T0 + 9 * MINUTE });
  });

  it("skips a note at the level info that is not a ready start, and a runtime line that quotes a note", () => {
    const text = supervisorNote(T0, "info", "runtime starts again in 1000 ms") + line(T0, "runtime stopped: a quote in a line of the runtime");
    expect(runFactsOf(text)).toEqual({ stops: [], lastReady: null });
  });

  it("ignores the part of a line at the start of a cut text", () => {
    const text = stop(T0).slice(5) + stop(T0 + MINUTE);
    expect(runFactsOf(text, true).stops).toEqual([T0 + MINUTE]);
    expect(runFactsOf("no line break", true)).toEqual({ stops: [], lastReady: null });
  });

  it("reads lines that end with a carriage return", () => {
    expect(runFactsOf(stop(T0).replaceAll("\n", "\r\n")).stops).toEqual([T0]);
  });
});

describe("the loop of the runtime", () => {
  const facts = (stops: readonly number[]): RunFacts => ({ stops, lastReady: null });

  it("loops at LOOP_STOPS stops in LOOP_WINDOW, as the notices of the supervisor", () => {
    const window = Array.from({ length: LOOP_STOPS }, (_, index) => T0 + index * MINUTE);
    const last = window.at(-1) ?? T0;
    expect(loopsAt(facts(window), last)).toBe(true);
    expect(loopsAt(facts(window.slice(1)), last)).toBe(false);
    // The first stop leaves the window.
    expect(loopsAt(facts(window), (window[0] ?? T0) + LOOP_WINDOW)).toBe(false);
  });
});

describe("the rule of a stop of a runtime that loops", () => {
  const facts = runFactsOf(LOOP);

  it("stops a runtime that loops when each other copy reads good", () => {
    expect(loopStopRefusal(facts, NOW, [good("b")], false)).toBeUndefined();
    expect(loopStopRefusal(facts, NOW, [good("b"), { copy: "c", answer: olderBuild() }], false)).toBeUndefined();
  });

  it("refuses a runtime that does not loop", () => {
    expect(loopStopRefusal(runFactsOf(ready(T0) + stop(T0 + MINUTE)), NOW, [good("b")], false)).toContain("does not loop");
    expect(loopStopRefusal(facts, NOW + LOOP_WINDOW, [good("b")], false)).toContain("does not loop");
  });

  it("refuses when another copy does not read good", () => {
    const bad: DirectRead[] = [
      { copy: "b", problem: "it gave no answer" },
      { copy: "c", answer: answer({ steady: false }) },
      { copy: "d", answer: answer({ deployUntil: T0 + MINUTE }) },
    ];
    for (const read of bad) expect(loopStopRefusal(facts, NOW, [good("a"), read], false)).toContain(`copies ${read.copy} (`);
    // A deploy mark that ended on the clock of the copy is no deploy.
    expect(directReadProblem({ copy: "e", answer: answer({ deployUntil: T0 - 1 }) })).toBeUndefined();
  });

  it("needs alone for a host with no other copy", () => {
    expect(loopStopRefusal(facts, NOW, [], false)).toContain("--alone");
    expect(loopStopRefusal(facts, NOW, [], true)).toBeUndefined();
  });
});
