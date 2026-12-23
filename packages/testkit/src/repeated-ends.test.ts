/**
 * The repeated ends of one copy, on fake clocks. A stop plan of rigor-chaos ends the copy `cloud` again and again. The
 * heartbeats, the group of the ends and the outage call are the real code. The outside checks are a model: a check goes
 * down when its last success is older than its period and its grace, or at a `/fail`. Each down calls all the people.
 *
 * The model gives each check the outage call. The real integration of a first check is a setting outside this repository.
 * Thus the count of the calls here is the largest count that the pings can cause.
 */
import {
  assess,
  type ChannelId,
  COPY_SUBJECT,
  type CopyWatch,
  incidents,
  NO_SYSTEM_LINES,
  normalize,
  type PersonId,
  type PersonWatch,
  type Report,
  systemReports,
  type SystemLines,
} from "@mark1russell7/alerts";
import { type OutageList, outageEnded, outageStart } from "@mark1russell7/alerts-channel-twilio";
import { COPY_MAX_AGE, endGroup, type EndGroup, heartbeat, type PassSummary, pingHold, pingTargets } from "@mark1russell7/alerts-runtime";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { stopPlan, stopPlanOf, type StopPlan } from "@mark1russell7/rigor-chaos";
import { random, seedsFrom } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const T0 = Date.UTC(2026, 10, 24, 12);
const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4]);
/** The time between two passes of a copy in the model. */
const PASS = 15 * SECOND;
/** The period plus the grace of a first check and of the loud check. */
const FIRST_LIMIT = 8 * MINUTE;
const LOUD_LIMIT = 15 * MINUTE;
/** The wait before a copy tells that it is steady. */
const STEADY = 5 * MINUTE;

type CopyId = "home" | "cloud";
type CheckId = CopyId | "loud";
/** One run of a copy: from its first pass to its end. */
interface Run {
  readonly from: number;
  readonly to: number;
}

// Fake numbers only: 555-0100 to 555-0199 are numbers of fiction.
const BASE = "https://outage-0000.twil.io";
const LIST: OutageList = {
  version: "v1",
  message: "The alert system is down.",
  people: [{ person: "person-1" as PersonId, to: "+15555550123", chain: { steps: ["twilio-call", "twilio-call"] as ChannelId[] } }],
  repeats: 3,
  ringSeconds: 45,
  maxCalls: 100,
  capWindow: HOUR,
  month: { maxCalls: 250, timeZone: "America/Chicago" },
};

/** The model of one outside check. */
class Check {
  up: boolean | undefined;
  private last = 0;
  readonly downs: number[] = [];
  readonly successes: number[] = [];
  private readonly limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  ping(kind: "success" | "fail", at: number): void {
    if (kind === "fail") return this.down(at);
    this.up = true;
    this.last = at;
    this.successes.push(at);
  }
  tick(at: number): void {
    if (this.up === true && at - this.last > this.limit) this.down(at);
  }
  private down(at: number): void {
    if (this.up !== false) this.downs.push(at);
    this.up = false;
  }
}

/** This function gives the runs of a copy from a stop plan. The copy is away for 9 to 20 minutes after each end, longer than the limit of its check. */
function runsOf(plan: StopPlan, from: number, seed: number): Run[] {
  const r = random(`away-${String(seed)}`);
  let start = from;
  return plan.stops.map(({ at }) => {
    if (!("ms" in at)) throw new Error("The stop has no time.");
    const run = { from: start, to: start + at.ms };
    start = run.to + r.int(9, 20) * MINUTE;
    return run;
  });
}

interface World {
  readonly checks: Readonly<Record<CheckId, Check>>;
  /** The times of the starts of the outage call. */
  readonly calls: readonly number[];
  /** The system reports of `home` about `cloud`. */
  readonly reports: readonly Report[];
}

/** The watch of another copy at a time, from its runs. A copy that runs answers each read. */
function watchAt(copy: CopyId, runs: readonly Run[], at: number): CopyWatch {
  const run = runs.findLast((one) => one.from <= at);
  const base = { copy, skewLimit: 2_000, maxAge: COPY_MAX_AGE, since: T0 };
  if (run === undefined) return base;
  const read = Math.min(at, run.to);
  return {
    ...base,
    read: { at: read, skew: 0, sameConfig: true, lastEnd: { startedAt: run.from, lastLineAt: null, block: null, lastLine: null } },
    ...(read - run.from < STEADY ? { unsteadySince: run.from } : {}),
  };
}

