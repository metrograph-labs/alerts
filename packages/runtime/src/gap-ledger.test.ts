import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChannelId, SourceId } from "@mark1russell7/alerts";
import { embeddedProcess, service } from "@mark1russell7/service";
import { ms, seconds } from "@procedures/client";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAckIntake } from "./ack-intake.ts";
import { envelope, type RefusalKind, type RuntimeEvent } from "./events.ts";
import { createGapLedger, GAP_LEDGER_DAYS, GAP_LEDGER_MAX_DAYS, UPTIME_GAPS_REFUSAL, uptimeGapsCall } from "./gap-ledger-call.ts";
import { EXPLAINED_SHARE, GAP_LEDGER_MAX, gapLedger, readGapLedger, type GapFacts, type GapLedger, type GapLedgerInput } from "./gap-ledger.ts";
import { jointDownTime } from "./joint.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { runtimeHost } from "./procedures-host.ts";
import { TELL_TOKEN_LENGTH } from "./tell-intake.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 3, 4, 17, 0, 0);
const COPY = "home";
const MACHINE = "webhook" as ChannelId;
const PUSH = "pushover" as ChannelId;
const CHECKS: GapLedgerInput["checks"] = [
  { check: "joint", settle: 5 * MINUTE, ignores: [MACHINE] },
  { check: COPY, settle: 0 },
];

let folder: string;
let path: string;
let log: RuntimeLog;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "alerts-gap-ledger-"));
  path = join(folder, "runtime.sqlite");
  log = openRuntimeLog(path);
});
afterEach(() => {
  log.close();
  rmSync(folder, { recursive: true, force: true });
});

const write = (...events: readonly RuntimeEvent[]): void => void log.appendAll(events, () => undefined);

// The two flips of one gap, as the watch of a check writes them. The down flip comes 6 minutes after the last ping.
const gap = (start: number, end: number, check: string = COPY): RuntimeEvent[] => [
  { ...envelope("flip", `flip:${check}:${String(start + 6 * MINUTE)}:down`, end + MINUTE), check, up: false, flipAt: start + 6 * MINUTE, spanStart: start },
  { ...envelope("flip", `flip:${check}:${String(end)}:up`, end + MINUTE), check, up: true, flipAt: end },
];
const started = (at: number): RuntimeEvent => ({ ...envelope("started", `started:${String(at)}`, at), run: String(at) });
const dark = (from: number, to: number): RuntimeEvent => ({ ...envelope("dark", `dark:${String(to)}`, to), from });
const step = (at: number, size: number): RuntimeEvent => ({ ...envelope("clock", `clock:${String(at)}`, at), size });
const block = (at: number, size: number): RuntimeEvent => ({ ...envelope("loop", `loop:${String(at)}`, at), size });
const refused = (at: number, retryAt: number, channel: ChannelId, kind: RefusalKind = "auth"): RuntimeEvent => ({ ...envelope("refused", `refused:${channel}:${String(at)}`, at), key: "secret-key", channel, kind, retryAt });
const delivered = (at: number, channel: ChannelId): RuntimeEvent => ({ ...envelope("delivery", `delivery:${channel}:${String(at)}`, at), delivery: { key: `key-${String(at)}`, incident: "incident-1", person: "person-1", channel, level: "notice", at, state: "accepted", receipt: {} } }) as unknown as RuntimeEvent;
// One fetch round in each minute, with two sources.
const fetches = (from: number, to: number, failed: boolean): RuntimeEvent[] =>
  Array.from({ length: Math.floor((to - from) / MINUTE) * 2 }, (_, index) => {
    const at = from + Math.floor(index / 2) * MINUTE + (index % 2) * SECOND;
    return { ...envelope("fetch", `fetch:${String(at)}`, at), record: { source: `source-${String(index % 2)}` as SourceId, at, took: 10, fresh: 0, fatal: 0, ...(failed ? { failure: { kind: "network", message: "no route" } } : {}) }, reports: [], problems: [] } as unknown as RuntimeEvent;
  });

