import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import {
  DRILL_SUBJECT,
  drillRules,
  EMPTY_STATE,
  messageKey,
  reportId,
  type Acknowledgment,
  type ChannelId,
  type ChannelProcedures,
  type Delivery,
  type DrillConfig,
  type EscalationPolicy,
  type Message,
  type ObservationId,
  type PersonId,
  type PlaceId,
  type Recipient,
  type Report,
  type SourceId,
  type SourceProcedures,
  type WatchedPlace,
} from "@mark1russell7/alerts";
import { ACK_LINK_TITLE, createPushoverChannel } from "@mark1russell7/alerts-channel-pushover";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { embeddedProcess, service } from "@mark1russell7/service";
import { SpanStatusCode } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { ms, seconds } from "@procedures/client";
import { describe, expect, it } from "vitest";
import { ACK_DURATION_METRIC, ACK_KEY, ACK_OUTCOME_ATTRIBUTE, ACK_REFUSALS, createAckIntake, type AckIntake } from "./ack-intake.ts";
import { ACK_LINK_LENGTH, ACK_PAGE, ACK_PAGE_PATH, ACK_PAGE_POLICY, ACK_PAGE_TEXTS, ackLink } from "./ack-page.ts";
import type { CheckInIntake } from "./checkin-intake.ts";
import { drillRunOf } from "./drills.ts";
import { parsePage } from "./exchange.ts";
import { linkAckOf } from "./link-ack.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { runtimeHost } from "./procedures-host.ts";
import { openRuntime, type RuntimeOptions } from "./runtime.ts";
import { startTelemetry } from "./telemetry.ts";
import { TELL_TOKEN_LENGTH, type TellIntake } from "./tell-intake.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
// Saturday 4 April 2026, 12:00 in Chicago (17:00 UTC): in the window of the drill.
const T0 = Date.UTC(2026, 3, 4, 17, 0, 0);
const API = "api" as SourceId;
const PUSHOVER = "pushover" as ChannelId;
const SMS = "sms" as ChannelId;
const PERSON = "person-1" as PersonId;
const ORIGIN = "https://intake.example.net";
// Fake tokens and keys. No real value is in this repository.
const TELL_TOKEN = "fake-tell-token-".padEnd(TELL_TOKEN_LENGTH, "0");
const ACK_TOKEN = "fake-ack-token-".padEnd(TELL_TOKEN_LENGTH, "1");
const LINK_TOKEN = "fake-link-token-".padEnd(TELL_TOKEN_LENGTH, "2");
const KEY = "a".repeat(64);

// A public place in Kansas: Sedgwick County KS.
const KANSAS: WatchedPlace = { id: "place:a" as PlaceId, codes: [{ system: "ugc", code: "KSZ083" }], bufferKm: 0 };
const VIEW: RuntimeOptions["view"] = { places: [KANSAS], kinds: ["met"], expectations: [], delay: { quantile: 0.9, level: 0.9 } };
const LIFE_SAFETY: EscalationPolicy = {
  level: "life-safety",
  steps: [
    { channel: PUSHOVER, at: 0 },
    { channel: SMS, at: 5 * MINUTE },
  ],
  exhaustedAfter: 20 * MINUTE,
};
const NOTICE: EscalationPolicy = { level: "notice", steps: [{ channel: SMS, at: 0 }], exhaustedAfter: 10 * MINUTE };
const DRILL: DrillConfig = { id: "push-weekly", person: PERSON, path: { kind: "channel", channel: PUSHOVER }, every: 6 * DAY, window: { zone: "America/Chicago", start: "11:00", end: "17:00", days: [6] }, ackWithin: 30 * MINUTE };
const ADDRESSES = { pushover: { user: "u".repeat(30) }, sms: { to: "fake-number" } };
const RECIPIENT: Recipient = { watch: { person: PERSON, places: [KANSAS.id], rules: [] }, policies: [LIFE_SAFETY, NOTICE], addresses: ADDRESSES };
const DRILL_RECIPIENT: Recipient = { ...RECIPIENT, watch: { person: PERSON, places: [], rules: [], subjects: [{ system: DRILL_SUBJECT }] }, channelRules: drillRules(DRILL) };

