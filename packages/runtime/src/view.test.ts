import { advanceHealth, DEFAULT_COVERAGE_POLICY, DEFAULT_STATUS_CALM, observeFetch, SHARED_HANDOVER, startHealth, type ChannelId, type CopyWatch, type Expectation, type Lateness, type LimitUse, type PersonId, type PlaceId, type ProviderBalance, type SourceDescriptor, type SourceId, type StatusWatch } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { describe, expect, it } from "vitest";
import { EMPTY_RUNTIME, fold } from "./state.ts";
import { countStatus, STATUS_MESSAGES_METRIC } from "./telemetry.ts";
import { DELAY_LIMITS, downTimes, systemEvent, systemView, type ViewConfig } from "./view.ts";

const EXPECT: Expectation = { id: "api-to-wea", from: "api" as SourceId, to: "wea" as SourceId, when: { statuses: ["actual"] } };
const CONFIG: ViewConfig = { sources: [], places: [], kinds: [], expectations: [EXPECT], delay: DELAY_LIMITS };

describe("the folds of the lateness from one view to the next", () => {
  it("keeps one rule for each policy, thus the next view continues each fold", () => {
    const first = systemView(EMPTY_RUNTIME, CONFIG, 1_000);
    const second = systemView(EMPTY_RUNTIME, CONFIG, 2_000, { folds: first.folds });
    expect(second.folds.get(EXPECT.id)!.limitOf).toBe(first.folds.get(EXPECT.id)!.limitOf);
    expect(second.lateness).toEqual(systemView(EMPTY_RUNTIME, CONFIG, 2_000).lateness);
  });

  it("gives another rule for another policy, thus each fold starts again", () => {
    const first = systemView(EMPTY_RUNTIME, CONFIG, 1_000);
    const other = systemView(EMPTY_RUNTIME, { ...CONFIG, delay: { ...DELAY_LIMITS } }, 2_000, { folds: first.folds });
    expect(other.folds.get(EXPECT.id)!.limitOf).not.toBe(first.folds.get(EXPECT.id)!.limitOf);
  });
});

describe("the facts of a shared account in two copies (AL-62)", () => {
  const T0 = Date.UTC(2026, 10, 15, 12);
  const HOUR = 3_600_000;
  const LOW: ProviderBalance = { provider: "provider:twilio", title: "Twilio", channels: ["twilio-call" as ChannelId], floors: [5], maxAge: 48 * HOUR, since: T0, read: { balance: 1, currency: "USD", at: T0 } };
  const watch = (copy: string, read: number): CopyWatch => ({ copy, skewLimit: 2_000, maxAge: HOUR, since: T0, read: { at: read, skew: 0, sameConfig: true } });
  const lows = (view: ReturnType<typeof systemView>) => view.step.reports.filter((report) => report.kind.code === "system.balance.low").length;

  it("reports a low balance in the copy with the smaller id, and wakes the other copy at the handover", () => {
    const first = systemView(EMPTY_RUNTIME, CONFIG, T0, { balances: [LOW], copy: "copy-a", copies: [watch("copy-b", T0)] });
    expect(lows(first)).toBe(1);
    const second = systemView(EMPTY_RUNTIME, CONFIG, T0, { balances: [LOW], copy: "copy-b", copies: [watch("copy-a", T0)] });
    expect(lows(second)).toBe(0);
    expect(second.wakeAt).toBe(T0 + SHARED_HANDOVER);
    // The first copy is silent past the handover, thus the second copy reports.
    expect(lows(systemView(EMPTY_RUNTIME, CONFIG, T0 + SHARED_HANDOVER, { balances: [LOW], copy: "copy-b", copies: [watch("copy-a", T0)] }))).toBe(1);
  });

  it("reports in each copy with no copy watches, as before", () => {
    expect(lows(systemView(EMPTY_RUNTIME, CONFIG, T0, { balances: [LOW] }))).toBe(1);
    expect(lows(systemView(EMPTY_RUNTIME, CONFIG, T0, { balances: [LOW], copy: "copy-b" }))).toBe(1);
  });
});

describe("the end of the token of a use (AL-231)", () => {
  it("wakes the runtime 14 days before the end, and tells it then", () => {
    const T0 = Date.UTC(2026, 10, 15, 12);
    const DAY = 24 * 3_600_000;
    const use: LimitUse = { id: "github:example/actions", provider: "provider:github", title: "GitHub Actions", levels: [1], maxAge: 90 * DAY, since: T0, read: { month: "2026-11", used: 1, limit: 10, currency: "USD", at: T0, token: { key: "GITHUB_BILLING_TOKEN", ends: T0 + 20 * DAY } } };
    const told = (at: number) => systemView(EMPTY_RUNTIME, CONFIG, at, { uses: [use] });
    expect(told(T0).wakeAt).toBe(T0 + 6 * DAY);
    expect(told(T0).step.reports).toEqual([]);
    expect(told(T0 + 6 * DAY).step.reports.map((report) => report.kind.code)).toEqual(["system.use.token"]);
  });
});

