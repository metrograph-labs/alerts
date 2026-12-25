import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DRILL_KIND, type Acknowledgment, type ChannelId, type Delivery, type DrillConfig, type PersonId, type Report, type ReportId } from "@mark1russell7/alerts";
import { embeddedProcess, service } from "@mark1russell7/service";
import { ms, seconds } from "@procedures/client";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAckIntake } from "./ack-intake.ts";
import { createDrillLedger, DRILL_LEDGER_DAYS, DRILL_LEDGER_MAX_DAYS, DRILL_RUNS_REFUSAL, drillRunsCall } from "./drill-ledger-call.ts";
import { drillLedger, readDrillFacts, type DrillLedger, type DrillLedgerInput } from "./drill-ledger.ts";
import { drillRunOf } from "./drills.ts";
import { envelope, type RuntimeEvent } from "./events.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { runtimeHost } from "./procedures-host.ts";
import { rebuild } from "./state.ts";
import { TELL_TOKEN_LENGTH } from "./tell-intake.ts";

const MINUTE = 60_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 3, 4, 17, 0, 0);
const COPY = "home";
const PERSON = "person-1" as PersonId;
const PUSH = "pushover" as ChannelId;
const CALL = "twilio-voice" as ChannelId;
const WINDOW = { zone: "America/Chicago", start: "11:00", end: "17:00" };
const PUSH_DRILL: DrillConfig = { id: "push-daily", person: PERSON, path: { kind: "channel", channel: PUSH }, every: 20 * 60 * MINUTE, window: WINDOW, ackWithin: 30 * MINUTE };
const CALL_DRILL: DrillConfig = { ...PUSH_DRILL, id: "call-weekly", path: { kind: "channel", channel: CALL }, every: 6 * DAY };
const DRILLS = [PUSH_DRILL, CALL_DRILL];

let folder: string;
let path: string;
let log: RuntimeLog;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "alerts-drill-ledger-"));
  path = join(folder, "runtime.sqlite");
  log = openRuntimeLog(path);
});
afterEach(() => {
  log.close();
  rmSync(folder, { recursive: true, force: true });
});

/** The facts of one run in a test. Each time counts from the start of the run. */
interface Run {
  readonly drill?: DrillConfig;
  readonly at: number;
  readonly copy?: string;
  readonly demand?: true;
  readonly report?: false;
  readonly sent?: number;
  readonly on?: ChannelId;
  readonly acked?: number;
  readonly via?: Acknowledgment["via"];
}

// The events of one run, as the passes of the runtime write them. The report is a part of a report: the ledger reads no other field.
function eventsOf(run: Run): RuntimeEvent[] {
  const { drill = PUSH_DRILL, at, copy = COPY } = run;
  const name = `${copy}:${drill.id}:${String(at)}`;
  const incident = `run:${name}` as ReportId;
  const report = { id: incident, kind: { code: `${DRILL_KIND}.run`, label: "Drill" }, onset: at, parameters: { drill: [drill.id], copy: [copy] } } as unknown as Report;
  const channel = run.on ?? drill.path.channel;
  const delivery: Delivery = { key: `send:${name}`, incident, level: "life-safety", person: PERSON, channel, step: 0, at: at + (run.sent ?? 0) };
  const acknowledgment: Acknowledgment = { incident, level: "life-safety", person: PERSON, at: at + (run.acked ?? 0), via: run.via ?? channel };
  return [
    run.demand === true ? { ...envelope("drill-demand", `drill-demand:${name}`, at), drill: drill.id, copy } : { ...envelope("drill", `drill:${name}`, at), drill: drill.id, copy },
    ...(run.report === false ? [] : [{ ...envelope("system", `system:${name}`, at), reports: [report], observations: [] }]),
    ...(run.sent === undefined ? [] : [{ ...envelope("delivery", `delivery:${name}`, delivery.at), delivery }]),
    ...(run.acked === undefined ? [] : [{ ...envelope("acknowledgment", `ack:${name}`, acknowledgment.at), acknowledgment }]),
  ];
}

