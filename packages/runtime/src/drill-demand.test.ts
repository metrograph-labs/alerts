import { fakeWallClock } from "@mark1russell7/algebra/clock";
import {
  DRILL_SUBJECT,
  drillLine,
  drillRules,
  drillVerdict,
  EMPTY_STATE,
  nextDrillAt,
  type ChannelDescriptor,
  type ChannelId,
  type ChannelProcedures,
  type DeliveryStatus,
  type DrillConfig,
  type EscalationPolicy,
  type Message,
  type ObservationId,
  type PersonId,
  type PlaceId,
  type QuietWindow,
  type Recipient,
  type SourceId,
  type SourceProcedures,
  type WatchedPlace,
} from "@mark1russell7/alerts";
import { embeddedProcess, service } from "@mark1russell7/service";
import { ms, seconds } from "@procedures/client";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createAckIntake } from "./ack-intake.ts";
import type { CheckInIntake } from "./checkin-intake.ts";
import { createDrillIntake, DRILL_START_REFUSALS, drillStartCall, type DrillIntake } from "./drill-intake.ts";
import { drillDemand, drillRunOf, drillStarts, drillStep, type CopyDrill } from "./drills.ts";
import { envelope, type RuntimeEvent } from "./events.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { runtimeHost } from "./procedures-host.ts";
import { openRuntime, type RuntimeOptions } from "./runtime.ts";
import { EMPTY_RUNTIME, fold, rebuild, type RuntimeState } from "./state.ts";
import { TELL_TOKEN_LENGTH, type TellIntake } from "./tell-intake.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PUSHOVER = "pushover" as ChannelId;
const SMS = "sms" as ChannelId;
const PERSON = "person-1" as PersonId;
const COPY = "home";

// Saturday 4 April 2026, 12:00 in Chicago (17:00 UTC): in the window of the drill.
const T0 = Date.UTC(2026, 3, 4, 17, 0, 0);
// Wednesday 8 April 2026, 12:00 in Chicago: out of the window of the drill.
const WEDNESDAY = T0 + 4 * DAY;
// Saturday 11 April 2026, 11:00 in Chicago: the next start of the schedule after T0.
const NEXT = Date.UTC(2026, 3, 11, 16, 0, 0);
const WINDOW = { zone: "America/Chicago", start: "11:00", end: "17:00", days: [6] };
const QUIET: QuietWindow = { zone: "America/Chicago", start: "22:00", end: "08:00" };
const DRILL: DrillConfig = { id: "push-weekly", person: PERSON, path: { kind: "channel", channel: PUSHOVER }, every: 6 * DAY, window: WINDOW, ackWithin: 30 * MINUTE };
const OWN: readonly CopyDrill[] = [{ drill: DRILL, quiet: QUIET }];
const NONE = { sources: [] };

const demandEvent = (at: number): RuntimeEvent => ({ ...envelope("drill-demand", `drill-demand:${COPY}:${DRILL.id}:${String(at)}`, at), drill: DRILL.id, copy: COPY });
const startEvent = (at: number): RuntimeEvent => ({ ...envelope("drill", `drill:${COPY}:${DRILL.id}:${String(at)}`, at), drill: DRILL.id, copy: COPY });
// The state after a run of the schedule at T0.
const RAN = rebuild([startEvent(T0)], NONE);
const outcomeAt = (state: RuntimeState, at: number, drills: readonly CopyDrill[] = OWN, id = DRILL.id) => drillDemand(state, drills, COPY, id, at).outcome;

