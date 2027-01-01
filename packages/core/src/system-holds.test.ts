import { describe, expect, it } from "vitest";
import type { Coverage, HealthState, PlaceId, Report, SourceDescriptor, SourceHealth, SourceId } from "./contracts.ts";
import { systemHoldSchema } from "./schemas.ts";
import { BLOCKED_HOLD, DEFAULT_SYSTEM_HOLDS, FUNCTION_HOLD, HOLD_PARAMETER, SYSTEM_HOLD, systemHoldOf, type SystemHold } from "./system-holds.ts";
import { coverageHoldAt, DEFAULT_COVERAGE_HOLD, NO_SYSTEM_LINES, systemReports, type SystemLines, type SystemSnapshot } from "./system-reports.ts";

const MINUTE = 60_000;
const T0 = Date.UTC(2027, 0, 1, 3);
const TORNADO = "met.tornado";
const place = "place:a" as PlaceId;

const feed = (id: string): SourceDescriptor => ({
  id: id as SourceId,
  title: `The feed ${id}`,
  origins: ["nws"],
  dependsOn: [`provider:${id}`],
  uses: ["internet"],
  kinds: ["met"],
  coverage: "global",
  transport: "poll",
  interval: MINUTE,
  slowAfter: 10_000,
  auth: "none",
});
const LINE = feed("line");

const healthOf = (state: HealthState, since: number): SourceHealth => ({ source: LINE.id, state, since, reason: "The feed gives no answer." });
const gap = (independent: number): Coverage => ({ place, kind: TORNADO, sources: independent === 0 ? [] : ["radio" as SourceId], independent, proven: true, faults: independent === 0 ? [] : ["provider:radio"], commonResources: [], required: 2 });
const snapshot = (fields: Partial<SystemSnapshot> = {}): SystemSnapshot => ({ sources: [LINE, feed("radio")], health: [], coverage: [], threats: [], holds: DEFAULT_SYSTEM_HOLDS, ...fields });
const grades = (reports: readonly Report[]): unknown[] => reports.map((report) => [report.op, report.severity, report.parameters[HOLD_PARAMETER]?.[0]]);

/** The open lines after a snapshot at a time. */
const after = (fields: Partial<SystemSnapshot>, at: number, lines: SystemLines = NO_SYSTEM_LINES): SystemLines => systemReports(lines, snapshot(fields), at).lines;

describe("the default rules", () => {
  // Each row names the kinds of one default rule, in the order of the rules.
  const KINDS: readonly (readonly [kinds: readonly string[], hold: SystemHold["hold"]])[] = [
    [["system.channel.down", "system.quota.reserve", "system.quota.spent", "system.balance.empty", "system.limit.held", "system.escalation.exhausted"], 0],
    [["system.drill.run", "system.status.daily", "system.place.stale", "system.health.observe-life-safety"], 0],
    [["system.redundancy.stopped"], FUNCTION_HOLD],
    [["system.loop.block"], BLOCKED_HOLD],
    [["system.clock.step", "system.log.recovered", "system.copy.oom"], "digest"],
    [["system.health.failing", "system.health.late", "system.coverage.met.tornado", "system.copy.unread", "system.redundancy.single", "system.quota.low", "system.log.check", "system.store.empty", "system.drift.changed", "system.use.level"], SYSTEM_HOLD],
  ];

  it("gives the hold time of each kind", () => {
    expect(KINDS).toHaveLength(DEFAULT_SYSTEM_HOLDS.length);
    for (const [kinds, hold] of KINDS) for (const kind of kinds) expect(systemHoldOf(DEFAULT_SYSTEM_HOLDS, kind), kind).toBe(hold);
  });

  it("needs each rule: without it, each of its kinds has a different hold time", () => {
    for (const [index, [kinds, hold]] of KINDS.entries()) {
      const others = DEFAULT_SYSTEM_HOLDS.filter((_, rule) => rule !== index);
      for (const kind of kinds) expect(systemHoldOf(others, kind), kind).not.toBe(hold);
    }
  });

  it("applies the first rule with a prefix of the kind, and gives 0 with no such rule", () => {
    expect(systemHoldOf([{ kinds: ["system.health"], hold: "digest" }, ...DEFAULT_SYSTEM_HOLDS], "system.health.failing")).toBe("digest");
    expect(systemHoldOf([], "system.health.failing")).toBe(0);
    expect(systemHoldOf(DEFAULT_SYSTEM_HOLDS, "systematic.fault")).toBe(0);
  });

  it("has rules that the schema accepts, and the schema refuses a kind of a real warning", () => {
    for (const rule of DEFAULT_SYSTEM_HOLDS) expect(systemHoldSchema.safeParse(rule).success).toBe(true);
    for (const bad of [{ kinds: [], hold: 0 }, { kinds: ["met.tornado"], hold: 0 }, { kinds: ["system"], hold: -1 }, { kinds: ["system"], hold: "never" }, { kinds: ["system"] }]) expect(systemHoldSchema.safeParse(bad).success).toBe(false);
  });
});

