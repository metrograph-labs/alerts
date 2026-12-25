import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { ACK_PRESS_SYSTEM, CHECK_IN_SYSTEM, DRILL_SUBJECT, drillRules, type ChannelDescriptor, type ChannelId, type ChannelProcedures, type DrillConfig, type EscalationPolicy, type Message, type PersonId, type PlaceId, type Recipient, type WatchedPlace } from "@mark1russell7/alerts";
import { ACK_PRESS_TEXTS, ackPressUrl, checkInPressFunction, createTwilioCallChannel, readAckPress, type CheckInPressItem, type TwilioFetch } from "@mark1russell7/alerts-channel-twilio";
import { describe, expect, it } from "vitest";
import { ackPressReads, callPresses } from "./ack-press.ts";
import { drillRunOf } from "./drills.ts";
import { openRuntimeLog } from "./log.ts";
import { openRuntime } from "./runtime.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const CALL = "twilio-call" as ChannelId;
const PUSH = "pushover" as ChannelId;
const PERSON = "person-1" as PersonId;
const COPY = "copy-a";
// Fake credentials, SIDs and numbers: no value is real, and the country code +999 has no country.
const CREDENTIALS = { accountSid: `AC${"0".repeat(32)}`, secret: "fake-secret" };
const SERVICE = `IS${"1".repeat(32)}`;
const SID = (n: number): string => `CA${String(n).padStart(32, "0")}`;
const BASE = "https://functions.example.net";

// Saturday 4 April 2026, 12:00 in Chicago: in the window of the drill.
const T0 = Date.UTC(2026, 3, 4, 17, 0, 0);
const DRILL: DrillConfig = { id: "call-weekly", person: PERSON, path: { kind: "channel", channel: CALL }, every: 6 * DAY, window: { zone: "America/Chicago", start: "11:00", end: "17:00", days: [6] }, ackWithin: 30 * MINUTE };
const POLICIES: readonly EscalationPolicy[] = [
  { level: "life-safety", steps: [{ channel: CALL, at: 0 }], exhaustedAfter: 20 * MINUTE },
  { level: "notice", steps: [{ channel: PUSH, at: 0 }], exhaustedAfter: 10 * MINUTE },
];
const RECIPIENT: Recipient = { watch: { person: PERSON, places: [], rules: [], subjects: [{ system: DRILL_SUBJECT }] }, policies: POLICIES, addresses: { "twilio-call": { to: "+99900000002" }, pushover: { user: "fake-user" } }, channelRules: drillRules(DRILL) };
const PLACE: WatchedPlace = { id: "place:a" as PlaceId, codes: [{ system: "ugc", code: "KSZ083" }], bufferKm: 0 };

/** A fake Twilio with calls and one Sync map. `press` operates the real press Function, as the runtime of Twilio does. */
function twilio(now: () => number) {
  const calls: string[] = [];
  const items: CheckInPressItem[] = [];
  const sync = { up: true, hangs: false };
  const fetch: TwilioFetch = async (url, init) => {
    const answer = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body), headers: { get: () => null } });
    if (url.includes("/Maps/presses/Items") && sync.hangs) return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    if (url.includes("/Maps/presses/Items")) return sync.up ? answer(200, { items: items.map(({ key, data }) => ({ key, data })), meta: { next_page_url: null } }) : answer(503, {});
    if (init.method === "POST") {
      calls.push(new URLSearchParams(init.body ?? "").get("Twiml") ?? "");
      return answer(201, { sid: SID(calls.length), status: "queued" });
    }
    return answer(200, { sid: SID(calls.length), status: "completed", answered_by: "human" });
  };
  const press = async (call: number, digits: string) => {
    const action = /action="([^"]*)"/u.exec(calls[call - 1] ?? "")?.[1]?.replaceAll("&amp;", "&");
    if (action === undefined) throw new Error("The call asks for no key.");
    const params = Object.fromEntries(new URL(action).searchParams);
    return (await checkInPressFunction({ record: async (item) => void items.push(item), now, log: () => {} }, { ...params, Digits: digits, CallSid: SID(call) })).body;
  };
  return { fetch, calls, press, sync };
}

