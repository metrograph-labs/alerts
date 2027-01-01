import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { answeredWatch, incidents, interestGraphSchema, normalize, personInterests, reportId, type NodeKey, type Observation, type ObservationId, type PersonId, type PersonWatch, type PlaceId, type Recipient, type Report, type SourceId, type SourceProcedures, type TouchAnswer, type WatchedPlace } from "@mark1russell7/alerts";
import { embeddedProcess, service } from "@mark1russell7/service";
import { ms, seconds } from "@procedures/client";
import { describe, expect, it } from "vitest";
import { createAckIntake } from "./ack-intake.ts";
import type { CheckInIntake } from "./checkin-intake.ts";
import { FOLD_TYPES } from "./events.ts";
import { SHARED_TYPES } from "./exchange.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { runtimeHost } from "./procedures-host.ts";
import { openRuntime } from "./runtime.ts";
import { rebuild } from "./state.ts";
import { TELL_TOKEN_LENGTH, type TellIntake } from "./tell-intake.ts";
import { touchAnswerOf, touchAnswers, type TouchContext, type TouchInput } from "./touch-answer.ts";
import { createTouchIntake, INTEREST_ANSWER_REFUSALS, interestAnswerCall, type TouchIntake } from "./touch-intake.ts";

const T0 = Date.UTC(2026, 11, 21, 15);
const HOUR = 3_600_000;
const PERSON = "person-1" as PersonId;
const SAAS = "topic:infra.saas" as NodeKey;
const SOURCE = "status-page" as SourceId;
// A public place in Kansas: Sedgwick County KS.
const KANSAS: WatchedPlace = { id: "place:a" as PlaceId, codes: [{ system: "ugc", code: "KSC173" }], bufferKm: 0 };
const WATCH: PersonWatch = personInterests({ watch: { person: PERSON, places: [KANSAS.id], rules: [] }, defaults: { works: ["software"] } }).watch;
const CONTEXT: TouchContext = { watches: [WATCH], places: [KANSAS] };

const OUTAGE: Report = {
  id: reportId({ source: SOURCE, key: "outage", sent: T0 }),
  source: SOURCE,
  origin: "status-page",
  key: "outage",
  references: [],
  correlation: [],
  status: "actual",
  op: "alert",
  kind: { code: "infra.saas.outage", label: "Service outage" },
  categories: ["infra"],
  severity: "severe",
  urgency: "immediate",
  certainty: "observed",
  response: [],
  sent: T0,
  received: T0,
  expires: T0 + HOUR,
  areas: [],
  about: [],
  sender: "status-page",
  headline: "An outage of a service",
  observation: "status-page:1" as ObservationId,
  parameters: {},
};
const YES: TouchInput = { person: PERSON, incident: OUTAGE.id, touched: true };
const merged = (reports: readonly Report[]) => ({ merge: normalize({ reports }), steps: [] });