describe("the hold time of a source that is down", () => {
  const down = { health: [healthOf("failing", T0)] };

  it("is minor in the hold time, and gives one update with the real grade at its end", () => {
    const first = systemReports(NO_SYSTEM_LINES, snapshot(down), T0 + MINUTE);
    expect(grades(first.reports)).toEqual([["alert", "minor", String(T0)]]);
    expect(first.holdAt).toBe(T0 + SYSTEM_HOLD);
    expect(systemReports(first.lines, snapshot(down), T0 + SYSTEM_HOLD - 1).reports).toEqual([]);
    const told = systemReports(first.lines, snapshot(down), T0 + SYSTEM_HOLD);
    expect(grades(told.reports)).toEqual([["update", "moderate", undefined]]);
    expect(told.holdAt).toBeUndefined();
    expect(systemReports(told.lines, snapshot(down), T0 + 2 * SYSTEM_HOLD).reports).toEqual([]);
  });

  it("has its real grade at once with no rules", () => {
    const { holds: _, ...bare } = snapshot(down);
    expect(grades(systemReports(NO_SYSTEM_LINES, bare, T0 + MINUTE).reports)).toEqual([["alert", "moderate", undefined]]);
  });

  it("gives no second message for a line that an older version told", () => {
    const { holds: _, ...bare } = snapshot(down);
    const old = systemReports(NO_SYSTEM_LINES, bare, T0 + MINUTE).lines;
    expect(systemReports(old, snapshot(down), T0 + 2 * MINUTE).reports).toEqual([]);
  });

  it("starts at the first failed read when the reads give it", () => {
    const early = { ...down, down: new Map([[LINE.id, T0 - 10 * MINUTE]]) };
    expect(systemReports(NO_SYSTEM_LINES, snapshot(early), T0).holdAt).toBe(T0 - 10 * MINUTE + SYSTEM_HOLD);
    // The estimate of the first failed read can move. The change of the state keeps the start.
    const moved = { ...down, down: new Map([[LINE.id, T0 + 5 * MINUTE]]) };
    expect(systemReports(NO_SYSTEM_LINES, snapshot(moved), T0 + 6 * MINUTE).holdAt).toBe(T0 + SYSTEM_HOLD);
  });

  it("stays in the digest while the source is up in its clear time", () => {
    const lines = after(down, T0 + MINUTE);
    const up = systemReports(lines, snapshot({ health: [healthOf("healthy", T0 + 55 * MINUTE)] }), T0 + SYSTEM_HOLD + 1);
    expect(up.reports).toEqual([]);
  });

  describe("with an urgent line of the coverage", () => {
    const loss = { health: [healthOf("failing", T0)], down: new Map([[LINE.id, T0]]), coverage: [gap(0)], losses: [{ place, kind: TORNADO, since: T0 }], stops: [{ place, kind: TORNADO, since: T0 }] };
    const candidates = [{ place, kind: TORNADO, sources: [LINE.id, "radio" as SourceId] }];
    // The grades of the health reports after the hold time of a source, for a loss that went to the phone before.
    const own = (fields: Partial<SystemSnapshot>): unknown[] => {
      const lines = after(fields, T0 + DEFAULT_COVERAGE_HOLD, after(fields, T0 + MINUTE));
      return grades(systemReports(lines, snapshot(fields), T0 + 2 * SYSTEM_HOLD).reports.filter((report) => report.kind.code === "system.health.failing"));
    };
    const TOLD = [["update", "moderate", undefined]];

    it("gives no message of its own when the line tells of the loss of its kinds", () => {
      expect(own({ ...loss, candidates })).toEqual([]);
      expect(own({ ...loss, coverageGroups: true, candidates })).toEqual([]);
    });

    it("gives its message when the source is not a part of the loss", () => {
      expect(own({ ...loss, candidates: [{ place, kind: TORNADO, sources: ["radio" as SourceId] }] })).toEqual(TOLD);
      // The source stopped after the message of the loss went out.
      const before = T0 - 30 * MINUTE;
      expect(own({ ...loss, candidates, losses: [{ place, kind: TORNADO, since: before }], stops: [{ place, kind: TORNADO, since: before }] })).toEqual(TOLD);
      // A gap of the configuration has no start.
      const { losses: _, stops: __, ...standing } = loss;
      expect(own({ ...standing, candidates, losses: [] })).toEqual(TOLD);
    });

    it("gives its message when a group of other kinds has a gap that is not of the source", () => {
      const other = (kind: string): Coverage => ({ ...gap(0), kind });
      const fields = {
        ...loss,
        coverageGroups: true,
        coverage: [other("transport.road"), other("transport.rail")],
        losses: [{ place, kind: "transport.road", since: T0 }],
        stops: [{ place, kind: "transport.road", since: T0 }],
        candidates: [{ place, kind: "transport.road", sources: [LINE.id] }],
      };
      expect(own(fields)).toEqual(TOLD);
      expect(own({ ...fields, coverage: [other("transport.road")] })).toEqual([]);
    });
  });
});