// One tornado warning for Sedgwick County, issued at T0, for 45 minutes.
const WARNING: Report = {
  id: reportId({ source: API, key: "w1", sent: T0 }),
  source: API,
  origin: "nws",
  key: "w1",
  references: [],
  correlation: [],
  status: "actual",
  op: "alert",
  kind: { code: "met.tornado", label: "Tornado Warning" },
  categories: ["met"],
  severity: "extreme",
  urgency: "immediate",
  certainty: "observed",
  response: ["shelter"],
  sent: T0,
  received: T0,
  expires: T0 + 45 * MINUTE,
  areas: [{ type: "code", system: "ugc", code: "KSZ083" }],
  about: [],
  sender: "w-nws.webmaster@noaa.gov",
  headline: "Tornado Warning issued April 4 at 12:00PM CDT by NWS Wichita KS",
  instruction: "TAKE COVER NOW!",
  observation: "api:w1" as ObservationId,
  parameters: {},
};
const SOURCE: SourceProcedures = {
  describe: () => ({ id: API, title: "The source api", origins: ["nws"], dependsOn: ["provider:api"], uses: ["internet"], kinds: ["met"], coverage: [{ type: "code", system: "ugc", code: "KSZ083" }], transport: "poll", interval: MINUTE, slowAfter: 10 * SECOND, auth: "none" }),
  fetch: async () => ({ ok: true, observations: [{ id: WARNING.observation, source: API, fetched: T0, contentType: "application/json", body: "{}", transport: { latency: 0 } }], complete: true }),
  map: () => ({ reports: [WARNING], problems: [] }),
};

// A fake server of the Pushover API: it keeps each call, and no person acknowledges a receipt.
function pushoverServer() {
  const calls: { readonly url: URL; readonly fields: Record<string, string> }[] = [];
  const answer = { request: "fake-request", receipt: "r".repeat(30), status: 1, acknowledged: 0, acknowledged_at: 0, expired: 0, canceled: 1 };
  return {
    sends: () => calls.filter((call) => call.url.pathname.endsWith("/messages.json")).map((call) => call.fields),
    cancels: () => calls.filter((call) => call.url.pathname.includes("cancel")).map((call) => call.url.pathname),
    fetch: async (url: string, init: { readonly body?: string | undefined }) => {
      calls.push({ url: new URL(url), fields: Object.fromEntries(new URLSearchParams(init.body ?? "")) });
      return { status: 200, text: async () => JSON.stringify(answer), headers: { get: () => null } };
    },
  };
}

interface OpenOptions {
  readonly clock?: ReturnType<typeof fakeWallClock>;
  readonly copy?: string;
  readonly drill?: boolean;
}

// A copy with the real Pushover channel, a fake channel of text messages and the acknowledgment link.
function open(options: OpenOptions = {}) {
  const clock = options.clock ?? fakeWallClock(T0);
  const copy = options.copy ?? "copy-a";
  const log: RuntimeLog = openRuntimeLog(":memory:");
  const pushover = pushoverServer();
  const sms: Message[] = [];
  const text: ChannelProcedures = {
    describe: () => ({ id: SMS, title: "SMS", dependsOn: [], uses: ["internet"], breaksThrough: false, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 }),
    send: async ({ message }) => {
      sms.push(message);
      return { ok: true, receipt: { receipt: `sms-${String(sms.length)}` }, accepted: clock.now() };
    },
    status: async () => ({ state: "delivered", at: clock.now() }),
    cancel: async () => undefined,
  };
  let wakes = 0;
  const runtime = openRuntime({
    log,
    clock,
    sources: options.drill === true ? [] : [SOURCE],
    watch: () => ({ places: [KANSAS], kinds: ["met"] }),
    view: VIEW,
    run: `run-${copy}`,
    copy,
    wake: () => {
      wakes += 1;
    },
    delivery: {
      recipients: [options.drill === true ? DRILL_RECIPIENT : RECIPIENT],
      channels: [createPushoverChannel({ token: "t".repeat(30), fetch: pushover.fetch, now: () => clock.now() }), text],
      pollEvery: 30 * SECOND,
      retry: 15 * SECOND,
      callLimit: 10 * SECOND,
      flightLimit: 40 * SECOND,
      ackLink: (key, title) => ackLink(ORIGIN, ACK_TOKEN, key, title),
    },
    ...(options.drill === true ? { drills: [{ drill: DRILL }] } : {}),
  });
  const acks = (): readonly Acknowledgment[] => runtime.state().merge.acks;
  return { clock, log, runtime, pushover, sms, acks, wakes: () => wakes };
}
type Copy = ReturnType<typeof open>;