describe("drillDemand", () => {
  it("starts a run out of the window of the schedule and before the time every", () => {
    expect(drillStarts(RAN, OWN, COPY, WEDNESDAY)).toEqual([]);
    expect(drillDemand(RAN, OWN, COPY, DRILL.id, WEDNESDAY)).toEqual({ outcome: "started", event: demandEvent(WEDNESDAY), until: WEDNESDAY + DRILL.ackWithin });
    // After a step of the wall clock, the id has the frame tag. Thus a time that comes again gives a new id.
    const stepped = drillDemand({ ...RAN, steps: [{ at: T0, size: -MINUTE }] }, OWN, COPY, DRILL.id, WEDNESDAY);
    expect(stepped.outcome === "started" && stepped.event.id).toBe(`drill-demand:${COPY}:${DRILL.id}:${String(WEDNESDAY)}~1`);
  });

  it("refuses a drill that this copy does not start", () => {
    expect(outcomeAt(RAN, WEDNESDAY, OWN, "other")).toBe("unknown");
    expect(outcomeAt(RAN, WEDNESDAY, [])).toBe("unknown");
  });

  it("refuses a start in the quiet window, and a start whose wait reaches it", () => {
    // 21:30 in Chicago is 30 minutes before the quiet window. The wait of the run ends at its opening.
    const evening = WEDNESDAY + 9 * HOUR + 30 * MINUTE;
    expect(outcomeAt(RAN, evening)).toBe("started");
    expect(outcomeAt(RAN, evening + 1)).toBe("quiet");
    expect(outcomeAt(RAN, evening + HOUR)).toBe("quiet");
    // The quiet window ends at 08:00. A person with no quiet window has no such refusal.
    expect(outcomeAt(RAN, WEDNESDAY + 20 * HOUR - 1)).toBe("quiet");
    expect(outcomeAt(RAN, WEDNESDAY + 20 * HOUR)).toBe("started");
    expect(outcomeAt(RAN, evening + HOUR, [{ drill: DRILL }])).toBe("started");
  });

  it("refuses a start while a run waits or while the line of the run is open", () => {
    for (const state of [RAN, rebuild([demandEvent(T0)], NONE)]) {
      expect(outcomeAt(state, T0)).toBe("running");
      expect(outcomeAt(state, T0 + DRILL.ackWithin - 1)).toBe("running");
    }
    expect(outcomeAt(RAN, T0 + DRILL.ackWithin)).toBe("started");
    // After the acknowledgment, the next pass ends the line of the run. A new run before that pass sends nothing new.
    const line = { key: "k", facts: "{}", sent: T0 } as unknown as RuntimeState["lines"]["open"][string];
    const open = { ...RAN, lines: { ...RAN.lines, open: { [drillLine(COPY, DRILL.id)]: line } } };
    expect(outcomeAt(open, WEDNESDAY)).toBe("running");
    // The line of a failed run does not refuse the next run. That run ends the failure.
    const failed = { ...RAN, lines: { ...RAN.lines, open: { [`${drillLine(COPY, DRILL.id)}/failed`]: line } } };
    expect(outcomeAt(failed, WEDNESDAY)).toBe("started");
  });

  it("refuses a start when the schedule starts a run before the end of the wait", () => {
    expect(outcomeAt(RAN, NEXT - DRILL.ackWithin - 1)).toBe("started");
    expect(outcomeAt(RAN, NEXT - DRILL.ackWithin)).toBe("scheduled");
    // The drill is due now: the next pass starts it.
    expect(outcomeAt(EMPTY_RUNTIME, T0)).toBe("scheduled");
  });
});