describe("the hold time of a loss of the coverage", () => {
  const partial = { coverage: [gap(1)], losses: [{ place, kind: TORNADO, since: T0 }] };
  const full = (stop: number) => ({ coverage: [gap(0)], losses: [{ place, kind: TORNADO, since: T0 }], stops: [{ place, kind: TORNADO, since: stop }] });

  it("is the time of the rule while a source is up, and the time of a full loss while none is up", () => {
    const held = after(partial, T0 + MINUTE);
    expect(systemReports(held, snapshot(partial), T0 + SYSTEM_HOLD - 1).reports).toEqual([]);
    expect(grades(systemReports(held, snapshot(partial), T0 + SYSTEM_HOLD).reports)).toEqual([["update", "severe", undefined]]);
    expect(coverageHoldAt(held, snapshot(partial), T0 + MINUTE)).toContain(T0 + SYSTEM_HOLD);
    expect(grades(systemReports(after(full(T0), T0 + MINUTE), snapshot(full(T0)), T0 + DEFAULT_COVERAGE_HOLD).reports)).toEqual([["update", "severe", undefined]]);
  });

  it("starts at the stop of the last source, and keeps the first estimate of that stop", () => {
    const stop = T0 + 30 * MINUTE;
    const lines = after(full(stop), stop + MINUTE, after(partial, T0 + MINUTE));
    expect(coverageHoldAt(lines, snapshot(full(stop)), stop + MINUTE)).toContain(stop + DEFAULT_COVERAGE_HOLD);
    // After a restart, the reads are some seconds later, and the estimate moves.
    const moved = snapshot(full(stop + 15_000));
    expect(systemReports(lines, moved, stop + DEFAULT_COVERAGE_HOLD - 1).reports).toEqual([]);
    expect(grades(systemReports(lines, moved, stop + DEFAULT_COVERAGE_HOLD).reports)).toEqual([["update", "severe", undefined]]);
  });

  it("is one for the losses of one fault: a loss that leaves a source up is in the message of a full loss", () => {
    const FIRE = "fire.wildfire";
    const both = snapshot({
      coverageGroups: true,
      coverage: [gap(0), { ...gap(1), kind: FIRE }],
      losses: [{ place, kind: TORNADO, since: T0 }, { place, kind: FIRE, since: T0 }],
      stops: [{ place, kind: TORNADO, since: T0 }],
    });
    const held = systemReports(NO_SYSTEM_LINES, both, T0 + MINUTE).lines;
    const told = systemReports(held, both, T0 + DEFAULT_COVERAGE_HOLD);
    expect(told.reports.filter((report) => report.severity === "severe").map((report) => report.parameters["kinds"])).toEqual([[FIRE, TORNADO]]);
    expect(systemReports(told.lines, both, T0 + SYSTEM_HOLD).reports).toEqual([]);
    // A loss with a different start is a different fault. It keeps its own hold time.
    const later = { ...both, losses: [{ place, kind: TORNADO, since: T0 }, { place, kind: FIRE, since: T0 + MINUTE }] };
    const first = systemReports(systemReports(NO_SYSTEM_LINES, later, T0 + MINUTE).lines, later, T0 + DEFAULT_COVERAGE_HOLD);
    expect(first.reports.filter((report) => report.severity === "severe").map((report) => report.kind.code)).toEqual([`system.coverage.${TORNADO}`]);
  });

  it("follows a rule of the kind of the group of the dangers to life", () => {
    const holds: readonly SystemHold[] = [{ kinds: ["system.coverage.life-safety"], hold: 0 }, ...DEFAULT_SYSTEM_HOLDS];
    expect(grades(systemReports(NO_SYSTEM_LINES, snapshot({ ...partial, holds }), T0 + MINUTE).reports)).toEqual([["alert", "severe", undefined]]);
  });

  it("ends at once during a threat of the kind", () => {
    const threatened = snapshot({ ...partial, threats: [{ place, kind: TORNADO }] });
    expect(grades(systemReports(NO_SYSTEM_LINES, threatened, T0 + MINUTE).reports)).toEqual([["alert", "severe", undefined]]);
  });
});

