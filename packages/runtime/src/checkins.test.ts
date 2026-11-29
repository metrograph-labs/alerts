import { fakeWallClock } from "@mark1russell7/algebra/clock";
import {
  CHECK_IN_SYSTEM,
  type ChannelId,
  type ChannelProcedures,
  type CheckInConfig,
  type EscalationPolicy,
  type Incident,
  type Message,
  type PersonId,
  type PlaceId,
  type Receipt,
  type Recipient,
  type Route,
  type WatchedPlace,
} from "@mark1russell7/alerts";
import { embeddedProcess, service } from "@mark1russell7/service";
import { ms, seconds } from "@procedures/client";
import { describe, expect, it } from "vitest";
import { CHECK_IN_KEY, createCheckInIntake } from "./checkin-intake.ts";
import { checkCode, downSpans, riskSpans, tapEvent } from "./checkins.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { runtimeHost } from "./procedures-host.ts";
import { openRuntime, type RuntimeOptions } from "./runtime.ts";
import { TELL_TOKEN_LENGTH, type TellIntake } from "./tell-intake.ts";
import { EMPTY_RUNTIME, fold } from "./state.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// 2025-11-14T22:00:00Z, a Friday.
const T0 = 1_763_157_600_000;
const DUE = T0 + 24 * HOUR;
const PERSON = "person-1" as PersonId;
const PUSH = "push" as ChannelId;
const MAIL = "mail" as ChannelId;
const COPY = "home";

// The reminder of the check-in: one push at once. Thus the cancel window ends 15 minutes after the due time.
const POLICIES: readonly EscalationPolicy[] = [
  { level: "urgent", about: { system: CHECK_IN_SYSTEM, id: "daily" }, steps: [{ channel: PUSH, at: 0 }], exhaustedAfter: 30 * MINUTE },
  { level: "life-safety", about: { system: CHECK_IN_SYSTEM, id: "daily" }, steps: [{ channel: PUSH, at: 0 }], exhaustedAfter: 30 * MINUTE },
];
const RECIPIENT: Recipient = { watch: { person: PERSON, places: [], rules: [] }, policies: POLICIES, addresses: { push: { user: "fake-user" } } };
// Made-up contacts. Contact A agreed. Contact B did not agree, thus it gets nothing.
const CONFIG: CheckInConfig = {
  id: "daily",
  person: PERSON,
  name: "Person One",
  zone: "America/New_York",
  live: true,
  contacts: [
    { id: "contact-a", channel: MAIL, address: { to: "contact-a@example.com" }, agreed: { at: "2025-11-01T12:00:00Z", way: "written", words: "check-in-contact/1" } },
    { id: "contact-b", channel: MAIL, address: { to: "contact-b@example.com" } },
  ],
};
const CONTACTS = new Map([["daily", new Map([["contact-a", { to: "contact-a@example.com" }], ["contact-b", { to: "contact-b@example.com" }]])]]);
// A made-up place at latitude 10 and longitude 20.
const PLACE: WatchedPlace = { id: "place:a" as PlaceId, at: [20, 10], codes: [], bufferKm: 0 };
const VIEW: RuntimeOptions["view"] = { places: [PLACE], kinds: ["met"], expectations: [], delay: { quantile: 0.9, level: 0.9 } };

interface Calls {
  readonly send: { readonly message: Message; readonly to: string }[];
  readonly cancel: Receipt[];
}

function channel(id: ChannelId, now: () => number, calls: Calls, fail?: () => boolean): ChannelProcedures {
  return {
    describe: () => ({ id, title: id, dependsOn: [], uses: ["internet"], breaksThrough: false, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 }),
    send: async ({ message, address }) => {
      if (fail?.() === true) return { ok: false, kind: "server", message: "The fake channel failed." };
      calls.send.push({ message, to: address["to"] ?? address["user"] ?? "" });
      return { ok: true, receipt: { receipt: `${id}-${String(calls.send.length)}` }, accepted: now() };
    },
    status: async () => ({ state: "delivered", at: now() }),
    cancel: async (target) => {
      if ("receipt" in target) calls.cancel.push(target.receipt);
    },
  };
}