describe("the schedule with runs on demand", () => {
  // The starts of the schedule in a list of passes. Before each pass, a call can ask for a run on demand.
  function scheduled(steps: readonly { readonly wait: number; readonly call: boolean }[], drill: CopyDrill, calls: boolean) {
    let state: RuntimeState = EMPTY_RUNTIME;
    let at = T0 - 3 * DAY;
    let demands = 0;
    const starts: number[] = [];
    const nexts: (number | undefined)[] = [];
    for (const step of steps) {
      at += step.wait;
      if (calls && step.call) {
        const demand = drillDemand(state, [drill], COPY, drill.drill.id, at);
        if (demand.outcome === "started") {
          demands += 1;
          state = fold(state, demand.event, NONE);
        }
      }
      for (const event of drillStarts(state, [drill], COPY, at)) {
        starts.push(event.time);
        state = fold(state, event, NONE);
      }
      const last = state.drills[drill.drill.id];
      nexts.push(nextDrillAt(drill.drill, last === undefined ? [] : [{ drill: drill.drill.id, at: last }], at, drill.quiet));
      expect(drillStep(state, [drill], COPY, at).snapshots[0]?.noStart).toBeUndefined();
    }
    return { starts, nexts, demands };
  }

  it("gives the same starts of the schedule with and without runs on demand, for each list of calls", () => {
    let demands = 0;
    let starts = 0;
    fc.assert(
      fc.property(
        fc.array(fc.record({ wait: fc.integer({ min: 1, max: 14 * HOUR }), call: fc.boolean() }), { minLength: 1, maxLength: 60 }),
        fc.record({ every: fc.integer({ min: 1, max: 8 }), ackWithin: fc.integer({ min: 1, max: 120 }), days: fc.uniqueArray(fc.integer({ min: 0, max: 6 }), { minLength: 1, maxLength: 7 }), quiet: fc.boolean() }),
        (steps, shape) => {
          const drill: CopyDrill = {
            drill: { ...DRILL, every: shape.every * DAY, ackWithin: shape.ackWithin * MINUTE, window: { ...WINDOW, days: shape.days } },
            ...(shape.quiet ? { quiet: QUIET } : {}),
          };
          const plain = scheduled(steps, drill, false);
          const called = scheduled(steps, drill, true);
          demands += called.demands;
          starts += plain.starts.length;
          expect(called.starts).toEqual(plain.starts);
          expect(called.nexts).toEqual(plain.nexts);
        },
      ),
      { numRuns: 200, seed: 20260404 },
    );
    // The property is not empty: the lists have starts of the two kinds.
    expect(demands).toBeGreaterThan(100);
    expect(starts).toBeGreaterThan(100);
  });

  it("counts a missed start from the schedule, and ends it at a later run on demand", () => {
    const after = Date.UTC(2026, 3, 11, 22, 30, 0);
    const view = (events: readonly RuntimeEvent[], at: number) => drillStep(rebuild(events, NONE), OWN, COPY, at);
    // A run on demand before the missed start does not hide the miss.
    const before = view([startEvent(T0), demandEvent(WEDNESDAY)], after);
    expect(before.snapshots[0]).toMatchObject({ run: { at: WEDNESDAY }, missed: NEXT });
    // A run on demand after it tests the path. The next start of the schedule does not move.
    const later = view([startEvent(T0), demandEvent(after)], after + HOUR);
    expect(later.snapshots[0]).toEqual({ copy: COPY, drill: DRILL, run: { drill: DRILL.id, at: after } });
    expect(later.wakeAt).toBe(NEXT + 7 * DAY);
  });

  it("moves the last start on demand with a step of the wall clock", () => {
    const state = rebuild([demandEvent(T0), { ...envelope("clock", "clock:1", T0 + MINUTE), size: HOUR }], NONE);
    expect(drillRunOf(state, COPY, DRILL)?.at).toBe(T0 + HOUR);
  });
});

const LIFE_SAFETY: EscalationPolicy = {
  level: "life-safety",
  steps: [
    { channel: PUSHOVER, at: 0 },
    { channel: SMS, at: 5 * MINUTE },
  ],
  exhaustedAfter: 20 * MINUTE,
};
const NOTICE: EscalationPolicy = { level: "notice", steps: [{ channel: SMS, at: 0 }], exhaustedAfter: 10 * MINUTE };
const RECIPIENT: Recipient = {
  watch: { person: PERSON, places: [], rules: [], subjects: [{ system: DRILL_SUBJECT }], quiet: QUIET },
  policies: [LIFE_SAFETY, NOTICE],
  addresses: { pushover: { user: "fake-user" }, sms: { to: "fake-number" } },
  channelRules: drillRules(DRILL),
};
// A public place in Kansas: Sedgwick County KS. No drill has a place.
const KANSAS: WatchedPlace = { id: "place:a" as PlaceId, codes: [{ system: "ugc", code: "KSZ083" }], bufferKm: 0 };
const VIEW: RuntimeOptions["view"] = { places: [KANSAS], kinds: ["met"], expectations: [], delay: { quantile: 0.9, level: 0.9 } };

