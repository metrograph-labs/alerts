import type { ScriptedRequest } from "@mark1russell7/rigor-testkit/http";
import { describe, expect, it } from "vitest";
import type { LifePoint, LifeRecord } from "./kill-restart.ts";
import {
  CASE_10_TWILIO_ID,
  KILL_TWILIO_ARMS,
  KILL_TWILIO_KNOWN_FAULTS,
  type KillTwilioArm,
  killTwilioGatesOf,
  killTwilioProblemsOf,
  type KillTwilioRecord,
  killTwilioVerdictOf,
} from "./kill-twilio.ts";
import { TWILIO_FAKE, TWILIO_RUN_FIELD, twilioApi, twilioCallSid, twilioFetchTo, twilioLedgerOf } from "./twilio-fake.ts";

const CALLS = `/2010-04-01/Accounts/${TWILIO_FAKE.credentials.accountSid}/Calls`;
const runOf = (arm: KillTwilioArm, life: number): string => `${CASE_10_TWILIO_ID}-${arm}-${String(life)}`;
const request = (target: string, reply: number, run: string, body = ""): ScriptedRequest => ({
  connection: 0,
  method: "POST",
  target,
  fields: { [TWILIO_RUN_FIELD]: run },
  body,
  route: 0,
  reply,
  wire: { offset: 0, head: 0, body: 0, whole: true },
});
const call = (arm: KillTwilioArm, life: number, index: number): ScriptedRequest => request(`${CALLS}.json`, index, runOf(arm, life), new URLSearchParams({ To: TWILIO_FAKE.to }).toString());
const end = (arm: KillTwilioArm, life: number, index: number): ScriptedRequest => request(`${CALLS}/${twilioCallSid(index)}.json`, 0, runOf(arm, life), "Status=completed");

const lifeOf = (arm: KillTwilioArm, life: number, point: LifePoint | "none"): LifeRecord => {
  const run = runOf(arm, life);
  const start = { kind: "start", run, at: 0 } as const;
  if (point === "none") return { life, run, point, code: 0, signal: null, timedOut: false, notes: [start, { kind: "end", passes: 9, duplicates: 0, at: 2 }] };
  return { life, run, point, code: null, signal: "SIGKILL", timedOut: false, notes: [start, { kind: "kill", point, at: 1 }] };
};

/** This function gives the record of an arm from the requests of the API and the indexes of the calls in the log. */
const killRecordOf = (arm: KillTwilioArm, requests: readonly ScriptedRequest[], logged: readonly number[], extra: Partial<KillTwilioRecord> = {}): KillTwilioRecord => ({
  arm,
  seed: `${CASE_10_TWILIO_ID}-${arm}`,
  lives: arm === "control" ? [lifeOf(arm, 1, "none")] : [lifeOf(arm, 1, arm), lifeOf(arm, 2, "none")],
  calls: twilioLedgerOf(requests),
  faults: 0,
  log: { deliveries: logged.map((index) => ({ key: "k", at: 0, call: twilioCallSid(index) })), acknowledgments: 0, cancelled: [] },
  failures: [],
  ...extra,
});

/** The records of the present system: one call in each arm, and a second call after the lost row. */
const present = (): KillTwilioRecord[] => [
  killRecordOf("control", [call("control", 1, 0)], [0]),
  killRecordOf("unsent", [call("unsent", 2, 0)], [0]),
  killRecordOf("accepted-unlogged", [call("accepted-unlogged", 1, 0), call("accepted-unlogged", 2, 1)], [1]),
  killRecordOf("logged-unacked", [call("logged-unacked", 1, 0)], [0]),
];
const withRecord = (record: KillTwilioRecord): KillTwilioRecord[] => present().map((one) => (one.arm === record.arm ? record : one));