const write = (...runs: readonly Run[]): void => void log.appendAll(runs.flatMap(eventsOf), () => undefined);
const ledgerOf = (from: number, to: number, more: Partial<DrillLedgerInput> = {}): DrillLedger => {
  const window = { copy: COPY, from, to };
  return drillLedger(readDrillFacts(path, window), { ...window, drills: DRILLS, ...more });
};

describe("the ledger of the drills", () => {
  it("gives each run of the window with its send, its acknowledgment, the time between them and its verdict", () => {
    write(
      { at: T0 - 40 * DAY, sent: 1000, acked: 5000 },
      { at: T0 - 3 * DAY, sent: 2000, acked: 62_000 },
      { at: T0 - 2 * DAY, sent: 2000 },
      { at: T0 - DAY, sent: 2000, acked: 31 * MINUTE, via: "link" },
      { drill: CALL_DRILL, at: T0 - DAY + MINUTE, demand: true, report: false },
      { drill: CALL_DRILL, at: T0 - 10 * MINUTE, sent: 3000 },
    );
    const ledger = ledgerOf(T0 - 30 * DAY, T0);
    expect(ledger.runs).toEqual([
      { drill: "call-weekly", channel: CALL, start: "schedule", at: T0 - 10 * MINUTE, sent: T0 - 10 * MINUTE + 3000, verdict: "pending" },
      { drill: "call-weekly", channel: CALL, start: "demand", at: T0 - DAY + MINUTE, verdict: "failed", why: "no-send" },
      { drill: "push-daily", channel: PUSH, start: "schedule", at: T0 - DAY, sent: T0 - DAY + 2000, acked: T0 - DAY + 31 * MINUTE, via: "link", answered: 31 * MINUTE - 2000, verdict: "failed", why: "late-ack" },
      { drill: "push-daily", channel: PUSH, start: "schedule", at: T0 - 2 * DAY, sent: T0 - 2 * DAY + 2000, verdict: "failed", why: "no-ack" },
      { drill: "push-daily", channel: PUSH, start: "schedule", at: T0 - 3 * DAY, sent: T0 - 3 * DAY + 2000, acked: T0 - 3 * DAY + 62_000, via: PUSH, answered: MINUTE, verdict: "passed" },
    ]);
    expect(ledger.paths).toEqual([
      { drill: "push-daily", channel: PUSH, passed: 1, failed: 2, pending: 0, lastPassed: T0 - 3 * DAY },
      { drill: "call-weekly", channel: CALL, passed: 0, failed: 1, pending: 1 },
    ]);
    expect(JSON.stringify(ledger)).not.toContain(PERSON);
  });

  it("counts no acknowledgment and no send that does not test the path", () => {
    write(
      { at: T0, sent: 1000, acked: 5000, via: "ui" },
      { at: T0 + DAY, sent: 1000, acked: 5000, via: CALL },
      // The message of another channel has the link. Its push does not test the path of the drill.
      { at: T0 + 2 * DAY, on: CALL, sent: 1000, acked: 5000, via: "link" },
    );
    expect(ledgerOf(T0, T0 + 3 * DAY).runs.map((run) => run.why)).toEqual(["no-send", "no-ack", "no-ack"]);
  });

  it("reads only the runs of its copy, and gives an entry for a drill with no run", () => {
    write({ at: T0, copy: "cloud", sent: 1000, acked: 5000 });
    expect(ledgerOf(T0 - DAY, T0 + DAY)).toEqual({ copy: COPY, from: T0 - DAY, to: T0 + DAY, runs: [], paths: DRILLS.map((drill) => ({ drill: drill.id, channel: drill.path.channel, passed: 0, failed: 0, pending: 0 })) });
  });

  it("does not give the report of the next run to a run with no report", () => {
    write({ at: T0, report: false }, { at: T0 + DAY, sent: 1000, acked: 5000 });
    expect(ledgerOf(T0, T0 + 2 * DAY).runs.map((run) => [run.at, run.verdict, run.why])).toEqual([
      [T0 + DAY, "passed", undefined],
      [T0, "failed", "no-send"],
    ]);
  });

  it("takes the acknowledgment of the last run from the state, for one that another copy took", () => {
    write({ at: T0 - DAY, sent: 1000 }, { at: T0, sent: 1000 });
    const last = () => ({ drill: PUSH_DRILL.id, at: T0, acked: T0 + 9000 });
    const { runs } = ledgerOf(T0 - DAY, T0 + DAY, { drills: [PUSH_DRILL], last });
    expect(runs.map((run) => [run.verdict, run.answered])).toEqual([["passed", 8000], ["failed", undefined]]);
  });

  it("gives the last run of each list of runs as the state gives it", () => {
    let passed = 0;
    fc.assert(
      fc.property(fc.array(fc.record({ gap: fc.integer({ min: 1, max: 3 }), sent: fc.option(fc.integer({ min: 0, max: 40 * MINUTE }), { nil: undefined }), acked: fc.option(fc.integer({ min: 0, max: 60 * MINUTE }), { nil: undefined }), via: fc.constantFrom<Acknowledgment["via"]>(PUSH, "link", "ui"), demand: fc.boolean() }), { minLength: 1, maxLength: 8 }), (list) => {
        const file = join(folder, `${String((passed += 1))}.sqlite`);
        const own = openRuntimeLog(file);
        let at = T0;
        const events = list.flatMap((run) => {
          at += run.gap * DAY;
          return eventsOf({ at, via: run.via, ...(run.demand ? { demand: true } : {}), ...(run.sent === undefined ? {} : { sent: run.sent }), ...(run.acked === undefined ? {} : { acked: run.acked }) });
        });
        own.appendAll(events, () => undefined);
        const window = { copy: COPY, from: T0, to: at + DAY };
        const { runs } = drillLedger(readDrillFacts(file, window), { ...window, drills: [PUSH_DRILL] });
        own.close();
        expect(runs.length).toBe(list.length);
        const state = drillRunOf(rebuild(events, { sources: [] }), COPY, PUSH_DRILL);
        expect({ at: runs[0]!.at, acked: runs[0]!.acked }).toEqual({ at: state?.at, acked: state?.acked });
        for (const run of runs) expect(run.verdict === "failed").toBe(run.why !== undefined);
      }),
      { numRuns: 40, seed: 20260404 },
    );
    expect(passed).toBe(40);
  });
});