function channel(id: ChannelId, ack: ChannelDescriptor["ack"], now: () => number, status?: () => DeliveryStatus) {
  const sent: Message[] = [];
  const procedures: ChannelProcedures = {
    describe: () => ({ id, title: id, dependsOn: [], uses: ["internet", "dns"], breaksThrough: true, repeats: ack === "poll", ack, maxTitle: 250, maxBody: 1024 }),
    send: async ({ message }) => {
      sent.push(message);
      return { ok: true, receipt: { receipt: `${id}-${String(sent.length)}` }, accepted: now() };
    },
    status: async () => status?.() ?? { state: "delivered", at: now() },
    cancel: async () => {},
  };
  return { procedures, sent };
}

// A source that gives one new observation at each fetch: the events that move the time of the fold.
function ticks(now: () => number): SourceProcedures {
  const id = "ticks" as SourceId;
  return {
    describe: () => ({ id, title: "The source ticks", origins: ["nws"], dependsOn: ["provider:ticks"], uses: ["internet"], kinds: ["met"], coverage: [{ type: "code", system: "ugc", code: "KSZ083" }], transport: "poll", interval: HOUR, slowAfter: 10_000, auth: "none" }),
    fetch: async () => ({ ok: true, observations: [{ id: `ticks:${String(now())}` as ObservationId, source: id, fetched: now(), contentType: "application/json", body: "{}", transport: { latency: 0 } }], complete: true }),
    map: () => ({ reports: [], problems: [] }),
  };
}

// A runtime with the drill. With `acks`, the person acknowledges each push 20 seconds after the last mark of the clock.
function open(options: { readonly at: number; readonly acks?: boolean; readonly ticks?: boolean; readonly log?: RuntimeLog }) {
  const clock = fakeWallClock(options.at);
  const log = options.log ?? openRuntimeLog(":memory:");
  const wakes: number[] = [];
  const pushover = channel(PUSHOVER, "poll", () => clock.now(), options.acks === true ? () => ({ state: "acknowledged", at: clock.now() - 10 * SECOND }) : undefined);
  const sms = channel(SMS, "none", () => clock.now());
  const runtime = openRuntime({
    log,
    clock,
    sources: options.ticks === true ? [ticks(() => clock.now())] : [],
    ...(options.ticks === true ? { retention: {} } : {}),
    watch: () => ({ places: [KANSAS], kinds: ["met"] }),
    view: VIEW,
    run: `run-${String(clock.now())}`,
    copy: COPY,
    delivery: { recipients: [RECIPIENT], channels: [pushover.procedures, sms.procedures], pollEvery: 30 * SECOND, retry: 15 * SECOND, callLimit: 10 * SECOND, flightLimit: 40 * SECOND },
    drills: OWN,
    wake: () => wakes.push(clock.now()),
  });
  return { clock, log, runtime, wakes, pushover: pushover.sent, sms: sms.sent };
}

const starts = (log: RuntimeLog) => [...log.read()].flatMap((event) => (event.type === "drill" || event.type === "drill-demand" ? [[event.type, event.time]] : []));

// What a run gives after its start at the time `from`: its lines, its sends, its reports and its verdict. Each time counts from the start.
async function traceOf(copy: ReturnType<typeof open>, from: number) {
  const { clock, runtime } = copy;
  const lines: string[][] = [];
  const step = async (wait: number): Promise<void> => {
    await clock.advance(wait);
    const pass = await runtime.pass();
    lines.push(Object.keys(pass.view.step.lines.open).filter((line) => line.startsWith("drill/")));
  };
  for (const wait of [0, 30 * SECOND, SECOND, 5 * MINUTE, DRILL.ackWithin - 5 * MINUTE - 31 * SECOND, MINUTE]) await step(wait);
  const run = drillRunOf(runtime.state(), COPY, DRILL)!;
  const reports = runtime.state().merge.reports.filter((report) => report.kind.code.startsWith("system.drill") && (report.onset ?? 0) >= from);
  // The merge has the reports in the order of their ids. The order of the onsets is the order of the run.
  reports.sort((a, b) => a.onset! - b.onset!);
  const deliveries = runtime.state().merge.deliveries.filter((delivery) => delivery.at >= from);
  return {
    lines,
    pushover: copy.pushover.map((message) => [message.title, message.body]),
    sms: copy.sms.map((message) => [message.title, message.body]),
    reports: reports.map((report) => [report.kind.code, report.op, report.headline, report.severity, report.onset! - from, report.sent - from, report.parameters["drill"]]),
    receipts: deliveries.map((delivery) => [delivery.channel, delivery.level, delivery.step, delivery.at - from, delivery.receipt]),
    run: { at: run.at - from, ...(run.acked === undefined ? {} : { acked: run.acked - from }) },
    verdict: drillVerdict(DRILL, run, clock.now()),
  };
}