describe("the status messages of a person", () => {
  const DUE = Date.UTC(2026, 6, 1, 13);
  const DAY = 24 * 3_600_000;
  const status: StatusWatch = {
    watch: { person: "person-1" as PersonId, places: ["place-1" as PlaceId], rules: [] },
    status: { daily: { zone: "America/Chicago", time: "08:00" }, changes: true },
    labels: new Map([["place-1" as PlaceId, "Home"]]),
  };
  const WITH: ViewConfig = { ...CONFIG, places: [{ id: "place-1" as PlaceId, codes: [{ system: "ugc", code: "KSC173" }], bufferKm: 5 }], statuses: [status] };
  const statuses = (view: ReturnType<typeof systemView>) => view.step.reports.filter((report) => report.kind.code.startsWith("system.status."));

  it("writes the status of the day to the log one time, wakes at the next one and gives the tracks to the next view", () => {
    const view = systemView(EMPTY_RUNTIME, WITH, DUE);
    expect(statuses(view).map((report) => [report.op, report.kind.code, report.onset])).toEqual([["alert", "system.status.daily", DUE]]);
    expect(view.wakeAt).toBe(DUE + DAY);
    expect([...(view.statusTracks ?? [])].map(([, track]) => track)).toEqual([{ level: "none" }]);
    // The state after the event has the status, thus the next view gives none. This is also the state after a restart.
    const state = fold(EMPTY_RUNTIME, systemEvent(view)!, WITH);
    expect(statuses(systemView(state, WITH, DUE + DEFAULT_STATUS_CALM))).toEqual([]);
    // A person who leaves the configuration gets the end of the line. A copy with no list keeps the line.
    expect(statuses(systemView(state, { ...WITH, statuses: [] }, DUE + 1)).map((report) => report.op)).toEqual(["cancel"]);
    expect(statuses(systemView(state, CONFIG, DUE + 1))).toEqual([]);
  });

  it("counts each new message with its type, and names no person and no place", async () => {
    const reader = new PullMetricReader();
    const meter = new MeterProvider({ readers: [reader] }).getMeter("test");
    const view = systemView(EMPTY_RUNTIME, WITH, DUE);
    countStatus(view.step.reports, meter);
    countStatus(view.step.reports.map((report) => ({ ...report, op: "cancel" as const })), meter);
    const readings = (await collectReadings(reader, DUE)).readings;
    expect(readings.map((reading) => [reading.series, reading.value])).toEqual([[`${STATUS_MESSAGES_METRIC}{alerts.status.type="daily"}`, 1]]);
  });
});

describe("the down times of the sources for the coverage", () => {
  const MINUTE = 60_000;
  const source = (id: string): SourceDescriptor => ({ id: id as SourceId, title: id, origins: ["nws"], dependsOn: [`provider:${id}`], uses: ["internet"], kinds: ["met"], coverage: "global", transport: "poll", interval: MINUTE, slowAfter: 10_000, auth: "none" });
  const failure = { kind: "network", message: "The line is down." } as const;
  // Each source has one read in each minute. The first failed read is at the minute `failsAt`.
  const step = (descriptor: SourceDescriptor, failsAt = Infinity) => {
    let track = startHealth(descriptor.id, 0);
    for (let minute = 0; minute < 10; minute += 1) track = observeFetch(track, { source: descriptor.id, at: minute * MINUTE, took: 0, fresh: 1, fatal: 0, ...(minute < failsAt ? {} : { failure }) }, descriptor).track;
    return advanceHealth(track, 9 * MINUTE, descriptor);
  };
  const late = (to: string, since: number | undefined, state: Lateness["state"] = "late"): Lateness => ({ expectation: `x-${to}-${since}`, from: "a" as SourceId, to: to as SourceId, state, checks: 1, delays: 1, missed: [], ...(since === undefined ? {} : { since }) }) as Lateness;

  it("takes the first failed read of a source that is down, and the first start of the lateness of a source that is late", () => {
    const sources = ["up", "down", "late", "both", "unknown", "early"].map(source);
    const steps = sources.map((entry) => step(entry, entry.id === "down" || entry.id === "both" ? 7 : Infinity));
    const lateness = [late("late", 5 * MINUTE), late("late", 3 * MINUTE), late("both", 2 * MINUTE), late("unknown", undefined), late("early", MINUTE, "met")];
    expect([...downTimes({ sources }, steps, lateness)]).toEqual([["down", 7 * MINUTE], ["late", 3 * MINUTE], ["both", 2 * MINUTE]]);
    // The policy of the coverage tells the states in which a source counts.
    expect([...downTimes({ sources: [sources[0]!], coverage: { ...DEFAULT_COVERAGE_POLICY, up: [] } }, [steps[0]!], [])]).toEqual([["up", 0]]);
  });
});
