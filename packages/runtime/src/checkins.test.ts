import { createHash } from "node:crypto";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { runInNewContext } from "node:vm";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import {
  CHECK_IN_LINK_TITLE,
  ackPress,
  CHECK_IN_SYSTEM,
  type ChannelId,
  type ChannelProcedures,
  type CheckInConfig,
  type DeliveryStatus,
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
import { CHECK_IN_KEY, createCheckInIntake, type CheckInIntake } from "./checkin-intake.ts";
import { CHECK_IN_PAGE, CHECK_IN_PAGE_PATH, CHECK_IN_PAGE_POLICY, CHECK_IN_PAGE_TEXTS, checkInLink } from "./checkin-page.ts";
import { checkCode, checkInTrack, downSpans, riskSpans, tapEvent } from "./checkins.ts";
import { parsePage } from "./exchange.ts";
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
  readonly status?: Receipt[];
}

function channel(id: ChannelId, now: () => number, calls: Calls, fail?: () => boolean, status?: () => DeliveryStatus, key = false): ChannelProcedures {
  return {
    describe: () => ({ id, title: id, dependsOn: [], uses: ["internet"], breaksThrough: false, repeats: false, ack: key ? "poll" : "none", ...(key ? { ackKey: true as const } : {}), maxTitle: 250, maxBody: 1024 }),
    send: async ({ message, address }) => {
      if (fail?.() === true) return { ok: false, kind: "server", message: "The fake channel failed." };
      calls.send.push({ message, to: address["to"] ?? address["user"] ?? "" });
      return { ok: true, receipt: { receipt: `${id}-${String(calls.send.length)}` }, accepted: now() };
    },
    status: async (target) => {
      calls.status?.push(target.receipt);
      return status?.() ?? { state: "delivered", at: now() };
    },
    cancel: async (target) => {
      if ("receipt" in target) calls.cancel.push(target.receipt);
    },
  };
}

interface OpenOptions {
  readonly log?: RuntimeLog;
  readonly clock?: ReturnType<typeof fakeWallClock>;
  readonly config?: CheckInConfig;
  readonly fail?: () => boolean;
  /** The status of each message on the channel of the contacts. */
  readonly status?: () => DeliveryStatus;
  /** True: the channel of the contacts takes the key 1 of the phone as an acknowledgment. */
  readonly key?: boolean;
  /** The id of the copy. The default is `COPY`. */
  readonly copy?: string;
  /** The rank of the copy and the wait of one rank. */
  readonly rank?: number;
  readonly rankDelay?: number;
  /** The check-in link of each check-in (AL-273). */
  readonly link?: (checkIn: string) => string | undefined;
}