// The key of the first message of a copy, as the page reads it: from the fragment of the link of the message.
function keyOf(copy: Copy): string {
  const url = copy.pushover.sends()[0]?.["url"];
  if (url === undefined) throw new Error("The message has no link.");
  return new URLSearchParams(new URL(url).hash.slice(1)).get("key") ?? "";
}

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

describe("the acknowledgment link", () => {
  it("holds the token, the key and the headline in its fragment only", () => {
    const link = new URL(ackLink(ORIGIN, ACK_TOKEN, KEY, "Tornado & wind: <now>"));
    expect(link.origin + link.pathname).toBe(`${ORIGIN}${ACK_PAGE_PATH}`);
    expect(link.search).toBe("");
    expect(Object.fromEntries(new URLSearchParams(link.hash.slice(1)))).toEqual({ token: ACK_TOKEN, key: KEY, title: "Tornado & wind: <now>" });
  });

  it("cuts a long headline, thus the link stays in the limit of a Pushover URL with its full token and key", () => {
    for (const headline of ["w".repeat(250), "é".repeat(250), "🌪️ ".repeat(80), ""]) {
      const link = ackLink(ORIGIN, ACK_TOKEN, KEY, headline);
      expect(link.length).toBeLessThanOrEqual(ACK_LINK_LENGTH);
      const params = new URLSearchParams(new URL(link).hash.slice(1));
      expect([params.get("token"), params.get("key"), params.has("title")]).toEqual([ACK_TOKEN, KEY, headline !== ""]);
    }
  });

  it("goes as the button Acknowledge of a life-safety message, with the delivery key of its first tag", async () => {
    const copy = open();
    await copy.runtime.pass();
    const [sent] = copy.pushover.sends();
    expect(sent).toMatchObject({ priority: "2", url_title: ACK_LINK_TITLE });
    expect(sent!["url"]).toMatch(/^https:\/\/intake\.example\.net\/ack#token=/u);
    expect(sent!["tags"]!.split(",")[0]).toBe(keyOf(copy));
    copy.log.close();
  });
});

describe("the acknowledgment by the link in a runtime", () => {
  it("writes one acknowledgment with the way link, stops the escalation, and cancels the receipt by its tag", async () => {
    const copy = open();
    await copy.runtime.pass();
    const key = keyOf(copy);
    await copy.clock.advance(MINUTE);
    expect(copy.runtime.acknowledge(key)).toBe("acknowledged");
    expect(copy.acks()).toEqual([{ incident: WARNING.id, level: "life-safety", person: PERSON, at: T0 + MINUTE, via: "link" }]);
    expect(copy.wakes()).toBe(1);
    // A second push of the button is a success, and it writes nothing.
    const events = [...copy.log.read()].length;
    expect(copy.runtime.acknowledge(key)).toBe("again");
    expect([...copy.log.read()].length).toBe(events);
    await copy.runtime.pass();
    expect(copy.pushover.cancels()).toEqual([expect.stringContaining(`cancel_by_tag/${key}`)]);
    // After the cancel, the same key is still a success. The text message of the next step does not go.
    expect(copy.runtime.acknowledge(key)).toBe("again");
    await copy.clock.advance(10 * MINUTE);
    await copy.runtime.pass();
    expect(copy.sms).toEqual([]);
    expect(copy.pushover.sends().length).toBe(1);
    copy.log.close();
  });

  it("refuses an unknown key and the key of an ended incident, and writes nothing", async () => {
    const copy = open();
    await copy.runtime.pass();
    const key = keyOf(copy);
    expect(copy.runtime.acknowledge(KEY)).toBe("unknown");
    await copy.clock.advance(46 * MINUTE);
    expect(copy.runtime.acknowledge(key)).toBe("ended");
    await copy.runtime.pass();
    expect(copy.runtime.acknowledge(key)).toBe("ended");
    expect(copy.acks()).toEqual([]);
    copy.log.close();
  });

  it("stops the delivery of the other copy: the acknowledgment goes through the exchange", async () => {
    const clock = fakeWallClock(T0);
    const a = open({ clock, copy: "copy-a" });
    const b = open({ clock, copy: "copy-b" });
    // No read comes between the two passes, thus each copy sends its own message.
    await a.runtime.pass();
    await b.runtime.pass();
    expect([a.pushover.sends().length, b.pushover.sends().length]).toEqual([1, 1]);
    await clock.advance(MINUTE);
    expect(b.runtime.acknowledge(keyOf(b))).toBe("acknowledged");
    read(a, b, "copy-b");
    expect(a.acks()).toEqual([{ incident: WARNING.id, level: "life-safety", person: PERSON, at: T0 + MINUTE, via: "link" }]);
    await a.runtime.pass();
    expect(a.pushover.cancels()).toEqual([expect.stringContaining(`cancel_by_tag/${keyOf(a)}`)]);
    // The link of the message of copy a is a success too, and the next step of copy a does not go.
    expect(a.runtime.acknowledge(keyOf(a))).toBe("again");
    await clock.advance(10 * MINUTE);
    await a.runtime.pass();
    expect(a.sms).toEqual([]);
    a.log.close();
    b.log.close();
  });

  it("passes a drill", async () => {
    const copy = open({ drill: true });
    await copy.runtime.pass();
    const [sent] = copy.pushover.sends();
    expect(sent!["message"]).toContain("push the button Acknowledge under the message");
    await copy.clock.advance(3 * MINUTE);
    expect(copy.runtime.acknowledge(keyOf(copy))).toBe("acknowledged");
    await copy.runtime.pass();
    expect(drillRunOf(copy.runtime.state(), "copy-a", DRILL)).toEqual({ drill: DRILL.id, at: T0, acked: T0 + 3 * MINUTE });
    expect(copy.pushover.cancels().length).toBe(1);
    await copy.clock.advance(DRILL.ackWithin);
    await copy.runtime.pass();
    expect(copy.sms).toEqual([]);
    copy.log.close();
  });
});

describe("linkAckOf", () => {
  const key = messageKey({ incident: WARNING.id, level: "life-safety", person: PERSON, step: 0 });
  const delivery: Delivery = { key, incident: WARNING.id, level: "life-safety", person: PERSON, channel: PUSHOVER, step: 0, at: T0 + 10 * MINUTE, receipt: {} };
  const ack = (fields: Partial<Acknowledgment> = {}): Acknowledgment => ({ incident: WARNING.id, level: "life-safety", person: PERSON, at: T0 + 11 * MINUTE, via: PUSHOVER, ...fields });
  const state = (acks: readonly Acknowledgment[], cancelled: readonly string[] = []) => ({ merge: { ...EMPTY_STATE, reports: [WARNING], deliveries: [delivery], acks }, cancelled, cancelTombstones: [] });
  const at = T0 + 12 * MINUTE;

  it("keeps an acknowledgment of a channel, and reads only the acknowledgments of the person at the level or above", () => {
    expect(linkAckOf(state([ack()]), key, at).outcome).toBe("again");
    for (const other of [ack({ level: "urgent" }), ack({ person: "person-2" as PersonId })]) expect(linkAckOf(state([other]), key, at).outcome).toBe("acknowledged");
  });

  it("does not count an acknowledgment from before an open delivery: the message of a later episode repeats", () => {
    expect(linkAckOf(state([ack({ at: T0 + 5 * MINUTE })]), key, at).outcome).toBe("acknowledged");
    // The repeats of a cancelled delivery stopped, thus the earlier acknowledgment is sufficient.
    expect(linkAckOf(state([ack({ at: T0 + 5 * MINUTE })], [key]), key, at).outcome).toBe("again");
    expect(linkAckOf(state([], [key]), key, at).outcome).toBe("ended");
  });

  it("gives no time before the delivery when the clock of the copy is behind", () => {
    const behind = linkAckOf(state([]), key, T0 + MINUTE);
    expect(behind).toMatchObject({ outcome: "acknowledged", event: { acknowledgment: { at: delivery.at, via: "link" } } });
  });
});

// This function starts the host with the intake of the links, gives the address of the listener to the body, and stops the host.
async function withHost(ack: AckIntake, body: (address: string) => Promise<void>): Promise<void> {
  const tell: TellIntake = { take: () => ({ persons: 0, link: "none" }), drain: () => [] };
  const checkIn: CheckInIntake = { take: () => ({ ok: true }) };
  const host = runtimeHost({ tell: { intake: tell, token: TELL_TOKEN, port: 0, ack, ackToken: ACK_TOKEN, checkIn, checkInToken: LINK_TOKEN, phoneOrigin: ORIGIN } });
  const builder = service("ack-test")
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
    await body(new URL(address).origin);
  } finally {
    await life.shutdown("the test ended");
    expect(await life.done).toBe(0);
  }
}