function open(options: { readonly log?: RuntimeLog; readonly clock?: ReturnType<typeof fakeWallClock>; readonly config?: CheckInConfig; readonly fail?: () => boolean } = {}) {
  const clock = options.clock ?? fakeWallClock(T0);
  const log = options.log ?? openRuntimeLog(":memory:");
  const calls: Calls = { send: [], cancel: [] };
  const channels = [channel(PUSH, () => clock.now(), calls, options.fail), channel(MAIL, () => clock.now(), calls, options.fail)];
  const runtime = openRuntime({
    log,
    clock,
    sources: [],
    watch: () => ({ places: [PLACE], kinds: ["met"] }),
    view: VIEW,
    run: `run-${String(clock.now())}`,
    copy: COPY,
    delivery: { recipients: [RECIPIENT], channels, pollEvery: 30_000, retry: 15_000, callLimit: 10_000, flightLimit: 40_000 },
    checkIns: { checkIns: [options.config ?? CONFIG], recipients: [RECIPIENT], contacts: CONTACTS, channels, callLimit: 10_000, retry: MINUTE },
  });
  return { clock, log, runtime, calls };
}

const titles = (calls: Calls) => calls.send.map((sent) => `${sent.to}: ${sent.message.title}`);

describe("the inputs of a check-in plan (AL-68)", () => {
  const incident = (fields: Partial<Incident> = {}) => ({ status: "actual", live: true, ...fields }) as Incident;
  const route = (fields: Partial<Route> & { readonly level?: Route["start"]["level"] } = {}) => {
    const { level, ...rest } = fields;
    return { incident: incident(), person: PERSON, start: { incident: "r" as Route["start"]["incident"], level: level ?? "urgent", person: PERSON, at: T0 }, ...rest } as Route;
  };

  it("gives a risk span for each real urgent or life-safety route of the person", () => {
    expect(riskSpans([route()], PERSON)).toEqual([{ level: "urgent", from: T0 }]);
    expect(riskSpans([route({ level: "life-safety", end: { incident: "r" as Route["start"]["incident"], person: PERSON, at: T0 + HOUR } })], PERSON)).toEqual([{ level: "life-safety", from: T0, to: T0 + HOUR }]);
    // An incident that is not live ends at its expiry, or at its start.
    expect(riskSpans([route({ incident: incident({ live: false, expires: T0 + 2 * HOUR }) })], PERSON)).toEqual([{ level: "urgent", from: T0, to: T0 + 2 * HOUR }]);
    expect(riskSpans([route({ incident: incident({ live: false }) })], PERSON)).toEqual([{ level: "urgent", from: T0, to: T0 }]);
    // A route of another person, a drill or a test, and a lower level give no span.
    expect(riskSpans([route({ person: "person-2" as PersonId }), route({ incident: incident({ status: "system" }) }), route({ incident: incident({ status: "test" }) }), route({ level: "notice" })], PERSON)).toEqual([]);
  });

  it("gives a down span for each gap of the fetch rounds of this copy", () => {
    const state = { gaps: [{ at: T0, size: 2 * HOUR }], steps: [], blocks: [] };
    expect(downSpans(state, 5 * MINUTE, T0 + 3 * HOUR)).toEqual([{ from: T0, to: T0 + 2 * HOUR }]);
    expect(downSpans({ steps: [], blocks: [] }, undefined, T0)).toEqual([]);
  });

  it("folds the first start and the taps of each check-in", () => {
    const start = { ...tapEvent("daily", "ui", false, T0, 0), id: "checkin:start:daily", kind: "start" as const };
    let state = fold(EMPTY_RUNTIME, start, { sources: [] });
    state = fold(state, tapEvent("daily", "ui", false, T0 + HOUR, 0), { sources: [] });
    state = fold(state, tapEvent("daily", PUSH, true, T0 + 2 * HOUR, 0), { sources: [] });
    expect(state.checkIns?.["daily"]).toEqual({
      since: T0,
      taps: [
        { checkIn: "daily", at: T0 + HOUR, via: "ui" },
        { checkIn: "daily", at: T0 + 2 * HOUR, via: PUSH, duress: true },
      ],
    });
    // A second start does not move the first start.
    expect(fold(state, { ...start, time: T0 + 5 * HOUR }, { sources: [] }).checkIns?.["daily"]?.since).toBe(T0);
    // A step of the wall clock moves the times.
    const stepped = fold(state, { id: "clock:1", at: new Date(T0 + 3 * HOUR).toISOString(), type: "clock", time: T0 + 3 * HOUR, size: -MINUTE }, { sources: [] });
    expect(stepped.checkIns?.["daily"]?.taps.map((tap) => tap.at)).toEqual([T0 + HOUR - MINUTE, T0 + 2 * HOUR - MINUTE]);
  });
});