function open(options: OpenOptions = {}) {
  const clock = options.clock ?? fakeWallClock(T0);
  const log = options.log ?? openRuntimeLog(":memory:");
  const calls = { send: [], cancel: [], status: [] } satisfies Calls as Required<Calls>;
  const channels = [channel(PUSH, () => clock.now(), calls, options.fail), channel(MAIL, () => clock.now(), calls, options.fail, options.status, options.key)];
  const runtime = openRuntime({
    log,
    clock,
    sources: [],
    watch: () => ({ places: [PLACE], kinds: ["met"] }),
    view: VIEW,
    run: `run-${options.copy ?? COPY}-${String(clock.now())}`,
    copy: options.copy ?? COPY,
    delivery: { recipients: [RECIPIENT], channels, pollEvery: 30_000, retry: 15_000, callLimit: 10_000, flightLimit: 40_000 },
    checkIns: {
      checkIns: [options.config ?? CONFIG],
      recipients: [RECIPIENT],
      contacts: CONTACTS,
      channels,
      callLimit: 10_000,
      retry: MINUTE,
      ...(options.rank === undefined ? {} : { rank: options.rank }),
      ...(options.rankDelay === undefined ? {} : { rankDelay: options.rankDelay }),
      ...(options.link === undefined ? {} : { link: options.link }),
    },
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

  it("folds the check-ins of another copy apart, and the plan reads the two records (AL-68-runtime-2)", () => {
    const start = { ...tapEvent("daily", "ui", false, T0 + HOUR, 0), id: "checkin:start:daily", kind: "start" as const };
    const imported = (event: ReturnType<typeof tapEvent>) => ({ id: `copy-b/${event.id}`, at: event.at, type: "import" as const, time: event.time, from: "copy-b", event });
    let state = fold(EMPTY_RUNTIME, start, { sources: [] });
    state = fold(state, imported({ ...start, time: T0 }), { sources: [] });
    state = fold(state, imported(tapEvent("daily", PUSH, true, T0 + 2 * HOUR, 0)), { sources: [] });
    expect(state.checkIns?.["daily"]).toEqual({ since: T0 + HOUR, taps: [] });
    expect(state.importedCheckIns?.["daily"]).toEqual({ since: T0, taps: [{ checkIn: "daily", at: T0 + 2 * HOUR, via: PUSH, duress: true }] });
    expect(checkInTrack(state, "daily")).toEqual({ since: T0, taps: [{ checkIn: "daily", at: T0 + 2 * HOUR, via: PUSH, duress: true }] });
    expect(checkInTrack(state, "other")).toBeUndefined();
    // A step of the wall clock of this copy does not move the times of another copy.
    const stepped = fold(state, { id: "clock:1", at: new Date(T0 + 3 * HOUR).toISOString(), type: "clock", time: T0 + 3 * HOUR, size: -MINUTE }, { sources: [] });
    expect(stepped.importedCheckIns).toEqual(state.importedCheckIns);
    expect(stepped.checkIns?.["daily"]?.since).toBe(T0 + HOUR - MINUTE);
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
  it("puts the check-in link of this copy in each reminder, and in no message to a contact (AL-273)", async () => {
    const link = checkInLink("https://intake.example.net", "fake-link-token", "daily");
    const { clock, runtime, calls } = open({ link: (id) => (id === "daily" ? link : undefined) });
    await runtime.pass();
    await clock.advance(DUE - T0);
    await runtime.pass();
    expect(calls.send.map((sent) => [sent.message.url, sent.message.urlTitle])).toEqual([[link, CHECK_IN_LINK_TITLE]]);
    expect(calls.send[0]?.message.body).toContain("Open the link to check in.");
    await clock.advance(15 * MINUTE);
    await runtime.pass();
    expect(titles(calls)).toEqual(["fake-user: Check in now", "contact-a@example.com: Missed check-in"]);
    expect(calls.send[1]?.message.url).toBeUndefined();
    // With no link, the reminder has no URL and no line about a link.
    const plain = open();
    await plain.runtime.pass();
    await plain.clock.advance(DUE - T0);
    await plain.runtime.pass();
    expect(plain.calls.send[0]?.message.url).toBeUndefined();
    expect(plain.calls.send[0]?.message.body).not.toContain("link");
  });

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

  it("reads the receipt of the message to a contact in a drill, and writes the acknowledgment one time", async () => {
    let status: DeliveryStatus = { state: "accepted", at: DUE };
    const { clock, log, runtime, calls } = open({ config: { ...CONFIG, drill: true, receipt: true }, status: () => status });
    await runtime.pass();
    await clock.advance(DUE - T0);
    await runtime.pass();
    await clock.advance(15 * MINUTE);
    const told = await runtime.pass();
    const at = DUE + 15 * MINUTE;
    expect(calls.send.at(-1)?.message).toMatchObject({ title: "Drill: Missed check-in", level: "life-safety", expires: at + 5 * MINUTE });
    // The first read is 30 seconds after the send. Before it, the step reads nothing.
    expect(calls.status).toEqual([]);
    expect(told.wakeAt).toBeLessThanOrEqual(at + 30_000);
    await clock.advance(30_000);
    expect((await runtime.pass()).checkIns?.acknowledged).toEqual([]);
    expect(calls.status).toEqual([{ receipt: "mail-2" }]);
    // The contact acknowledges. The next read writes the time of the acknowledgment.
    status = { state: "acknowledged", at: at + 40_000 };
    await clock.advance(30_000);
    const pass = await runtime.pass();
    const delivery = runtime.state().merge.deliveries.find((entry) => entry.channel === MAIL);
    const acknowledgment = { incident: delivery?.incident, level: "life-safety", person: "checkin:daily:contact-a", at: at + 40_000, via: MAIL };
    expect(pass.checkIns?.acknowledged).toEqual([acknowledgment]);
    expect([...log.read()].flatMap((event) => (event.type === "acknowledgment" ? [event.acknowledgment] : []))).toEqual([acknowledgment]);
    // No later read goes, also after a restart. The acknowledgment of a contact does not end the cycle of the person.
    await clock.advance(MINUTE);
    const later = await runtime.pass();
    expect(later.checkIns?.plans[0]?.plan.state).toBe("told");
    const again = open({ log, clock, config: { ...CONFIG, drill: true, receipt: true }, status: () => status });
    await again.runtime.pass();
    expect([calls.status.length, again.calls.status.length, again.calls.send.length]).toEqual([2, 0, 0]);
    log.close();
  });

  it("asks a contact for the key 1 only in a message with a receipt, on a channel that takes the key", async () => {
    for (const [key, receipt] of [[true, true], [true, false], [false, true]] as const) {
      const { clock, log, runtime, calls } = open({ key, config: { ...CONFIG, drill: true, receipt } });
      await runtime.pass();
      await clock.advance(DUE - T0);
      await runtime.pass();
      await clock.advance(15 * MINUTE);
      await runtime.pass();
      const told = calls.send.at(-1);
      const delivery = runtime.state().merge.deliveries.find((entry) => entry.channel === MAIL);
      expect(told?.to).toBe("contact-a@example.com");
      expect(told?.message.press).toEqual(key && receipt ? ackPress(delivery!.key) : undefined);
      log.close();
    }
  });

  it("ends the reads of a receipt that expired, and tells a read that failed", async () => {
    let status = (): DeliveryStatus => {
      throw new Error("The fake status failed.");
    };
    const { clock, log, runtime, calls } = open({ config: { ...CONFIG, drill: true, receipt: true }, status: () => status() });
    await runtime.pass();
    await clock.advance(DUE - T0);
    await runtime.pass();
    await clock.advance(15 * MINUTE);
    await runtime.pass();
    await clock.advance(30_000);
    const failed = await runtime.pass();
    expect(failed.checkIns?.failures).toEqual([{ key: expect.stringContaining("status:") as string, channel: MAIL, message: "The status threw: The fake status failed." }]);
    status = () => ({ state: "expired", at: clock.now(), reason: "The repeats stopped." });
    for (let pass = 0; pass < 4; pass += 1) {
      await clock.advance(30_000);
      await runtime.pass();
    }
    expect(calls.status.length).toBe(2);
    expect([...log.read()].some((event) => event.type === "acknowledgment")).toBe(false);
    log.close();
  });

  it("reads no receipt with no field receipt", async () => {
    const { clock, log, runtime, calls } = open({ config: { ...CONFIG, drill: true } });
    await runtime.pass();
    await clock.advance(DUE - T0);
    await runtime.pass();
    await clock.advance(15 * MINUTE);
    await runtime.pass();
    await clock.advance(MINUTE);
    await runtime.pass();
    expect(calls.send.length).toBe(2);
    expect(calls.status).toEqual([]);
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

describe("the check-ins of two copies (AL-68-runtime-2)", () => {
  const RANK_WAIT = 2 * MINUTE;
  type Copy = ReturnType<typeof open>;

  // The read of all the shared events of a copy by another copy, through JSON as on the wire.
  function read(reader: Copy, writer: Copy, from: string): void {
    for (;;) {
      const parsed = parsePage(JSON.parse(JSON.stringify(writer.runtime.share(reader.runtime.position(from)))));
      if (parsed.tag !== "ok") throw new Error(parsed.error.join(" "));
      const taken = reader.runtime.take(parsed.value);
      expect(taken.problems).toEqual([]);
      if (taken.imports === 0) return;
    }
  }

  // Two copies on one clock: copy a of rank 0 and copy b of rank 1. Each pass of the two ends with a read of each copy by the other.
  function pair(config: CheckInConfig = CONFIG) {
    const clock = fakeWallClock(T0);
    const a = open({ clock, config, copy: "copy-a", rank: 0, rankDelay: RANK_WAIT });
    const b = open({ clock, config, copy: "copy-b", rank: 1, rankDelay: RANK_WAIT });
    const sync = (): void => {
      read(b, a, "copy-a");
      read(a, b, "copy-b");
    };
    const pass = async (...copies: readonly Copy[]): Promise<void> => {
      for (const one of copies) {
        await one.runtime.pass();
        sync();
      }
    };
    const close = (): void => {
      a.log.close();
      b.log.close();
    };
    return { clock, a, b, pass, close };
  }

  it("ends the cycle on copy b with a tap on copy a", async () => {
    const { clock, a, b, pass, close } = pair();
    await pass(a, b);
    // The tap on copy a comes before the due time. Copy b gets it by the exchange.
    await clock.advance(DUE - T0 - HOUR);
    expect(a.runtime.checkIn("daily", "ui", false)).toBe(true);
    await pass(a, b);
    expect(b.runtime.state().importedCheckIns?.["daily"]?.taps.map((tap) => tap.at)).toEqual([DUE - HOUR]);
    expect(b.runtime.state().checkIns?.["daily"]?.taps).toEqual([]);
    // After the old due time and its rank wait, neither copy sends a reminder or a message to a contact.
    for (const step of [HOUR, 20 * MINUTE, 20 * MINUTE]) {
      await clock.advance(step);
      await pass(a, b);
    }
    expect(a.calls.send).toEqual([]);
    expect(b.calls.send).toEqual([]);
    const plan = (await b.runtime.pass()).checkIns?.plans[0]?.plan;
    expect(plan?.state).toBe("waiting");
    expect(plan?.cycle.due).toBe(DUE - HOUR + 24 * HOUR);
    close();
  });

  it("sends from copy b of rank 1 only after its rank wait", async () => {
    // Copy a stops after its first pass. Copy b waits its rank before each send.
    const { clock, b, pass, close } = pair();
    await pass(b);
    await clock.advance(DUE - T0);
    await pass(b);
    expect(b.calls.send).toEqual([]);
    await clock.advance(RANK_WAIT);
    await pass(b);
    expect(titles(b.calls)).toEqual(["fake-user: Check in now"]);
    // The cancel window starts at the reminder of copy b. Then the contact also waits the rank of copy b.
    await clock.advance(15 * MINUTE);
    await pass(b);
    expect(titles(b.calls)).toEqual(["fake-user: Check in now"]);
    await clock.advance(RANK_WAIT);
    await pass(b);
    expect(titles(b.calls)).toEqual(["fake-user: Check in now", "contact-a@example.com: Missed check-in"]);
    close();
  });

  it("sends nothing from copy b of rank 1 when copy a of rank 0 sent", async () => {
    const { clock, a, b, pass, close } = pair();
    await pass(a, b);
    for (const step of [DUE - T0, RANK_WAIT, 13 * MINUTE, RANK_WAIT, RANK_WAIT, HOUR]) {
      await clock.advance(step);
      await pass(a, b);
    }
    expect(titles(a.calls)).toEqual(["fake-user: Check in now", "contact-a@example.com: Missed check-in"]);
    expect(b.calls.send).toEqual([]);
    close();
  });

  it("gives no later message after a duress tap that copy a shares with copy b", async () => {
    const config: CheckInConfig = { ...CONFIG, code: { secret: "USUAL" }, duress: { code: { secret: "DURESS" } } };
    const { clock, a, b, pass, close } = pair(config);
    await pass(a, b);
    // The missed check-in: copy a sends the reminder and the message to the contact.
    for (const step of [DUE - T0, 15 * MINUTE, RANK_WAIT]) {
      await clock.advance(step);
      await pass(a, b);
    }
    expect(titles(a.calls)).toEqual(["fake-user: Check in now", "contact-a@example.com: Missed check-in"]);
    // The duress tap ends the cycle. The contact gets the silent alarm, and no message tells that the missed check-in is over.
    await clock.advance(MINUTE);
    expect(a.runtime.checkIn("daily", "ui", true)).toBe(true);
    await pass(a, b);
    expect(b.runtime.state().importedCheckIns?.["daily"]?.taps).toEqual([{ checkIn: "daily", at: DUE + 18 * MINUTE, via: "ui", duress: true }]);
    for (const step of [RANK_WAIT, RANK_WAIT, HOUR]) {
      await clock.advance(step);
      await pass(a, b);
    }
    expect(titles(a.calls)).toEqual(["fake-user: Check in now", "contact-a@example.com: Missed check-in", "contact-a@example.com: Silent alarm"]);
    expect(b.calls.send).toEqual([]);
    expect(b.calls.cancel).toEqual([]);
    close();
  });
});

describe("the procedure alerts.checkin on the host of the intake (AL-68)", () => {
  const TOKEN = "fake-tell-token-".padEnd(TELL_TOKEN_LENGTH, "0");
  const tell: TellIntake = { take: () => ({ persons: 0, link: "none" }), drain: () => [] };

  // This function starts the host with the intake of the check-ins, gives the address of its procedures to the body, and stops the host.
  async function withHost(checkIn: CheckInIntake, body: (address: string) => Promise<void>, extra: { readonly checkInToken?: string; readonly intake?: TellIntake; readonly phoneOrigin?: string } = {}): Promise<void> {
    const host = runtimeHost({
      tell: { intake: extra.intake ?? tell, token: TOKEN, port: 0, checkIn, ...(extra.checkInToken === undefined ? {} : { checkInToken: extra.checkInToken }), ...(extra.phoneOrigin === undefined ? {} : { phoneOrigin: extra.phoneOrigin }) },
    });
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
      await body(address);
    } finally {
      await life.shutdown("the test ended");
      expect(await life.done).toBe(0);
    }
  }

  it("takes a tap with the token of the intake, and refuses a call with no token", async () => {
    const taps: string[] = [];
    const checkIn = createCheckInIntake({ checkIns: [CONFIG], secret: () => undefined, tap: (id) => taps.push(id) > 0 });
    await withHost(checkIn, async (address) => {
      const post = (headers: Record<string, string>) => fetch(`${address}/alerts/checkin`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ checkIn: "daily" }) });
      const taken = await post({ authorization: `Bearer ${TOKEN}` });
      expect(taken.status).toBe(200);
      expect(JSON.stringify(await taken.json())).toContain("true");
      expect((await post({})).status).toBe(401);
      expect(taps).toEqual(["daily"]);
    });
  });

  // The script of the page in a fake browser: the elements of the page, the fragment of the link and a fetch to the host.
  function openPage(pageUrl: string, hash: string) {
    const lower = CHECK_IN_PAGE.toLowerCase();
    const open = lower.indexOf("<script>");
    const close = lower.lastIndexOf("</script");
    if (open < 0 || close < open) throw new Error("The page has no script.");
    const script = CHECK_IN_PAGE.slice(open + "<script>".length, close);
    let submit: ((event: { preventDefault(): void }) => Promise<void>) | undefined;
    const form = {
      addEventListener: (type: string, listener: typeof submit) => {
        if (type === "submit") submit = listener;
      },
    };
    const code = { value: "" };
    const button = { disabled: false };
    const note = { textContent: "", dataset: {} as Record<string, string> };
    const elements: Record<string, unknown> = { form, code, button, note };
    const sent: { readonly url: string; readonly init: RequestInit }[] = [];
    const browserFetch = (url: string, init: RequestInit) => {
      sent.push({ url, init });
      // A browser adds the origin of the page to a POST. The fake browser does the same.
      return fetch(new URL(url, pageUrl), { method: init.method ?? "GET", headers: { ...(init.headers as Record<string, string>), origin: new URL(pageUrl).origin }, body: init.body ?? null });
    };
    const listeners = new Map<string, () => void>();
    const loads = { count: 0 };
    runInNewContext(script, { document: { getElementById: (id: string) => elements[id] }, location: { hash, reload: () => (loads.count += 1) }, addEventListener: (type: string, listener: () => void) => listeners.set(type, listener), fetch: browserFetch, URLSearchParams, JSON });
    const tap = async (typed: string): Promise<string> => {
      if (submit === undefined) throw new Error("The page has no submit handler.");
      code.value = typed;
      await submit({ preventDefault: () => undefined });
      expect(code.value).toBe("");
      return note.textContent;
    };
    return { tap, button, note, sent, listeners, loads };
  }

  // A proxy of the private network on another origin. It sends each request to the listener of the intake with the host of
  // the listener, as a phone away from home reaches it. The target comes later, because the host takes the origin of the proxy.
  async function openProxy(): Promise<{ readonly origin: string; target(address: string): void; close(): Promise<void> }> {
    let to: URL | undefined;
    const server = createServer((req, res) => {
      if (to === undefined) {
        res.writeHead(502);
        res.end();
        return;
      }
      const forward = request({ host: to.hostname, port: to.port, path: req.url, method: req.method, headers: { ...req.headers, host: to.host } }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      forward.on("error", () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(forward);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return {
      origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
      target: (address) => {
        to = new URL(address);
      },
      close: () => new Promise<void>((done) => server.close(() => done())),
    };
  }

  // One POST of a tap to the listener with the given Host and Origin headers, as a proxy that keeps the host sends it.
  function postWith(address: string, headers: Record<string, string>, token: string): Promise<number> {
    const to = new URL(address);
    return new Promise((done, fail) => {
      const body = JSON.stringify({ checkIn: "daily" });
      const sent = request({ host: to.hostname, port: to.port, path: `${to.pathname.replace(/\/$/u, "")}/alerts/checkin`, method: "POST", headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), authorization: `Bearer ${token}`, ...headers } }, (answer) => {
        answer.resume();
        answer.on("end", () => done(answer.statusCode ?? 0));
      });
      sent.on("error", fail);
      sent.end(body);
    });
  }

  it("opens the check-in link of a reminder through a proxy on another origin, with the token of the links only (AL-273)", async () => {
    const LINK_TOKEN = "fake-link-token-".padEnd(TELL_TOKEN_LENGTH, "1");
    const taps: string[] = [];
    let tells = 0;
    const counted: TellIntake = {
      take: () => {
        tells += 1;
        return { persons: 0, link: "none" };
      },
      drain: () => [],
    };
    const checkIn = createCheckInIntake({ checkIns: [CONFIG], secret: () => undefined, tap: (id) => taps.push(id) > 0 });
    const proxy = await openProxy();
    try {
      await withHost(
        checkIn,
        async (address) => {
          const base = new URL(address);
          proxy.target(base.origin);
          const link = new URL(checkInLink(proxy.origin, LINK_TOKEN, "daily"));
          expect(link.pathname).toBe(CHECK_IN_PAGE_PATH);
          const hash = link.hash;
          link.hash = "";
          // The request of the page holds no token: the token is in the fragment, and a browser does not send it.
          expect(link.href).not.toContain(LINK_TOKEN);
          expect((await fetch(link.href)).status).toBe(200);
          // The page posts from the origin of the proxy, and the host of the request is the host of the listener.
          expect(await openPage(link.href, hash).tap("")).toBe(CHECK_IN_PAGE_TEXTS.taken);
          expect(taps).toEqual(["daily"]);
          // The token of the links gets no other procedure of the intake.
          const told = await fetch(`${proxy.origin}${base.pathname.replace(/\/$/u, "")}/alerts/tell`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${LINK_TOKEN}` }, body: JSON.stringify({ text: "x" }) });
          expect(told.status).not.toBe(200);
          expect(tells).toBe(0);
          // A page of another origin gets no tap, also with the token.
          expect(await postWith(address, { origin: "https://other.example.org" }, LINK_TOKEN)).toBe(403);
          expect(taps).toEqual(["daily"]);
        },
        { checkInToken: LINK_TOKEN, intake: counted, phoneOrigin: proxy.origin },
      );
    } finally {
      await proxy.close();
    }
    // The host refuses a token of the links that is the token of the intake.
    expect(() => runtimeHost({ tell: { intake: counted, token: TOKEN, port: 0, checkIn, checkInToken: TOKEN } })).toThrow(/another part/u);
  });

  it("takes a tap through a proxy that keeps the host name of the phone origin (AL-273)", async () => {
    const LINK_TOKEN = "fake-link-token-".padEnd(TELL_TOKEN_LENGTH, "2");
    const taps: string[] = [];
    const checkIn = createCheckInIntake({ checkIns: [CONFIG], secret: () => undefined, tap: (id) => taps.push(id) > 0 });
    await withHost(
      checkIn,
      async (address) => {
        expect(await postWith(address, { host: "intake.example.net", origin: "https://intake.example.net" }, LINK_TOKEN)).toBe(200);
        expect(taps).toEqual(["daily"]);
        // Another host name and another origin stay refused.
        expect(await postWith(address, { host: "other.example.org", origin: "https://other.example.org" }, LINK_TOKEN)).toBe(403);
        expect(await postWith(address, { host: "intake.example.net", origin: "https://other.example.org" }, LINK_TOKEN)).toBe(403);
        expect(taps).toEqual(["daily"]);
      },
      { checkInToken: LINK_TOKEN, phoneOrigin: "https://intake.example.net" },
    );
  });

  it("serves the check-in page with a strict policy and no token (AL-68-runtime-2)", async () => {
    const checkIn = createCheckInIntake({ checkIns: [CONFIG], secret: () => undefined, tap: () => true });
    await withHost(checkIn, async (address) => {
      const pageUrl = new URL(CHECK_IN_PAGE_PATH, address).href;
      const page = await fetch(pageUrl);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toBe(CHECK_IN_PAGE);
      expect(html).not.toContain(TOKEN);
      expect(html).not.toMatch(/<script[^>]*src|<link|<img|@import|url\(|https?:\/\//iu);
      const policy = page.headers.get("content-security-policy") ?? "";
      expect(policy).toBe(CHECK_IN_PAGE_POLICY);
      expect(policy).toMatch(/^default-src 'none'; script-src 'sha256-[^']+'; style-src 'sha256-[^']+'; connect-src 'self'/u);
      // The hashes of the policy are the hashes of the script and of the style of the page.
      for (const [tag, directive] of [
        ["script", "script-src"],
        ["style", "style-src"],
      ] as const) {
        const text = new RegExp(`<${tag}>([\\s\\S]*)</${tag}>`, "u").exec(html)?.[1] ?? "";
        expect(policy).toContain(`${directive} 'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`);
      }
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(page.headers.get("cache-control")).toBe("no-store");
      expect(page.headers.get("referrer-policy")).toBe("no-referrer");
      expect(page.headers.get("x-frame-options")).toBe("DENY");
      expect((await fetch(pageUrl, { method: "HEAD" })).status).toBe(200);
      // A POST to the path of the page is not a request of the page.
      expect((await fetch(pageUrl, { method: "POST" })).status).not.toBe(200);
    });
  });

  it("loads again for a second link in the same tab, thus the button is not for the check-in of the first link", () => {
    const page = openPage("http://127.0.0.1:1", `#token=${TOKEN}&checkin=daily`);
    expect(page.loads.count).toBe(0);
    page.listeners.get("hashchange")?.();
    expect([page.loads.count, page.sent]).toEqual([1, []]);
  });

  it("gives one answer to a usual and a duress tap on the page, and a refusal tells no code (AL-68-runtime-2)", async () => {
    const taps: [string, boolean][] = [];
    const secret = (name: string) => ({ USUAL: "1234", DURESS: "9876" })[name];
    const coded: CheckInConfig = { ...CONFIG, code: { secret: "USUAL" }, duress: { code: { secret: "DURESS" } } };
    const checkIn = createCheckInIntake({ checkIns: [coded], secret, tap: (id, duress) => taps.push([id, duress]) > 0 });
    await withHost(checkIn, async (address) => {
      const pageUrl = new URL(CHECK_IN_PAGE_PATH, address).href;
      const opened = openPage(pageUrl, `#token=${TOKEN}&checkin=daily`);
      expect(opened.button.disabled).toBe(false);
      expect(await opened.tap("1234")).toBe(CHECK_IN_PAGE_TEXTS.taken);
      expect(await opened.tap("9876")).toBe(CHECK_IN_PAGE_TEXTS.taken);
      expect(taps).toEqual([
        ["daily", false],
        ["daily", true],
      ]);
      // A wrong code gets the fixed refusal, with no code in it.
      const refused = await opened.tap("0000");
      expect(refused).toBe(CHECK_IN_PAGE_TEXTS.refused);
      expect(refused).not.toMatch(/0000|1234|9876/u);
      expect(taps.length).toBe(2);
      // The page sends the token only in the header of the call, and the code only in the body.
      expect(opened.sent.map((call) => call.url)).toEqual(["tell/alerts/checkin", "tell/alerts/checkin", "tell/alerts/checkin"]);
      for (const call of opened.sent) {
        expect(call.init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
        expect((call.init.headers as Record<string, string>)["authorization"]).toBe(`Bearer ${TOKEN}`);
      }
      expect(JSON.parse(opened.sent[0]!.init.body as string)).toEqual({ checkIn: "daily", code: "1234" });
      // A wrong token gets the same refusal. A link with no token disables the button.
      expect(await openPage(pageUrl, "#token=wrong&checkin=daily").tap("1234")).toBe(CHECK_IN_PAGE_TEXTS.refused);
      const broken = openPage(pageUrl, "#checkin=daily");
      expect(broken.button.disabled).toBe(true);
      expect(broken.note.textContent).toBe(CHECK_IN_PAGE_TEXTS.link);
      expect(taps.length).toBe(2);
    });
  });
});