describe("touchAnswerOf", () => {
  it("gives the event of an answer on an incident that reaches the person through one topic, also after its end", () => {
    for (const at of [T0, T0 + 2 * HOUR]) {
      const answer = { person: PERSON, reports: [OUTAGE.id], node: SAAS, touched: true, at };
      expect(touchAnswerOf(merged([OUTAGE]), YES, CONTEXT, at)).toEqual({ outcome: "counted", event: { id: `touched:${PERSON}:${OUTAGE.id}:yes:${String(at)}`, at: new Date(at).toISOString(), type: "touched", time: at, answer } });
    }
    // After a step of the wall clock, the id has the frame tag. Thus a time that comes again gives a new id.
    const stepped = touchAnswerOf({ ...merged([OUTAGE]), steps: [{ at: T0, size: -1000 }] }, { ...YES, touched: false }, CONTEXT, T0);
    expect(stepped.outcome === "counted" && stepped.event.id).toBe(`touched:${PERSON}:${OUTAGE.id}:no:${String(T0)}~1`);
  });

  it("counts a corrected answer one time after an update changes the anchor of the incident", () => {
    // The update has a smaller id than the outage. Thus it is the new anchor.
    const update = Array.from({ length: 64 }, (_, n) => ({ ...OUTAGE, op: "update" as const, id: reportId({ source: SOURCE, key: OUTAGE.key, sent: T0 + n + 1 }), sent: T0 + n + 1 })).find(({ id }) => id < OUTAGE.id)!;
    const later = merged([OUTAGE, update]);
    expect(incidents(later.merge, T0 + 2000).map(({ anchor }) => anchor)).toEqual([update.id]);
    const answers = [touchAnswerOf(merged([OUTAGE]), YES, CONTEXT, T0), touchAnswerOf(later, { ...YES, incident: update.id, touched: false }, CONTEXT, T0 + 2000)].map((decision) => (decision as { event: { answer: TouchAnswer } }).event.answer);
    expect(answers.map(({ reports }) => reports.length)).toEqual([1, 2]);
    expect(answeredWatch(WATCH, answers).interests!.edges.find(({ from }) => from === SAAS)?.source).toBe("answers:0/1");
  });

  it("refuses an unknown person, an unknown incident and an answer that measures no default weight", () => {
    expect(touchAnswerOf(merged([OUTAGE]), { ...YES, person: "person-2" }, CONTEXT, T0)).toEqual({ outcome: "unknown" });
    expect(touchAnswerOf(merged([]), YES, CONTEXT, T0)).toEqual({ outcome: "unknown" });
    expect(touchAnswerOf(merged([OUTAGE]), YES, { ...CONTEXT, watches: [{ person: PERSON, places: [KANSAS.id], rules: [] }] }, T0)).toEqual({ outcome: "unreached" });
    expect(touchAnswerOf(merged([{ ...OUTAGE, areas: [{ type: "code", system: "ugc", code: "KSC173" }] }]), YES, CONTEXT, T0)).toEqual({ outcome: "shared" });
  });
});

// A source that gives the outage at each fetch.
const page = (now: () => number): SourceProcedures => ({
  describe: () => ({ id: SOURCE, title: "A status page", origins: ["status-page"], dependsOn: [], uses: ["internet"], kinds: ["infra.saas.outage"], coverage: [], transport: "poll", interval: HOUR, slowAfter: 10_000, auth: "none", terms: "A test source." }) as never,
  fetch: async () => ({ ok: true, observations: [{ id: OUTAGE.observation, source: SOURCE, fetched: now(), contentType: "application/json", body: "{}", transport: { latency: 0 } } as Observation], complete: true }),
  map: () => ({ reports: [OUTAGE], problems: [] }),
});

function open(log: RuntimeLog = openRuntimeLog(":memory:"), at = T0) {
  const clock = fakeWallClock(at);
  const recipient: Recipient = { watch: WATCH, addresses: {}, policies: [] } as never;
  const runtime = openRuntime({
    log,
    clock,
    sources: [page(() => clock.now())],
    watch: () => ({ places: [KANSAS], kinds: ["infra"] }),
    view: { places: [KANSAS], kinds: ["infra"], expectations: [], delay: { quantile: 0.9, level: 0.9 } },
    run: `run-${String(at)}`,
    copy: "home",
    delivery: { recipients: [recipient], channels: [], pollEvery: 30_000, retry: 15_000, callLimit: 10_000, flightLimit: 40_000 },
  });
  return { clock, log, runtime };
}

describe("the answers in the runtime", () => {
  it("keeps the answers in the log over a restart, and the measured weight comes from them", async () => {
    const first = open();
    expect(first.runtime.answerTouch(YES)).toBe("unknown");
    await first.runtime.pass();
    expect(touchAnswers(first.log)).toEqual([]);
    expect(first.runtime.answerTouch(YES)).toBe("counted");
    await first.clock.advance(1000);
    expect(first.runtime.answerTouch({ ...YES, touched: false })).toBe("counted");
    expect(first.runtime.answerTouch({ ...YES, person: "person-2" })).toBe("unknown");

    const second = open(first.log, T0 + 2000);
    const answers = touchAnswers(second.log);
    expect(answers.map(({ node, touched, at }) => [node, touched, at])).toEqual([[SAAS, true, T0], [SAAS, false, T0 + 1000]]);
    const graph = answeredWatch(WATCH, answers).interests!;
    expect(graph.edges.find(({ from }) => from === SAAS)).toMatchObject({ origin: "measured", source: "answers:0/1", weight: { value: 1 / 3, low: 0 } });
    expect(interestGraphSchema.safeParse(graph).success).toBe(true);
    first.log.close();
  });

  it("changes nothing in the state, and stays in its copy", async () => {
    const { log, runtime } = open();
    await runtime.pass();
    const before = rebuild([...log.read(FOLD_TYPES)], { sources: [] });
    runtime.answerTouch(YES);
    expect(log.counts().get("touched")).toBe(1);
    expect(rebuild([...log.read(FOLD_TYPES)], { sources: [] })).toEqual(before);
    expect(SHARED_TYPES).not.toContain("touched");
    log.close();
  });
});

