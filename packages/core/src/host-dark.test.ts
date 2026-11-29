import { describe, expect, it } from "vitest";
import type { CopyWatch, Report } from "./contracts.ts";
import { DARK_ROUNDS, DARK_WINDOW, darkEndAt, darkSpans, fetchGap, hostSleeps, lastRound, pollPeriod } from "./host-dark.ts";
import { copyDarkAt, copyStages, NO_SYSTEM_LINES, systemReports, type SystemSnapshot } from "./system-reports.ts";
import { unknownKinds } from "./taxonomy.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 0, 5, 0, 0, 0);
// The sleep of the host in each test: six hours.
const SLEEP = 6 * HOUR;

function snapshot(fields: Partial<SystemSnapshot> = {}): SystemSnapshot {
  return { sources: [], health: [], coverage: [], threats: [], period: MINUTE, ...fields };
}

// The reports of the dark spans and of the stage dark. A step and a block give their own lines too.
const darkOf = (reports: readonly Report[]) => reports.filter((report) => report.kind.code === "system.copy.dark");
const codes = (reports: readonly Report[]) => darkOf(reports).map((report) => [report.op, report.kind.code, report.about[0]!.id]);

describe("the poll period and the fetch rounds (AL-236)", () => {
  it("gives the smallest interval of the sources, and the latest fetch round", () => {
    expect(pollPeriod([{ interval: 5 * MINUTE }, { interval: MINUTE }, { interval: HOUR }])).toBe(MINUTE);
    expect(pollPeriod([])).toBeUndefined();
    expect(lastRound({ a: START, b: START + MINUTE })).toBe(START + MINUTE);
    expect(lastRound({})).toBeUndefined();
  });

  it("gives a gap at DARK_ROUNDS poll periods after the last round, and no gap before it", () => {
    expect(DARK_ROUNDS).toBe(3);
    expect(fetchGap(START, START + DARK_ROUNDS * MINUTE - 1, MINUTE)).toBeUndefined();
    expect(fetchGap(START, START + DARK_ROUNDS * MINUTE, MINUTE)).toEqual({ at: START, size: DARK_ROUNDS * MINUTE });
    expect(fetchGap(undefined, START, MINUTE)).toBeUndefined();
    expect(fetchGap(START, START + SLEEP, undefined)).toBeUndefined();
  });
});

describe("the sleeps of a host that sleeps 6 h (AL-236)", () => {
  it("gives a sleep for a forward step of the wall clock: the Linux form", () => {
    // The step comes at the wake. Its time is the time after the step.
    expect(hostSleeps([{ at: START + SLEEP, size: SLEEP }], [], MINUTE)).toEqual([{ at: START, size: SLEEP, causes: ["step"] }]);
    // A step back and a short step are not a sleep.
    expect(hostSleeps([{ at: START, size: -SLEEP }, { at: START, size: 30_000 }], [], MINUTE)).toEqual([]);
  });

  it("gives a sleep for a block of the event loop with no step: the Windows form", () => {
    expect(hostSleeps([], [{ at: START, size: SLEEP }], MINUTE)).toEqual([{ at: START, size: SLEEP, causes: ["block"] }]);
    expect(hostSleeps([], [{ at: START, size: 1_500 }], MINUTE)).toEqual([]);
    expect(hostSleeps([{ at: START + SLEEP, size: SLEEP }], [{ at: START, size: SLEEP }], undefined)).toEqual([]);
  });

  it("merges a block and the gap of the fetch rounds of one sleep into one span", () => {
    const facts = { gaps: [{ at: START - 30_000, size: SLEEP + 90_000 }], steps: [], blocks: [{ at: START, size: SLEEP }], period: MINUTE };
    expect(darkSpans(facts, START + SLEEP + MINUTE)).toEqual([{ at: START - 30_000, size: SLEEP + 90_000, causes: ["fetch", "block"] }]);
    // The span leaves the window DARK_WINDOW after its end.
    const end = START + SLEEP + MINUTE + DARK_WINDOW;
    expect(darkEndAt(darkSpans(facts, START + SLEEP + MINUTE))).toBe(end);
    expect(darkSpans(facts, end - 1)).toHaveLength(1);
    expect(darkSpans(facts, end)).toEqual([]);
  });
});