describe("the codes of a check-in (AL-68)", () => {
  const secret = (name: string) => ({ USUAL: "1234", DURESS: "9876" })[name];
  const coded: Pick<CheckInConfig, "code" | "duress"> = { code: { secret: "USUAL" }, duress: { code: { secret: "DURESS" } } };

  it("takes each tap of a check-in with no code", () => {
    expect(checkCode({}, undefined, secret)).toBe("usual");
    expect(checkCode({}, "anything", secret)).toBe("usual");
  });

  it("tells the usual code from the duress code, and refuses each other code", () => {
    expect(checkCode(coded, "1234", secret)).toBe("usual");
    expect(checkCode(coded, "9876", secret)).toBe("duress");
    for (const code of [undefined, "", "12345", "123"]) expect(checkCode(coded, code, secret)).toBe("refused");
    // A secret with no value matches no code.
    expect(checkCode({ code: { secret: "MISSING" } }, "", secret)).toBe("refused");
  });

  it("gives the same answer to a usual tap and to a duress tap", () => {
    const taps: [string, boolean][] = [];
    const intake = createCheckInIntake({ checkIns: [{ ...CONFIG, ...coded }], secret, tap: (id, duress) => taps.push([id, duress]) > 0 });
    expect(intake.take({ checkIn: "daily", code: "1234" })).toEqual(intake.take({ checkIn: "daily", code: "9876" }));
    expect(taps).toEqual([
      ["daily", false],
      ["daily", true],
    ]);
    // A wrong code, an unknown check-in and a bad input get one refusal, with no code in it.
    const wrong = intake.take({ checkIn: "daily", code: "0000" });
    expect(wrong.ok).toBe(false);
    expect(intake.take({ checkIn: "other", code: "1234" })).toEqual(wrong);
    expect(intake.take({ checkIn: "daily", code: "1234", extra: 1 })).toEqual(wrong);
    expect(intake.take("daily")).toEqual(wrong);
    expect(JSON.stringify(wrong)).not.toMatch(/1234|9876/u);
    expect(taps.length).toBe(2);
    expect(CHECK_IN_KEY).toBe("alerts.checkin");
  });
});