describe("the gates of a phone call", () => {
  it("passes the records of the present system, with its known fault", () => {
    const verdict = killTwilioVerdictOf(present());
    expect(verdict).toMatchObject({ read: true, pass: true, problems: [] });
    expect(verdict.results["accepted-unlogged"].gates).toEqual({ delivered: true, logged: true, once: false });
    expect(KILL_TWILIO_KNOWN_FAULTS.map(({ arm, gate }) => `${arm} ${gate}`)).toEqual(["accepted-unlogged once"]);
  });

  it.each(KILL_TWILIO_ARMS.filter((arm) => arm !== "accepted-unlogged"))("fails on a build that sends the call two times in %s", (arm) => {
    const life = arm === "unsent" ? 2 : 1;
    const twice = killRecordOf(arm, [call(arm, life, 0), call(arm, life, 1)], [0, 1]);
    expect(killTwilioGatesOf(twice).gates.once).toBe(false);
    const verdict = killTwilioVerdictOf(withRecord(twice));
    expect(verdict.pass).toBe(false);
    expect(verdict.problems.join(" ")).toContain("The phone of the person rings again.");
  });

  it("fails when the known fault goes and the list keeps it", () => {
    const cured = killRecordOf("accepted-unlogged", [call("accepted-unlogged", 1, 0), end("accepted-unlogged", 2, 0), call("accepted-unlogged", 2, 1)], [1]);
    const verdict = killTwilioVerdictOf(withRecord(cured));
    expect(verdict).toMatchObject({ read: true, pass: false });
    expect(verdict.problems).toEqual(["accepted-unlogged: the gate once passes, and the list of known faults has it. Remove it from the list."]);
    expect(killTwilioVerdictOf(withRecord(cured), undefined, [])).toMatchObject({ read: true, pass: true });
    expect(killTwilioVerdictOf(present(), undefined, [])).toMatchObject({ read: true, pass: false });
  });

  it("permits a second call after an end of the first one or after an acknowledgment, and not before", () => {
    const arm = "logged-unacked";
    const calls = [call(arm, 1, 0), call(arm, 2, 1)];
    expect(killTwilioGatesOf(killRecordOf(arm, [calls[0] as ScriptedRequest, end(arm, 2, 0), calls[1] as ScriptedRequest], [0, 1])).gates.once).toBe(true);
    expect(killTwilioGatesOf(killRecordOf(arm, [...calls, end(arm, 2, 0)], [0, 1])).gates.once).toBe(false);
    expect(killTwilioGatesOf(killRecordOf(arm, calls, [0, 1], { log: { deliveries: [], acknowledgments: 1, cancelled: [] } })).gates.once).toBe(true);
  });

  it("fails when an alert is lost, and when the last life leaves a call out of the log", () => {
    expect(killTwilioGatesOf(killRecordOf("unsent", [], [])).gates).toEqual({ delivered: false, logged: true, once: true });
    expect(killTwilioGatesOf(killRecordOf("unsent", [call("unsent", 2, 0)], [])).gates).toEqual({ delivered: false, logged: false, once: true });
    expect(killTwilioVerdictOf(withRecord(killRecordOf("unsent", [], []))).pass).toBe(false);
  });

  it("gives no read when a stop missed its point, an arm is missing or the control fails", () => {
    const early = killRecordOf("unsent", [call("unsent", 1, 0)], [0]);
    expect(killTwilioProblemsOf(early)).toEqual(["unsent: the first life has 1 calls at the API and 1 in the log, not 0 and 0."]);
    const alive = killRecordOf("unsent", [call("unsent", 2, 0)], [0], { lives: [lifeOf("unsent", 1, "none")] });
    expect(killTwilioVerdictOf(withRecord(alive)).read).toBe(false);
    expect(killTwilioVerdictOf(present().slice(1)).read).toBe(false);
    expect(killTwilioVerdictOf(withRecord(killRecordOf("control", [], []))).read).toBe(false);
    expect(killTwilioVerdictOf(withRecord(killRecordOf("control", [call("control", 1, 0)], [0], { faults: 1 }))).read).toBe(false);
    expect(killTwilioVerdictOf(withRecord(killRecordOf("control", [call("control", 1, 0)], [0], { error: "no port" }))).problems).toContain("control: the arm failed: no port");
  });
});

describe("the scripted Twilio API", () => {
  it("has one SID for each call, and the ledger reads the sender, the phone and the end", () => {
    const routes = twilioApi(2);
    expect(routes.map((route) => `${route.method ?? "GET"} ${route.path.slice(CALLS.length)}`)).toEqual([
      "POST .json",
      ...[0, 1].flatMap((index) => [`GET /${twilioCallSid(index)}.json`, `POST /${twilioCallSid(index)}.json`]),
    ]);
    expect(twilioLedgerOf([call("control", 1, 0), end("control", 1, 0), end("control", 1, 0)])).toEqual([
      { sid: twilioCallSid(0), run: runOf("control", 1), to: TWILIO_FAKE.to, at: 0, endedAt: 1 },
    ]);
  });

  it("refuses a request to another origin", () => {
    expect(() => twilioFetchTo("http://127.0.0.1:1", "run")("https://example.org/x", { method: "GET", headers: {} } as never)).toThrow("not a request of the Twilio API");
  });
});