describe("a run on demand in the passes of the runtime", () => {
  for (const acks of [true, false]) {
    it(`gives the report, the receipts, the lines and the verdict of a run of the schedule, with ${acks ? "an acknowledgment" : "no acknowledgment"}`, async () => {
      const planned = open({ at: T0, acks });
      const expected = await traceOf(planned, T0);
      expect(starts(planned.log)).toEqual([["drill", T0]]);
      // The same time of day on a Wednesday, out of the window of the schedule. Thus the texts have the same local hour.
      const demanded = open({ at: WEDNESDAY, acks });
      expect(demanded.runtime.startDrill(DRILL.id)).toMatchObject({ outcome: "started", until: WEDNESDAY + DRILL.ackWithin });
      expect(demanded.wakes).toEqual([WEDNESDAY]);
      const actual = await traceOf(demanded, WEDNESDAY);
      expect(starts(demanded.log)).toEqual([["drill-demand", WEDNESDAY]]);
      const sameDay = (text: string) => text.replaceAll("8 April 2026", "4 April 2026");
      expect(JSON.parse(sameDay(JSON.stringify(actual)))).toEqual(expected);
      expect(expected.verdict.state).toBe(acks ? "passed" : "failed");
      expect(expected.pushover.length).toBe(1);
      expect(expected.sms.length).toBe(acks ? 0 : 1);
      planned.log.close();
      demanded.log.close();
    });
  }

  it("refuses a second start until the line of the run ends, writes nothing for a refusal, and keeps the next start of the schedule", async () => {
    const { clock, log, runtime, pushover, wakes } = open({ at: T0, acks: true });
    await runtime.pass();
    expect(runtime.startDrill(DRILL.id)).toEqual({ outcome: "running" });
    for (const wait of [30 * SECOND, SECOND]) {
      await clock.advance(wait);
      await runtime.pass();
    }
    await clock.advance(WEDNESDAY - clock.now());
    expect(runtime.startDrill("other")).toEqual({ outcome: "unknown" });
    expect(starts(log).length).toBe(1);
    expect(wakes).toEqual([]);
    expect(runtime.startDrill(DRILL.id).outcome).toBe("started");
    expect(runtime.startDrill(DRILL.id)).toEqual({ outcome: "running" });
    await runtime.pass();
    await clock.advance(30 * SECOND);
    await runtime.pass();
    // The acknowledgment is in the state, and the line of the run is still open until the next pass.
    expect(drillRunOf(runtime.state(), COPY, DRILL)?.acked).toBeDefined();
    expect(runtime.startDrill(DRILL.id)).toEqual({ outcome: "running" });
    await clock.advance(SECOND);
    await runtime.pass();
    expect(pushover.length).toBe(2);
    await clock.advance(NEXT - 1 - clock.now());
    await runtime.pass();
    expect(starts(log).length).toBe(2);
    await clock.advance(1);
    await runtime.pass();
    expect(starts(log)).toEqual([["drill", T0], ["drill-demand", WEDNESDAY], ["drill", NEXT]]);
    expect(pushover.length).toBe(3);
    log.close();
  });

  it("keeps a passed run on demand passed after a restart and after the retirement of old incidents", async () => {
    const { clock, log, runtime, sms } = open({ at: WEDNESDAY, acks: true, ticks: true });
    runtime.startDrill(DRILL.id);
    for (const wait of [0, 30 * SECOND, SECOND, ...Array.from({ length: 48 }, () => HOUR)]) {
      await clock.advance(wait);
      await runtime.pass();
    }
    expect(runtime.state().retiredAt).toBeGreaterThan(WEDNESDAY + DAY);
    expect(sms).toEqual([]);
    const run = drillRunOf(runtime.state(), COPY, DRILL);
    expect(run?.acked).toBe(WEDNESDAY + 20 * SECOND);
    expect(drillRunOf(open({ at: clock.now(), log }).runtime.state(), COPY, DRILL)).toEqual(run);
    log.close();
  });
});