describe("the check-ins in the passes of the runtime (AL-68)", () => {
  it("runs the full path: the start, the reminder, the message to the agreed contact, the tap and the clear message", async () => {
    const { clock, log, runtime, calls } = open();
    await runtime.pass();
    expect(runtime.state().checkIns?.["daily"]?.since).toBe(T0);
    expect(calls.send).toEqual([]);
    // At the due time, the person gets the reminder.
    await clock.advance(DUE - T0);
    const due = await runtime.pass();
    expect(titles(calls)).toEqual(["fake-user: Check in now"]);
    expect(due.checkIns?.plans[0]?.plan.state).toBe("grace");
    expect(due.wakeAt).toBeLessThanOrEqual(DUE + 15 * MINUTE);
    // At the end of the cancel window, only the contact who agreed gets the message.
    await clock.advance(15 * MINUTE);
    await runtime.pass();
    expect(titles(calls)).toEqual(["fake-user: Check in now", "contact-a@example.com: Missed check-in"]);
    // A restart reads the ledger of the deliveries, thus it sends nothing two times.
    await clock.advance(MINUTE);
    const again = open({ log, clock });
    await again.runtime.pass();
    expect(again.calls.send).toEqual([]);
    // The tap ends the cycle. The contact gets the check-in, and the reminder is a cancel.
    expect(again.runtime.checkIn("daily", "ui", false)).toBe(true);
    expect(again.runtime.checkIn("other", "ui", false)).toBe(false);
    await again.runtime.pass();
    expect(titles(again.calls)).toEqual(["contact-a@example.com: Check-in received"]);
    expect(again.calls.cancel).toEqual([{ receipt: "push-1" }]);
    expect([...log.read()].filter((event) => event.type === "checkin").map((event) => event.id)).toEqual(["checkin:start:daily", `checkin:daily:${String(DUE + 16 * MINUTE)}`]);
    // The next pass sends nothing more.
    await clock.advance(MINUTE);
    await again.runtime.pass();
    expect(again.calls.send.length).toBe(1);
    expect(again.calls.cancel.length).toBe(1);
    log.close();
  });

  it("sends nothing for a check-in that is not live", async () => {
    const { clock, log, runtime, calls } = open({ config: { ...CONFIG, live: false } });
    await runtime.pass();
    await clock.advance(DUE - T0 + 20 * MINUTE);
    const pass = await runtime.pass();
    expect(pass.checkIns?.plans[0]?.plan.dry).toBe(true);
    expect(pass.checkIns?.plans[0]?.plan.reminders.length).toBe(1);
    expect(calls.send).toEqual([]);
    log.close();
  });

  it("tries a failed send again after the wait, and holds the cycle with no accepted reminder", async () => {
    let failing = true;
    const { clock, log, runtime, calls } = open({ fail: () => failing });
    await runtime.pass();
    await clock.advance(DUE - T0);
    const first = await runtime.pass();
    expect(first.checkIns?.failures.map((failure) => failure.channel)).toEqual([PUSH]);
    expect(first.wakeAt).toBeLessThanOrEqual(DUE + MINUTE);
    // Before the wait, no new try goes. After the wait, the send goes.
    failing = false;
    await clock.advance(30_000);
    await runtime.pass();
    expect(calls.send).toEqual([]);
    await clock.advance(30_000);
    await runtime.pass();
    expect(titles(calls)).toEqual(["fake-user: Check in now"]);
    log.close();
  });

  it("has no check-in without the option", async () => {
    const clock = fakeWallClock(T0);
    const log = openRuntimeLog(":memory:");
    const runtime = openRuntime({ log, clock, sources: [], watch: () => ({ places: [PLACE], kinds: ["met"] }), view: VIEW, run: "run", copy: COPY });
    const pass = await runtime.pass();
    expect(pass.checkIns).toBeUndefined();
    expect(runtime.state().checkIns).toBeUndefined();
    expect(runtime.checkIn("daily", "ui", false)).toBe(false);
    log.close();
  });
});

describe("the procedure alerts.checkin on the host of the intake (AL-68)", () => {
  const TOKEN = "fake-tell-token-".padEnd(TELL_TOKEN_LENGTH, "0");
  const tell: TellIntake = { take: () => ({ persons: 0, link: "none" }), drain: () => [] };

  it("takes a tap with the token of the intake, and refuses a call with no token", async () => {
    const taps: string[] = [];
    const checkIn = createCheckInIntake({ checkIns: [CONFIG], secret: () => undefined, tap: (id) => taps.push(id) > 0 });
    const host = runtimeHost({ tell: { intake: tell, token: TOKEN, port: 0, checkIn } });
    const builder = service("checkin-test")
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
      const post = (headers: Record<string, string>) => fetch(`${address}/alerts/checkin`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ checkIn: "daily" }) });
      const taken = await post({ authorization: `Bearer ${TOKEN}` });
      expect(taken.status).toBe(200);
      expect(JSON.stringify(await taken.json())).toContain("true");
      expect((await post({})).status).toBe(401);
      expect(taps).toEqual(["daily"]);
    } finally {
      await life.shutdown("the test ended");
      expect(await life.done).toBe(0);
    }
  });
});