const post = (address: string, procedure: string, token: string | undefined, input: unknown): Promise<Response> =>
  fetch(`${address}/tell/alerts/${procedure}`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) }, body: JSON.stringify(input) });

describe("the procedure alerts.ack on the host of the intake", () => {
  it("takes a delivery key with the token of the links, and that token gets no other procedure", async () => {
    const keys: string[] = [];
    const ack = createAckIntake({ acknowledge: (key) => (keys.push(key) > 0 ? "acknowledged" : "unknown") });
    await withHost(ack, async (address) => {
      const taken = await post(address, "ack", ACK_TOKEN, { key: KEY });
      expect([taken.status, await taken.json()]).toEqual([200, { ok: true }]);
      expect((await post(address, "ack", TELL_TOKEN, { key: KEY })).status).toBe(200);
      expect((await post(address, "ack", undefined, { key: KEY })).status).toBe(401);
      for (const other of ["tell", "checkin"]) expect((await post(address, other, ACK_TOKEN, { text: "x", checkIn: "daily" })).status).not.toBe(200);
      // The token of the check-in links gets no acknowledgment.
      expect((await post(address, "ack", LINK_TOKEN, { key: KEY })).status).not.toBe(200);
      expect(keys).toEqual([KEY, KEY]);
    });
  });

  it("refuses a token that is too short or that is the token of another part", () => {
    const ack = createAckIntake({ acknowledge: () => "unknown" });
    const hostOf = (ackToken: string) => () => runtimeHost({ tell: { intake: { take: () => ({ persons: 0, link: "none" }), drain: () => [] }, token: TELL_TOKEN, port: 0, ack, ackToken } });
    expect(hostOf(TELL_TOKEN)).toThrow(/another part/u);
    expect(hostOf("short")).toThrow(/fewer than/u);
  });

  it("gives the reason of each refusal, and it does not call the runtime for a bad input", () => {
    const keys: string[] = [];
    const outcomes: string[] = [];
    const intakeOf = (outcome: "unknown" | "ended" | "again") => createAckIntake({ acknowledge: (key) => (keys.push(key) > 0 ? outcome : outcome), onOutcome: (taken) => outcomes.push(taken) });
    expect(intakeOf("again").take({ key: KEY })).toEqual({ ok: true });
    expect(intakeOf("unknown").take({ key: KEY })).toEqual({ ok: false, reason: "unknown", message: ACK_REFUSALS.unknown });
    expect(intakeOf("ended").take({ key: KEY })).toEqual({ ok: false, reason: "ended", message: ACK_REFUSALS.ended });
    expect(keys.length).toBe(3);
    for (const bad of [undefined, {}, { key: "x" }, { key: KEY, extra: 1 }, { key: KEY.toUpperCase() }, KEY]) expect(intakeOf("again").take(bad)).toMatchObject({ ok: false, reason: "invalid" });
    expect(keys.length).toBe(3);
    expect(outcomes.slice(0, 4)).toEqual(["again", "unknown", "ended", "invalid"]);
  });

  it("gives a span with the outcome, and the rate, the errors and the duration as a histogram, with no key and no token", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const context = startTelemetry({ version: "0.0.0-test", copy: "copy-a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    const reader = new PullMetricReader();
    const meter = new MeterProvider({ readers: [reader] }).getMeter("test");
    try {
      const outcomes = ["acknowledged", "ended"] as const;
      let calls = 0;
      const ack = createAckIntake({
        meter,
        acknowledge: () => {
          const outcome = outcomes[calls];
          calls += 1;
          if (outcome === undefined) throw new TypeError("the log is closed");
          return outcome;
        },
      });
      await withHost(ack, async (address) => {
        for (const status of [200, 200, 500]) expect((await post(address, "ack", ACK_TOKEN, { key: KEY })).status).toBe(status);
      });
      const spans = (await capture.spans()).filter((span) => span.name === ACK_KEY);
      expect(spans.map((span) => span.attributes[ACK_OUTCOME_ATTRIBUTE])).toEqual(["acknowledged", "ended", undefined]);
      expect(spans.map((span) => span.status.code)).toEqual([SpanStatusCode.UNSET, SpanStatusCode.UNSET, SpanStatusCode.ERROR]);
      expect(spans[2]!.status.message).toBe("TypeError");
      const { readings } = await collectReadings(reader, T0);
      const text = JSON.stringify(readings);
      for (const part of [ACK_DURATION_METRIC, "acknowledged", "ended", "TypeError", ACK_KEY]) expect(text).toContain(part);
      for (const secret of [KEY, ACK_TOKEN]) {
        expect(text).not.toContain(secret);
        expect(JSON.stringify((await capture.spans()).map((span) => [span.name, span.attributes, span.events]))).not.toContain(secret);
      }
    } finally {
      await context.shutdown();
    }
  });
});

// The script of the page in a fake browser: the elements of the page, the fragment of the link and a fetch to the host.
function openPage(address: string, hash: string, browserFetch?: () => Promise<Response>) {
  // The page is a constant of this package with one script, thus the text between its two tags is the script.
  const script = ACK_PAGE.split("<script>")[1]?.split("</script>")[0];
  if (script === undefined) throw new Error("The page has no script.");
  let submit: ((event: { preventDefault(): void }) => Promise<void>) | undefined;
  const form = {
    addEventListener: (type: string, listener: typeof submit) => {
      if (type === "submit") submit = listener;
    },
  };
  const headline = { textContent: "" };
  const button = { disabled: false };
  const note = { textContent: "", dataset: {} as Record<string, string> };
  const elements: Record<string, unknown> = { form, headline, button, note };
  const sent: { readonly url: string; readonly init: RequestInit }[] = [];
  const fetched = (url: string, init: RequestInit) => {
    sent.push({ url, init });
    // A browser adds the origin of the page to a POST. The fake browser does the same.
    return browserFetch?.() ?? fetch(new URL(url, `${address}${ACK_PAGE_PATH}`), { method: init.method ?? "GET", headers: { ...(init.headers as Record<string, string>), origin: ORIGIN }, body: init.body ?? null });
  };
  const listeners = new Map<string, () => void>();
  const loads = { count: 0 };
  runInNewContext(script, { document: { getElementById: (id: string) => elements[id] }, location: { hash, reload: () => (loads.count += 1) }, addEventListener: (type: string, listener: () => void) => listeners.set(type, listener), fetch: fetched, URLSearchParams, JSON });
  const push = async (): Promise<string> => {
    if (submit === undefined) throw new Error("The page has no submit handler.");
    await submit({ preventDefault: () => undefined });
    return note.textContent;
  };
  return { push, headline, button, note, sent, listeners, loads };
}

describe("the acknowledgment page", () => {
  it("calls the procedure only at a push of the button, and the runtime gets the acknowledgment", async () => {
    const copy = open();
    await copy.runtime.pass();
    const hash = new URL(copy.pushover.sends()[0]!["url"]!).hash;
    await withHost(createAckIntake({ acknowledge: (key) => copy.runtime.acknowledge(key) }), async (address) => {
      const page = openPage(address, hash);
      // The open of the page shows the headline, and it changes nothing.
      expect(page.headline.textContent).toBe(copy.pushover.sends()[0]!["title"]);
      expect(page.note.textContent).toBe(ACK_PAGE_TEXTS.ready);
      expect(page.sent).toEqual([]);
      expect(copy.acks()).toEqual([]);
      expect(await page.push()).toBe(ACK_PAGE_TEXTS.taken);
      expect(page.button.disabled).toBe(true);
      expect(copy.acks().map((ack) => ack.via)).toEqual(["link"]);
      // The token is only in the header of the call, and the key is only in its body.
      expect(page.sent.length).toBe(1);
      const { url, init } = page.sent[0]!;
      expect(url).toBe("tell/alerts/ack");
      expect(init).toMatchObject({ method: "POST", credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer" });
      expect((init.headers as Record<string, string>)["authorization"]).toBe(`Bearer ${ACK_TOKEN}`);
      expect(JSON.parse(init.body as string)).toEqual({ key: keyOf(copy) });
      // A second open of the same link gives the same success.
      expect(await openPage(address, hash).push()).toBe(ACK_PAGE_TEXTS.taken);
      expect(copy.acks().length).toBe(1);
    });
    copy.log.close();
  });

  it("loads again for a second link in the same tab, thus the button is not for the message of the first link", () => {
    const page = openPage("http://127.0.0.1:1", `#token=${ACK_TOKEN}&key=${KEY}`);
    expect(page.loads.count).toBe(0);
    page.listeners.get("hashchange")?.();
    expect([page.loads.count, page.sent]).toEqual([1, []]);
  });

  it("shows a text for a refusal, an ended message, a system that it did not reach and a bad link", async () => {
    let outcome: "unknown" | "ended" = "unknown";
    await withHost(createAckIntake({ acknowledge: () => outcome }), async (address) => {
      const refused = openPage(address, `#token=${ACK_TOKEN}&key=${KEY}`);
      expect(await refused.push()).toBe(ACK_PAGE_TEXTS.refused);
      expect(refused.button.disabled).toBe(false);
      expect(await openPage(address, `#token=wrong&key=${KEY}`).push()).toBe(ACK_PAGE_TEXTS.refused);
      outcome = "ended";
      expect(await openPage(address, `#token=${ACK_TOKEN}&key=${KEY}`).push()).toBe(ACK_PAGE_TEXTS.ended);
    });
    // After a fault of the network or of the system, the person can push the button again.
    for (const fault of [() => Promise.reject(new TypeError("no network")), () => Promise.resolve(new Response("", { status: 502 }))]) {
      const page = openPage("http://127.0.0.1:1", `#token=${ACK_TOKEN}&key=${KEY}`, fault);
      expect(await page.push()).toBe(ACK_PAGE_TEXTS.unreached);
      expect([page.button.disabled, page.note.dataset["kind"]]).toEqual([false, "bad"]);
    }
    for (const hash of ["", `#key=${KEY}`, `#token=${ACK_TOKEN}`]) {
      const page = openPage("http://127.0.0.1:1", hash);
      expect([page.button.disabled, page.note.textContent]).toEqual([true, ACK_PAGE_TEXTS.link]);
    }
  });

  it("comes with a strict policy and no token, next to the check-in page, and only for GET and HEAD", async () => {
    await withHost(createAckIntake({ acknowledge: () => "unknown" }), async (address) => {
      const page = await fetch(`${address}${ACK_PAGE_PATH}`);
      const html = await page.text();
      expect([page.status, html]).toEqual([200, ACK_PAGE]);
      for (const token of [TELL_TOKEN, ACK_TOKEN, LINK_TOKEN]) expect(html).not.toContain(token);
      expect(html).toContain('name="viewport"');
      expect(html).not.toMatch(/<script[^>]*src|<link|<img|@import|url\(|https?:\/\/|innerHTML/iu);
      const policy = page.headers.get("content-security-policy") ?? "";
      expect(policy).toBe(ACK_PAGE_POLICY);
      for (const tag of ["script", "style"]) {
        const text = new RegExp(`<${tag}>([\\s\\S]*)</${tag}>`, "u").exec(html)?.[1] ?? "";
        expect(policy).toContain(`${tag}-src 'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`);
      }
      expect(page.headers.get("cache-control")).toBe("no-store");
      expect(page.headers.get("referrer-policy")).toBe("no-referrer");
      expect((await fetch(`${address}${ACK_PAGE_PATH}`, { method: "HEAD" })).status).toBe(200);
      expect((await fetch(`${address}${ACK_PAGE_PATH}`, { method: "POST" })).status).not.toBe(200);
      expect((await fetch(`${address}/checkin`)).status).toBe(200);
    });
  });
});