// Fake tokens. No real value is in this repository.
const tokenOf = (name: string): string => `fake-${name}-token-`.padEnd(TELL_TOKEN_LENGTH, "0");
const TOKENS = { tell: tokenOf("tell"), ack: tokenOf("ack"), link: tokenOf("link"), report: tokenOf("report") };

// This function starts the host with the intake of the drills, gives the address of the listener to the body, and stops the host.
async function withHost(drill: DrillIntake | undefined, body: (post: (token: string | undefined, input: unknown) => Promise<Response>, port: number) => Promise<void>): Promise<void> {
  const tell: TellIntake = { take: () => ({ persons: 0, link: "none" }), drain: () => [] };
  const checkIn: CheckInIntake = { take: () => ({ ok: true }) };
  const report = { intake: { take: () => ({ ok: true }), drain: () => [] } as never, token: TOKENS.report };
  const host = runtimeHost({ tell: { intake: tell, token: TOKENS.tell, port: 0, ack: createAckIntake({ acknowledge: () => "unknown" }), ackToken: TOKENS.ack, checkIn, checkInToken: TOKENS.link, report, ...(drill === undefined ? {} : { drill }) } });
  const builder = service("drill-test")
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
    const address = host.info.endpoints().find((endpoint) => endpoint.type === "http")?.address;
    if (address === undefined) throw new Error("The host has no HTTP endpoint.");
    const url = `${new URL(address).origin}/tell/alerts.drill/start`;
    await body((token, input) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) }, body: JSON.stringify(input) }), Number(new URL(address).port));
  } finally {
    await life.shutdown("the test ended");
    expect(await life.done).toBe(0);
  }
}

describe("the procedure alerts.drill.start on the host of the intake", () => {
  it("starts one run with the token of the operator, and no other token gets it", async () => {
    const copy = open({ at: WEDNESDAY });
    const outcomes: string[] = [];
    await withHost(createDrillIntake({ start: (drill) => copy.runtime.startDrill(drill), onOutcome: (outcome) => outcomes.push(outcome) }), async (post, port) => {
      for (const token of [undefined, TOKENS.ack, TOKENS.link, TOKENS.report, tokenOf("wrong")]) expect([token, (await post(token, { drill: DRILL.id })).status]).toEqual([token, 401]);
      expect(starts(copy.log)).toEqual([]);
      expect(await drillStartCall({ port, token: TOKENS.tell })({ drill: DRILL.id })).toEqual({ ok: true, at: WEDNESDAY, until: WEDNESDAY + DRILL.ackWithin });
      await expect(drillStartCall({ port, token: TOKENS.ack })({ drill: DRILL.id })).rejects.toThrow();
      expect(await (await post(TOKENS.tell, { drill: DRILL.id })).json()).toEqual({ ok: false, reason: "running", message: DRILL_START_REFUSALS.running });
      expect(starts(copy.log)).toEqual([["drill-demand", WEDNESDAY]]);
      for (const input of [{}, { drill: "" }, { drill: 7 }, { drill: "x".repeat(33) }, { drill: DRILL.id, at: T0 }, "push-weekly"]) expect(await (await post(TOKENS.tell, input)).json()).toEqual({ ok: false, reason: "invalid", message: DRILL_START_REFUSALS.invalid });
    });
    expect(outcomes).toEqual(["started", "running", ...Array.from({ length: 6 }, () => "invalid")]);
    copy.log.close();
  });

  it("does not serve the procedure with no intake of the drills", async () => {
    await withHost(undefined, async (post) => expect((await post(TOKENS.tell, { drill: DRILL.id })).status).not.toBe(200));
  });
});

// EMPTY_STATE is the merge of a state with no report. The decision reads no other part of the merge for a new copy.
it("decides on a state with no report", () => {
  expect(drillDemand({ drills: {}, merge: EMPTY_STATE, lines: EMPTY_RUNTIME.lines, steps: [] }, OWN, COPY, DRILL.id, WEDNESDAY).outcome).toBe("started");
});