/** This function runs the two copies from `T0` to `end`. With `grouped` false, the copies ping as before the change. */
async function world(runs: Readonly<Record<CopyId, readonly Run[]>>, end: number, grouped = true): Promise<World> {
  const checks: Record<CheckId, Check> = { home: new Check(FIRST_LIMIT), cloud: new Check(FIRST_LIMIT), loud: new Check(LOUD_LIMIT) };
  const calls: number[] = [];
  const reports: Report[] = [];
  let lines: SystemLines = NO_SYSTEM_LINES;
  const clock = fakeWallClock(T0);
  const hooks = new Map<Run, ((pass: PassSummary) => void)[]>();
  const errors: string[] = [];

  const start = (copy: CopyId): ((pass: PassSummary) => void)[] => {
    const other: CopyId = copy === "home" ? "cloud" : "home";
    // The first pass of a start reads the state of the first check before its ping.
    const up = checks[copy].up;
    const readState = up === undefined ? undefined : { at: clock.now(), up };
    const uptime = readState === undefined ? undefined : { at: clock.now(), limit: HOUR, flips: [], windows: [], readState };
    const group: EndGroup | undefined = grouped ? endGroup({ check: { uptime: () => uptime }, copies: () => [watchAt(other, runs[other], clock.now())] }) : undefined;
    const keys: Record<string, string> = { HEALTHCHECKS_PING_URL: `https://hc-ping.com/${copy}`, HEALTHCHECKS_LOUD_PING_URL: "https://hc-ping.com/loud" };
    return pingTargets((key) => keys[key]).map((target) =>
      heartbeat({
        url: target.url,
        clock,
        userAgent: "alerts-testkit (test)",
        successOnly: target.successOnly,
        steadyAfter: target.steadyAfter,
        ...pingHold(target, () => group),
        fetch: async () => {
          checks[target.successOnly ? "loud" : copy].ping("success", clock.now());
          return { status: 200 };
        },
        onError: (message) => errors.push(message),
      }),
    );
  };

  for (let at = T0; at <= end; at += PASS) {
    clock.set(at);
    for (const copy of ["home", "cloud"] as const) {
      const run = runs[copy].find((one) => one.from <= at && at < one.to);
      if (run === undefined) continue;
      let hook = hooks.get(run);
      if (hook === undefined) hooks.set(run, (hook = start(copy)));
      for (const beat of hook) beat({ at, view: { health: [] } });
      if (copy === "home") {
        const step = systemReports(lines, { sources: [], health: [], coverage: [], threats: [], copies: [watchAt("cloud", runs.cloud, at)] }, at);
        lines = step.lines;
        reports.push(...step.reports);
      }
    }
    // The pings of this pass end before the checks read the time.
    await new Promise((resolve) => setImmediate(resolve));
    for (const check of Object.values(checks)) {
      const before = check.downs.length;
      check.tick(at);
      if (check.downs.length > before) {
        const step = outageStart(LIST, BASE, at, []);
        calls.push(...step.actions.filter((action) => action.kind === "call").map(() => at));
      }
    }
  }
  expect(errors).toEqual([]);
  return { checks, calls, reports };
}

const ALWAYS = (end: number): Run => ({ from: T0, to: end + HOUR });
/** The first run of `cloud` is long, thus its first check is up before the ends. */
const FIRST_END = T0 + 2 * HOUR;
/** The seeded ends: 11 runs of 0 to 50 minutes, thus no run ends the incident. */
const endsOf = (seed: number): Run[] => [{ from: T0, to: FIRST_END }, ...runsOf(stopPlan({ within: { ms: 50 * MINUTE }, draws: 8 }, seed), FIRST_END + 10 * MINUTE, seed)];

const WATCHER: PersonWatch = { person: "person-1" as PersonId, places: [], rules: [], subjects: [{ system: COPY_SUBJECT }] };

describe("the repeated ends of one copy", () => {
  it.each(SEEDS)("give one call while the other copy is steady, and a call for each end without the group (seed %i)", async (seed) => {
    const cloud = endsOf(seed);
    const end = cloud.at(-1)!.to + HOUR;
    const runs = { home: [ALWAYS(end)], cloud };
    const { checks, calls } = await world(runs, end);
    expect(calls).toHaveLength(1);
    expect(checks.cloud.downs).toEqual(calls);
    expect(checks.loud.downs).toEqual([]);
    expect(checks.home.downs).toEqual([]);
    // The same ends with no group: this is the fault that the group repairs.
    expect((await world(runs, end, false)).calls.length).toBeGreaterThan(5);
  });

  it.each(SEEDS)("give only low notices for the later ends (seed %i)", async (seed) => {
    const cloud = endsOf(seed);
    const end = cloud.at(-1)!.to + HOUR;
    const { calls, reports } = await world({ home: [ALWAYS(end)], cloud }, end);
    const later = reports.filter((report) => report.op === "alert" && report.sent > calls[0]!);
    // The steady copy tells the later ends. It does not call.
    expect(later.length).toBeGreaterThan(0);
    const levels = later.flatMap((report) => incidents(normalize({ reports: [report] }), report.sent).map((incident) => assess(incident, WATCHER, []).level));
    expect(new Set(levels)).toEqual(new Set(["notice"]));
  });

  it("end their incident after one hour of run, and the next end is a new incident with one call", async () => {
    const plan = stopPlanOf([20 * MINUTE, 90 * MINUTE, 10 * MINUTE].map((ms) => ({ at: { ms }, signal: "SIGKILL" as const })));
    const cloud = [{ from: T0, to: FIRST_END }, ...runsOf(plan, FIRST_END + 10 * MINUTE, 1)];
    const end = cloud.at(-1)!.to + HOUR;
    const { checks, calls } = await world({ home: [ALWAYS(end)], cloud }, end);
    const long = cloud[2]!;
    // The first success after the first end comes one hour after the first pass of the long run.
    expect(checks.cloud.successes.find((at) => at > FIRST_END)).toBeGreaterThanOrEqual(long.from + HOUR);
    expect(checks.cloud.successes.find((at) => at > FIRST_END)).toBeLessThan(long.from + HOUR + 2 * PASS);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBeGreaterThan(long.to);
  });
});