// Fake tokens. No real value is in this repository.
const tokenOf = (name: string): string => `fake-${name}-token-`.padEnd(TELL_TOKEN_LENGTH, "0");
const TOKENS = { tell: tokenOf("tell"), ack: tokenOf("ack"), link: tokenOf("link"), report: tokenOf("report") };

// This function starts the host with the intake of the answers, gives the calls of the listener to the body, and stops the host.
async function withHost(touch: TouchIntake | undefined, body: (post: (token: string | undefined, input: unknown) => Promise<Response>, port: number) => Promise<void>): Promise<void> {
  const tell: TellIntake = { take: () => ({ persons: 0, link: "none" }), drain: () => [] };
  const checkIn: CheckInIntake = { take: () => ({ ok: true }) };
  const report = { intake: { take: () => ({ ok: true }), drain: () => [] } as never, token: TOKENS.report };
  const host = runtimeHost({ tell: { intake: tell, token: TOKENS.tell, port: 0, ack: createAckIntake({ acknowledge: () => "unknown" }), ackToken: TOKENS.ack, checkIn, checkInToken: TOKENS.link, report, ...(touch === undefined ? {} : { touch }) } });
  const builder = service("touch-test")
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
    const { origin, port } = new URL(address);
    await body((token, input) => fetch(`${origin}/tell/alerts.interest/answer`, { method: "POST", headers: { "content-type": "application/json", ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) }, body: JSON.stringify(input) }), Number(port));
  } finally {
    await life.shutdown("the test ended");
    expect(await life.done).toBe(0);
  }
}

describe("the procedure alerts.interest.answer on the host of the intake", () => {
  it("takes an answer with the token of the operator, and no other token gets it", async () => {
    const { log, runtime } = open();
    await runtime.pass();
    const outcomes: string[] = [];
    await withHost(createTouchIntake({ answer: (input) => runtime.answerTouch(input), onOutcome: (outcome) => outcomes.push(outcome) }), async (post, port) => {
      for (const token of [undefined, TOKENS.ack, TOKENS.link, TOKENS.report, tokenOf("wrong")]) expect([token, (await post(token, YES)).status]).toEqual([token, 401]);
      expect(touchAnswers(log)).toEqual([]);
      expect(await interestAnswerCall({ port, token: TOKENS.tell })(YES)).toEqual({ ok: true });
      await expect(interestAnswerCall({ port, token: TOKENS.ack })(YES)).rejects.toThrow();
      expect(await (await post(TOKENS.tell, { ...YES, incident: "other" })).json()).toEqual({ ok: false, reason: "unknown", message: INTEREST_ANSWER_REFUSALS.unknown });
      for (const input of [{}, { ...YES, touched: "yes" }, { ...YES, person: "" }, { ...YES, incident: "x".repeat(129) }, { ...YES, node: SAAS }, "yes"]) expect(await (await post(TOKENS.tell, input)).json()).toEqual({ ok: false, reason: "invalid", message: INTEREST_ANSWER_REFUSALS.invalid });
    });
    expect(touchAnswers(log).length).toBe(1);
    expect(outcomes).toEqual(["counted", "unknown", ...Array.from({ length: 6 }, () => "invalid")]);
    log.close();
  });

  it("does not serve the procedure with no intake of the answers", async () => {
    await withHost(undefined, async (post) => expect((await post(TOKENS.tell, YES)).status).not.toBe(200));
  });
});