// Fake tokens. No real value is in this repository.
const TOKENS = { tell: "fake-tell-token-".padEnd(TELL_TOKEN_LENGTH, "0"), ack: "fake-ack-token-".padEnd(TELL_TOKEN_LENGTH, "0") };

describe("the procedure alerts.drill.runs on the host of the intake", () => {
  it("gives the ledger with the token of the operator, and no other token gets it", async () => {
    write({ at: T0 - 40 * DAY, sent: 0, acked: 1000 }, { at: T0 - DAY, sent: 0, acked: 1000 });
    const reader = createDrillLedger({ now: () => T0, read: async (from, to) => ledgerOf(from, to) });
    const host = runtimeHost({ tell: { intake: { take: () => ({ persons: 0, link: "none" }), drain: () => [] }, token: TOKENS.tell, port: 0, ack: createAckIntake({ acknowledge: () => "unknown" }), ackToken: TOKENS.ack, drillRuns: reader } });
    const builder = service("drill-ledger-test")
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
      const runs = drillRunsCall({ port, token: TOKENS.tell });
      expect(await runs()).toEqual({ ok: true, ...ledgerOf(T0 - DRILL_LEDGER_DAYS * DAY, T0) });
      const long = await runs({ days: DRILL_LEDGER_MAX_DAYS });
      expect(long.ok && long.runs.length).toBe(2);
      for (const days of [0, DRILL_LEDGER_MAX_DAYS + 1, 1.5]) expect(await runs({ days })).toEqual({ ok: false, reason: "invalid", message: DRILL_RUNS_REFUSAL });
      await expect(drillRunsCall({ port, token: TOKENS.ack })()).rejects.toThrow();
    } finally {
      await life.shutdown("the test ended");
      expect(await life.done).toBe(0);
    }
  });
});