describe("the hold time of other notices", () => {
  const block = (at: number, size: number) => ({ at, size });

  it("sends the blocks of the event loop to the phone at 30 seconds in one hour", () => {
    const short = systemReports(NO_SYSTEM_LINES, snapshot({ blocks: [block(T0, 1_000)] }), T0 + MINUTE);
    expect(grades(short.reports)).toEqual([["alert", "minor", String(T0)]]);
    const long = systemReports(short.lines, snapshot({ blocks: [block(T0, 1_000), block(T0 + MINUTE, BLOCKED_HOLD - 1_000)] }), T0 + 3 * MINUTE);
    expect(grades(long.reports)).toEqual([["update", "moderate", undefined]]);
  });

  it("never sends a stop for lack of memory to the phone", () => {
    const memory = { floor: 1, hold: 0, kills: [{ at: T0, count: 1 }] };
    const first = systemReports(NO_SYSTEM_LINES, snapshot({ memory }), T0);
    expect(first.reports[0]).toMatchObject({ kind: { code: "system.copy.oom" }, severity: "minor", urgency: "future", parameters: { [HOLD_PARAMETER]: [String(T0)] } });
    expect(first.holdAt).toBeUndefined();
    expect(systemReports(first.lines, snapshot({ memory }), T0 + 20 * SYSTEM_HOLD).reports).toEqual([]);
  });

  it("sends a drift to the phone at its time, also when the check has no read after a restart", () => {
    const check = { name: "daily", since: T0, maxAge: 48 * SYSTEM_HOLD };
    const first = systemReports(NO_SYSTEM_LINES, snapshot({ drift: [{ ...check, read: { at: T0, changes: 1, steps: ["step.one"] } }] }), T0);
    expect(grades(first.reports)).toEqual([["alert", "minor", String(T0)]]);
    expect(grades(systemReports(first.lines, snapshot({ drift: [check] }), T0 + SYSTEM_HOLD).reports)).toEqual([["update", "moderate", undefined]]);
  });

  it("keeps a second recovery of the log in the digest, also when the first one lost no event", () => {
    const whole = { at: T0, quarantine: "q1", kept: 3, lost: 0, whole: true };
    const first = systemReports(NO_SYSTEM_LINES, snapshot({ recoveries: [whole] }), T0);
    const second = systemReports(first.lines, snapshot({ recoveries: [whole, { at: T0 + MINUTE, quarantine: "q2", kept: 2, lost: 1, whole: false }] }), T0 + MINUTE);
    expect(grades(second.reports)).toEqual([["update", "minor", String(T0 + MINUTE)]]);
  });
});