describe("the system report of the dark spans of this copy (AL-236)", () => {
  it("knows the kind of the report", () => {
    expect(unknownKinds(["system.copy.dark"])).toEqual([]);
  });

  for (const [form, fields] of [
    ["a forward step of 6 h (Linux)", { steps: [{ at: START + SLEEP, size: SLEEP }] }],
    ["a block of 6 h with no step (Windows)", { blocks: [{ at: START, size: SLEEP }] }],
    ["a gap of 6 h of the fetch rounds", { gaps: [{ at: START, size: SLEEP }] }],
  ] as const) {
    it(`tells that this copy did not fetch, for ${form}`, () => {
      const at = START + SLEEP + MINUTE;
      const open = systemReports(NO_SYSTEM_LINES, snapshot(fields), at);
      expect(codes(open.reports)).toEqual([["alert", "system.copy.dark", "this"]]);
      const [report] = darkOf(open.reports);
      expect(report!.headline).toBe(`This copy did not fetch from ${new Date(START).toISOString()} to ${new Date(START + SLEEP).toISOString()}.`);
      expect(report!.parameters["size"]).toEqual([String(SLEEP)]);
      // The same span gives no new report, and the end of the window gives a cancel.
      expect(codes(systemReports(open.lines, snapshot(fields), at + HOUR).reports)).toEqual([]);
      expect(codes(systemReports(open.lines, snapshot(fields), START + SLEEP + DARK_WINDOW).reports)).toEqual([["cancel", "system.copy.dark", "this"]]);
      // With no period, the line stays open.
      expect(codes(systemReports(open.lines, { sources: [], health: [], coverage: [], threats: [], ...fields }, START + SLEEP + DARK_WINDOW).reports)).toEqual([]);
    });
  }

  it("names the copy, and gives an update for a new span", () => {
    const first = systemReports(NO_SYSTEM_LINES, snapshot({ copy: "copy-a", gaps: [{ at: START, size: SLEEP }] }), START + SLEEP);
    expect(first.reports[0]!.about[0]).toMatchObject({ id: "copy-a", label: "Copy copy-a" });
    const later = START + SLEEP + 2 * HOUR;
    const next = systemReports(first.lines, snapshot({ copy: "copy-a", gaps: [{ at: START, size: SLEEP }, { at: later, size: SLEEP }] }), later + SLEEP);
    expect(codes(next.reports)).toEqual([["update", "system.copy.dark", "copy-a"]]);
    expect(next.reports[0]!.parameters["count"]).toEqual(["2"]);
  });

  it("gives no report for a short step or a short block", () => {
    const at = START + HOUR;
    expect(codes(systemReports(NO_SYSTEM_LINES, snapshot({ steps: [{ at, size: 30_000 }], blocks: [{ at, size: 1_500 }] }), at).reports)).toEqual([]);
  });
});

describe("the stage dark of another copy (AL-236)", () => {
  // The maximum age of a read is long, thus the stage unread does not come in these tests.
  const watch = (fields: Partial<CopyWatch> = {}): CopyWatch => ({ copy: "copy-b", skewLimit: 2_000, maxAge: DARK_WINDOW, since: START, ...fields });

  it("reaches dark DARK_ROUNDS poll periods after the last fetch round that the other copy told", () => {
    const told = watch({ read: { at: START, skew: 0, sameConfig: true }, fetched: START, period: MINUTE });
    expect(copyDarkAt(told)).toBe(START + DARK_ROUNDS * MINUTE);
    expect(copyStages(told, START + DARK_ROUNDS * MINUTE - 1)).toEqual([]);
    expect(copyStages({ ...told, read: { at: START + SLEEP, skew: 0, sameConfig: true } }, START + SLEEP)).toEqual(["dark"]);
    // A copy that tells no round or no period has no stage dark.
    expect(copyDarkAt(watch({ fetched: START }))).toBeUndefined();
    expect(copyDarkAt(watch({ period: MINUTE }))).toBeUndefined();
  });

  it("gives an alert for a copy that answers but did not fetch for 6 h, and a cancel at a new round", () => {
    const at = START + SLEEP;
    const dark = watch({ read: { at, skew: 0, sameConfig: true }, fetched: START, period: MINUTE });
    const open = systemReports(NO_SYSTEM_LINES, snapshot({ copies: [dark] }), at);
    expect(codes(open.reports)).toEqual([["alert", "system.copy.dark", "copy-b"]]);
    expect(darkOf(open.reports)[0]!.headline).toBe(`The copy copy-b started no fetch round since ${new Date(START).toISOString()}.`);
    const back = systemReports(open.lines, snapshot({ copies: [{ ...dark, fetched: at }] }), at + 5_000);
    expect(codes(back.reports)).toEqual([["cancel", "system.copy.dark", "copy-b"]]);
  });
});