const ledgerOf = (from: number, to: number, more: Partial<GapLedgerInput> = {}): GapLedger => readGapLedger(path, { copy: COPY, checks: CHECKS, from, to, period: MINUTE, ...more });
const at = (day: number): number => T0 + day * DAY;

describe("the ledger of the gaps", () => {
  it("gives each gap its cause from the records of the copy, with the time that each cause covers", () => {
    write(
      ...gap(at(0), at(0) + 30 * MINUTE),
      dark(at(0), at(0) + 29 * MINUTE),
      started(at(0) + 28 * MINUTE),
      ...gap(at(1), at(1) + 8 * HOUR),
      step(at(1) + 8 * HOUR - MINUTE, 8 * HOUR - MINUTE),
      ...gap(at(2), at(2) + 20 * MINUTE),
      block(at(2), 18 * MINUTE),
      ...gap(at(3), at(3) + 20 * MINUTE),
      dark(at(3), at(3) + 19 * MINUTE),
      ...gap(at(4), at(4) + 60 * MINUTE),
      ...fetches(at(4) - 10 * MINUTE, at(4), false),
      ...fetches(at(4), at(4) + 58 * MINUTE, true),
      ...fetches(at(4) + 58 * MINUTE, at(4) + 80 * MINUTE, false),
      ...gap(at(5), at(5) + 40 * MINUTE),
      refused(at(5), at(5) + 30 * MINUTE, PUSH),
      ...gap(at(6), at(6) + 40 * MINUTE),
      ...fetches(at(6), at(6) + 40 * MINUTE, false),
    );
    const { gaps, checks } = ledgerOf(at(-1), at(7));
    expect(gaps.map((item) => [item.start, item.cause])).toEqual([
      [at(6), "unknown"],
      [at(5), "refused"],
      [at(4), "offline"],
      [at(3), "stalled"],
      [at(2), "blocked"],
      [at(1), "asleep"],
      [at(0), "stopped"],
    ]);
    expect(gaps[6]).toEqual({ check: COPY, start: at(0), end: at(0) + 30 * MINUTE, open: false, cause: "stopped", explained: 28 * MINUTE, causes: [{ cause: "stopped", covers: 28 * MINUTE }] });
    expect(gaps[0]).toMatchObject({ explained: 0, causes: [] });
    const down = (30 + 8 * 60 + 20 + 20 + 60 + 40 + 40) * MINUTE;
    expect(checks).toEqual([
      { check: "joint", down: 0, share: 1, byCause: [], older: 0 },
      {
        check: COPY,
        down,
        share: 1 - down / (8 * DAY),
        byCause: [
          { cause: "asleep", gaps: 1, down: 8 * HOUR },
          { cause: "offline", gaps: 1, down: 60 * MINUTE },
          { cause: "refused", gaps: 1, down: 40 * MINUTE },
          { cause: "unknown", gaps: 1, down: 40 * MINUTE },
          { cause: "stopped", gaps: 1, down: 30 * MINUTE },
          { cause: "blocked", gaps: 1, down: 20 * MINUTE },
          { cause: "stalled", gaps: 1, down: 20 * MINUTE },
        ],
        older: 0,
      },
    ]);
  });

  it("does not explain a long gap with a short fact", () => {
    write(...gap(T0, T0 + 10 * HOUR), dark(T0 + HOUR, T0 + 2 * HOUR), started(T0 + 2 * HOUR), ...fetches(T0 + 3 * HOUR, T0 + 5 * HOUR, true), ...fetches(T0 + 5 * HOUR, T0 + 10 * HOUR, false));
    const [only] = ledgerOf(T0 - DAY, T0 + DAY).gaps;
    expect(only).toMatchObject({ cause: "unknown" });
    // The network was gone for 2 hours after the stop, and the samples find about that time.
    expect(only!.causes.map((cause) => cause.cause)).toEqual(["offline", "stopped"]);
    expect(only!.explained).toBeLessThan(EXPLAINED_SHARE * 10 * HOUR);
  });

  it("counts the wait of the pings after a start only for the check that has it", () => {
    write(...gap(T0, T0 + 8 * MINUTE), ...gap(T0, T0 + 8 * MINUTE, "joint"), started(T0 + MINUTE));
    expect(ledgerOf(T0 - DAY, T0 + DAY).gaps.map((item) => [item.check, item.cause, item.explained])).toEqual([
      [COPY, "unknown", 0],
      ["joint", "stopped", 5 * MINUTE],
    ]);
  });

  it("counts a refusal only for a check that it stops, and only a kind that is a fault", () => {
    write(...gap(T0, T0 + 30 * MINUTE), ...gap(T0, T0 + 30 * MINUTE, "joint"), refused(T0, T0 + 30 * MINUTE, MACHINE), ...gap(at(1), at(1) + 30 * MINUTE), refused(at(1), at(1) + 30 * MINUTE, PUSH, "quiet"));
    expect(ledgerOf(T0 - DAY, at(2)).gaps.map((item) => [item.check, item.start, item.cause])).toEqual([
      [COPY, at(1), "unknown"],
      [COPY, T0, "refused"],
      ["joint", T0, "unknown"],
    ]);
  });

  it("ends a refusal at the next delivery on its channel, and keeps it after a delivery on another channel", () => {
    const start = T0 + 2 * MINUTE;
    write(...gap(start, start + 10 * MINUTE), refused(T0, T0 + 10 * MINUTE, PUSH), delivered(T0 + MINUTE, PUSH), ...fetches(start, start + 10 * MINUTE, true));
    write(...gap(at(1), at(1) + 10 * MINUTE), delivered(at(1), PUSH), refused(at(1), at(1) + 10 * MINUTE, PUSH), delivered(at(1) + MINUTE, MACHINE));
    expect(ledgerOf(T0 - DAY, at(2)).gaps.map((item) => [item.start, item.cause, item.causes.map((cause) => cause.cause)])).toEqual([
      [at(1), "refused", ["refused"]],
      [start, "offline", ["offline"]],
    ]);
  });

  it("cuts a gap at the window, tells an open gap, and reads no other check", () => {
    write(...gap(T0, T0 + 2 * DAY), dark(T0, T0 + 2 * DAY), ...gap(T0 + DAY, T0 + 2 * DAY, "cloud"));
    expect(ledgerOf(T0 + DAY, T0 + 3 * DAY).gaps).toEqual([{ check: COPY, start: T0 + DAY, end: T0 + 2 * DAY, open: false, cause: "stalled", explained: DAY, causes: [{ cause: "stalled", covers: DAY }] }]);
    write(gap(T0 + 3 * DAY, T0 + 4 * DAY)[0]!);
    expect(ledgerOf(T0 + 2 * DAY + 1, T0 + 3 * DAY + HOUR).gaps).toMatchObject([{ start: T0 + 3 * DAY, end: T0 + 3 * DAY + HOUR, open: true }]);
  });

  it("keeps the last gaps of a check, and counts the older gaps", () => {
    write(...Array.from({ length: GAP_LEDGER_MAX + 3 }, (_, index) => gap(T0 + index * HOUR, T0 + index * HOUR + 10 * MINUTE)).flat());
    const { gaps, checks } = ledgerOf(T0 - DAY, T0 + 30 * DAY);
    expect([gaps.length, gaps.at(-1)!.start, checks[1]!.older, checks[1]!.down]).toEqual([GAP_LEDGER_MAX, T0 + 3 * HOUR, 3, (GAP_LEDGER_MAX + 3) * 10 * MINUTE]);
  });

  it("gives the down time of the watch, and splits it over the causes", () => {
    const range = fc.record({ start: fc.integer({ min: 0, max: 5 * DAY }), size: fc.integer({ min: 1, max: 12 * HOUR }) }).map(({ start, size }) => ({ start: T0 + start, end: T0 + start + size }));
    const instant = fc.integer({ min: 0, max: 5 * DAY }).map((offset) => T0 + offset);
    fc.assert(
      fc.property(fc.uniqueArray(instant, { maxLength: 30 }), fc.array(instant, { maxLength: 5 }), fc.array(range, { maxLength: 5 }), fc.array(range, { maxLength: 3 }), (times, starts, spans, failed) => {
        const flips = times.toSorted((a, b) => a - b).map((time, index) => ({ check: COPY, at: time, up: index % 2 === 1 }));
        const facts: GapFacts = { flips, starts, dark: spans, steps: spans.slice(0, 2).map((span) => ({ at: span.end, size: span.end - span.start })), blocks: [], refusals: [], failed: () => failed.toSorted((a, b) => a.start - b.start).slice(0, 1) };
        const window = { from: T0 + DAY, to: T0 + 5 * DAY };
        const { gaps, checks } = gapLedger(facts, { copy: COPY, checks: [{ check: COPY, settle: MINUTE }], period: MINUTE, ...window });
        expect(checks[0]!.down).toBe(jointDownTime({ flips, status: "up", lag: 0, at: window.to, window: window.to - window.from }).down);
        expect(checks[0]!.byCause.reduce((sum, entry) => sum + entry.down, 0)).toBe(checks[0]!.down);
        for (const item of gaps) {
          const size = item.end - item.start;
          expect(item.start >= window.from && item.end <= window.to).toBe(true);
          expect(item.cause === "unknown").toBe(item.explained < EXPLAINED_SHARE * size);
          expect(item.explained).toBeLessThanOrEqual(size);
          for (const cause of item.causes) expect(cause.covers).toBeLessThanOrEqual(item.explained);
        }
      }),
      { numRuns: 200, seed: 20260404 },
    );
  });
});