describe("a loss of all the copies in a group", () => {
  it.each(SEEDS)("calls at the same time as with no group, and the call escalates (seed %i)", async (seed) => {
    const cloud = endsOf(seed).slice(0, 5);
    // The two copies end together in the last run of cloud, or while cloud is away. Neither comes back.
    const lost = cloud.at(-1)!.to + random(`lost-${String(seed)}`).int(0, 5) * MINUTE;
    const runs = { home: [{ from: T0 - HOUR, to: lost }], cloud };
    const end = lost + HOUR;
    const { checks, calls } = await world(runs, end);
    const before = await world(runs, end, false);
    expect(checks.home.downs).toEqual(before.checks.home.downs);
    expect(checks.loud.downs).toEqual(before.checks.loud.downs);
    expect(checks.home.downs).toHaveLength(1);
    expect(checks.loud.downs).toHaveLength(1);
    const after = calls.filter((at) => at >= lost);
    expect(after[0]).toBeLessThanOrEqual(lost + FIRST_LIMIT + 2 * PASS);
    expect(checks.loud.downs[0]).toBeLessThanOrEqual(lost + LOUD_LIMIT + 2 * PASS);
    // No person answers the first call: the chain goes to the next step.
    const first = outageStart(LIST, BASE, after[0]!, []).actions[0];
    if (first?.kind !== "call") throw new Error("The start made no call.");
    const params = Object.fromEntries(new URL(first.statusCallback).searchParams);
    expect(outageEnded(LIST, BASE, { ...params, CallStatus: "no-answer" }, after[0]! + MINUTE, []).actions).toMatchObject([{ kind: "call", to: "+15555550123" }]);
  });

  it("ends the group when the steady copy stops its answers, and the next end of the last copy calls at once", async () => {
    const plan = stopPlanOf([20 * MINUTE, 50 * MINUTE].map((ms) => ({ at: { ms }, signal: "SIGKILL" as const })));
    const cloud = [{ from: T0, to: FIRST_END }, ...runsOf(plan, FIRST_END + 10 * MINUTE, 1)];
    const last = cloud.at(-1)!;
    const stopped = last.from + 10 * MINUTE;
    const { checks, calls } = await world({ home: [{ from: T0, to: stopped }], cloud }, last.to + HOUR);
    // The last copy ends its hold one maximum age after the last answer of the other copy.
    const success = checks.cloud.successes.find((at) => at > FIRST_END);
    expect(success).toBeGreaterThanOrEqual(stopped + COPY_MAX_AGE - PASS);
    expect(success).toBeLessThanOrEqual(stopped + COPY_MAX_AGE + 2 * PASS);
    // Then its own end calls again, at its limit. The loud check calls too.
    expect(checks.cloud.downs).toHaveLength(2);
    expect(checks.cloud.downs[1]).toBeLessThanOrEqual(last.to + FIRST_LIMIT + 2 * PASS);
    expect(checks.loud.downs).toHaveLength(1);
    expect(calls.filter((at) => at >= last.to)).toHaveLength(2);
  });

  it("does not hold while the other copy restarts too: each copy pings as before", async () => {
    const plan = stopPlanOf(Array.from({ length: 4 }, () => ({ at: { ms: 20 * MINUTE }, signal: "SIGKILL" as const })));
    const cloud = [{ from: T0, to: FIRST_END }, ...runsOf(plan, FIRST_END + 10 * MINUTE, 1)];
    const home = [{ from: T0, to: FIRST_END - 5 * MINUTE }, ...runsOf(plan, FIRST_END + 6 * MINUTE, 2)];
    const end = Math.max(cloud.at(-1)!.to, home.at(-1)!.to) + HOUR;
    const { checks, calls } = await world({ home, cloud }, end);
    const before = await world({ home, cloud }, end, false);
    expect(checks.cloud.successes).toEqual(before.checks.cloud.successes);
    expect(checks.home.successes).toEqual(before.checks.home.successes);
    expect(calls).toEqual(before.calls);
  });
});