function open(options: { readonly callAck?: boolean } = {}) {
  const clock = fakeWallClock(T0);
  const log = openRuntimeLog(":memory:");
  const now = () => clock.now();
  const server = twilio(now);
  const press = callPresses({ base: () => BASE, service: () => SERVICE, callAck: options.callAck ?? true });
  const reads = ackPressReads({ service: () => SERVICE, read: (service, call, signal) => readAckPress({ credentials: CREDENTIALS, fetch: server.fetch, service, call }, signal) });
  const call = createTwilioCallChannel({ credentials: CREDENTIALS, from: "+99900000001", fetch: server.fetch, now, timeoutMs: 200, ...(options.callAck === false ? {} : { press, pressed: reads }) });
  const pushed: Message[] = [];
  const describePush: ChannelDescriptor = { id: PUSH, title: "Push", dependsOn: [], uses: ["internet", "dns"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 };
  const push: ChannelProcedures = {
    describe: () => describePush,
    send: async ({ message }) => (pushed.push(message), { ok: true, receipt: { receipt: `push-${String(pushed.length)}` }, accepted: now() }),
    status: async () => ({ state: "delivered", at: now() }),
    cancel: async () => {},
  };
  const runtime = openRuntime({
    log,
    clock,
    sources: [],
    watch: () => ({ places: [PLACE], kinds: ["met"] }),
    view: { places: [PLACE], kinds: ["met"], expectations: [], delay: { quantile: 0.9, level: 0.9 } },
    run: "run-1",
    copy: COPY,
    delivery: { recipients: [RECIPIENT], channels: [call, push], pollEvery: 30 * SECOND, retry: 15 * SECOND, callLimit: 10 * SECOND, flightLimit: 40 * SECOND },
    drills: [{ drill: DRILL }],
  });
  const step = async (by: number) => {
    await clock.advance(by);
    return runtime.pass();
  };
  return { clock, log, runtime, server, pushed, step };
}

describe("the key 1 of an alert call", () => {
  it("passes a drill of the call path: the press acknowledges the run at the time of the press", async () => {
    const { log, runtime, server, pushed, step } = open();
    await runtime.pass();
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]).toContain(`action="${ackPressUrl(BASE)}"`);
    await step(20 * SECOND);
    expect(await server.press(1, "1")).toContain(ACK_PRESS_TEXTS.taken);
    await step(10 * SECOND);
    await step(SECOND);
    expect(drillRunOf(runtime.state(), COPY, DRILL)?.acked).toBe(T0 + 20 * SECOND);
    const acks = [...log.read()].flatMap((event) => (event.type === "acknowledgment" ? [event.acknowledgment] : []));
    expect(acks).toMatchObject([{ person: PERSON, level: "life-safety", via: CALL, at: T0 + 20 * SECOND }]);
    await step(DRILL.ackWithin);
    expect(pushed).toEqual([]);
    log.close();
  });

  it("fails the drill when the person presses another key or no key", async () => {
    const { log, runtime, server, pushed, step } = open();
    await runtime.pass();
    expect(await server.press(1, "2")).toContain(ACK_PRESS_TEXTS.key);
    await step(MINUTE);
    await step(DRILL.ackWithin);
    expect(drillRunOf(runtime.state(), COPY, DRILL)?.acked).toBeUndefined();
    expect(pushed.map((message) => message.title)).toEqual(["The drill call-weekly failed: no acknowledgment came in 30 minutes."]);
    log.close();
  });

  it("takes the press after an outage of Sync, and an outage does not make a failure of the channel", async () => {
    const { log, runtime, server, pushed, step } = open();
    await runtime.pass();
    await server.press(1, "1");
    server.sync.up = false;
    for (let poll = 0; poll < 6; poll += 1) await step(30 * SECOND);
    expect(drillRunOf(runtime.state(), COPY, DRILL)?.acked).toBeUndefined();
    expect(pushed).toEqual([]);
    server.sync.up = true;
    await step(30 * SECOND);
    await step(SECOND);
    expect(drillRunOf(runtime.state(), COPY, DRILL)?.acked).toBe(T0);
    log.close();
  });

  it("takes the press after a time with a Sync that hangs, and the state of the call still comes", { timeout: 5_000 }, async () => {
    const { log, runtime, server, pushed, step } = open();
    await runtime.pass();
    await server.press(1, "1");
    server.sync.hangs = true;
    for (let poll = 0; poll < 3; poll += 1) expect((await step(30 * SECOND)).delivery?.failures).toEqual([]);
    expect(drillRunOf(runtime.state(), COPY, DRILL)?.acked).toBeUndefined();
    expect(pushed).toEqual([]);
    server.sync.hangs = false;
    await step(30 * SECOND);
    await step(SECOND);
    expect(drillRunOf(runtime.state(), COPY, DRILL)?.acked).toBe(T0);
    log.close();
  });

  it("asks for no key without the switch", async () => {
    const { log, runtime, server } = open({ callAck: false });
    await runtime.pass();
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]).not.toContain("<Gather");
    log.close();
  });
});

describe("the address of the press of a call", () => {
  const ack = { system: ACK_PRESS_SYSTEM, id: "key-1" };
  const daily = { system: CHECK_IN_SYSTEM, id: "daily" };
  const parts = { base: () => BASE, service: () => SERVICE };

  it("gives no function when no call can ask for a key", () => {
    expect(callPresses({ ...parts, callAck: false })).toBeUndefined();
  });

  it("gives each address only for its own switch and only after a good deploy with Sync", () => {
    const checkIn = (base: string, id: string, code: boolean) => `${base}/${id}/${String(code)}`;
    const both = callPresses({ ...parts, callAck: true, checkIn })!;
    expect([both(ack, false), both(daily, true), both({ system: "other", id: "x" }, false)]).toEqual([ackPressUrl(BASE), `${BASE}/daily/true`, undefined]);
    const alerts = callPresses({ ...parts, callAck: true })!;
    expect([alerts(ack, false), alerts(daily, false)]).toEqual([ackPressUrl(BASE), undefined]);
    const reminders = callPresses({ ...parts, callAck: false, checkIn })!;
    expect([reminders(ack, false), reminders(daily, false)]).toEqual([undefined, `${BASE}/daily/false`]);
    for (const early of [{ ...parts, base: () => undefined }, { ...parts, service: () => undefined }]) expect(callPresses({ ...early, callAck: true, checkIn })!(ack, false)).toBeUndefined();
  });
});