// Fake tokens. No real value is in this repository.
const TOKENS = { tell: "fake-tell-token-".padEnd(TELL_TOKEN_LENGTH, "0"), ack: "fake-ack-token-".padEnd(TELL_TOKEN_LENGTH, "0") };

describe("the procedure alerts.uptime.gaps on the host of the intake", () => {
  it("gives the ledger with the token of the operator, and no other token gets it", async () => {
    write(...gap(T0 - 40 * DAY, T0 - 40 * DAY + HOUR), ...gap(T0 - DAY, T0 - DAY + HOUR), refused(T0 - DAY, T0 - DAY + HOUR, PUSH));
    const reader = createGapLedger({ now: () => T0, read: async (from, to) => ledgerOf(from, to) });
    const host = runtimeHost({ tell: { intake: { take: () => ({ persons: 0, link: "none" }), drain: () => [] }, token: TOKENS.tell, port: 0, ack: createAckIntake({ acknowledge: () => "unknown" }), ackToken: TOKENS.ack, gaps: reader } });
    const builder = service("gap-ledger-test")
      .readiness({ type: "debounce", interval: seconds(5), failAfter: 3, recoverAfter: 1 })
      .liveness({ type: "window", failAfter: seconds(45) })
      .startup(seconds(10))
      .phase("fail readiness", ms(10))
      .phase("stop intake", ms(500))
      .phase("drain", ms(1000))
      .phase("close transports", ms(500))
      .phase("stop the poller", ms(100))
      .phase("tear down dependencies", ms(500))
      .phase("close the health server", ms(100))
      .cooperativeWindow(ms(500))
      .onRepeatSignal("ignore");
    const life = await host.declare(builder).run({ process: embeddedProcess() });
    try {
      const port = Number(new URL(host.info.endpoints().find((endpoint) => endpoint.type === "http")!.address).port);
      const gaps = uptimeGapsCall({ port, token: TOKENS.tell });
      const answer = await gaps();
      expect(answer).toEqual({ ok: true, ...ledgerOf(T0 - GAP_LEDGER_DAYS * DAY, T0) });
      expect(JSON.stringify(answer)).not.toContain("secret-key");
      const long = await gaps({ days: GAP_LEDGER_MAX_DAYS });
      expect(long.ok && long.gaps.length).toBe(2);
      for (const days of [0, GAP_LEDGER_MAX_DAYS + 1, 1.5]) expect(await gaps({ days })).toEqual({ ok: false, reason: "invalid", message: UPTIME_GAPS_REFUSAL });
      await expect(uptimeGapsCall({ port, token: TOKENS.ack })()).rejects.toThrow();
    } finally {
      await life.shutdown("the test ended");
      expect(await life.done).toBe(0);
    }
  });
});
