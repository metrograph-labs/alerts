/**
 * Case 10, the arms of a phone call: a hard stop of the runtime in a send of the Twilio call channel, and a restart. The
 * runtime sends a `life-safety` alert as a call to a scripted Twilio API behind a fault proxy. The lives are those of
 * `kill-restart.ts`: child processes on one SQLite log file. The arms:
 *
 * - `control`: no stop. This arm is the control of the case.
 * - `unsent`: the stop comes in the send, before the request of the call.
 * - `accepted-unlogged`: the API accepted the call, and the stop comes before the log keeps its delivery.
 * - `logged-unacked`: the stop comes after the log keeps the delivery, before the first read of the call.
 *
 * The gates of each arm, from the calls at the API and the log at the end of the arm:
 *
 * - `delivered`: the API has a call, and the log has the delivery of a call that the API has. No alert is lost.
 * - `logged`: the log has the delivery of each call of the last life.
 * - `once`: each call after the first one comes after an end of the call before it, or after an acknowledgment.
 *
 * The arm `accepted-unlogged` has a known fault (`KILL_TWILIO_KNOWN_FAULTS`). Twilio keeps no tag on a call, and the
 * runtime writes no row before the send of a call. Thus the second life cannot tell that a call started, and it calls
 * again. The system takes two calls in place of a lost alert.
 */
import { faultPlanOf } from "@mark1russell7/rigor-chaos";
import { startFaultProxy } from "@mark1russell7/rigor-proxy";
import { startScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { CASE_10_SETTINGS, type KillSettings, lifeEndProblemsOf, type LivesRecord, runLives } from "./kill-restart.ts";
import { type TwilioCallRecord, twilioApi, twilioLedgerOf } from "./twilio-fake.ts";

/** The id of the Twilio arms of the case. */
export const CASE_10_TWILIO_ID = "case-10-twilio";

/** The arms, in the order of a run. */
export const KILL_TWILIO_ARMS = ["control", "unsent", "accepted-unlogged", "logged-unacked"] as const;
/** One arm. */
export type KillTwilioArm = (typeof KILL_TWILIO_ARMS)[number];

/** The gates of each arm. */
export const KILL_TWILIO_GATES = ["delivered", "logged", "once"] as const;
/** One gate. */
export type KillTwilioGate = (typeof KILL_TWILIO_GATES)[number];

/** A gate of an arm that fails because of a known fault. */
export interface KillTwilioFault {
  readonly arm: KillTwilioArm;
  readonly gate: KillTwilioGate;
  readonly reason: string;
}

/**
 * The gates that fail because of a known fault. The verdict expects each one to fail. The fix of a fault removes its
 * gate from this list, in the same change.
 */
export const KILL_TWILIO_KNOWN_FAULTS: readonly KillTwilioFault[] = [
  { arm: "accepted-unlogged", gate: "once", reason: "The second life cannot read which calls Twilio accepted from the first life. Thus it calls the phone again." },
];

/** The record of one arm. */
export interface KillTwilioRecord extends LivesRecord {
  readonly arm: KillTwilioArm;
  /** The seed of the arm. The run id of each life starts with it. */
  readonly seed: string;
  /** The calls that the scripted API accepted, in their order. */
  readonly calls: readonly TwilioCallRecord[];
  /** The count of the faults that the proxy recorded. The arms have no fault of the proxy. */
  readonly faults: number;
}

/** The result of one arm. */
export interface KillTwilioResult {
  readonly gates: Readonly<Record<KillTwilioGate, boolean>>;
  readonly problems: readonly string[];
}

/** The verdict of the arms. Arms with no read do not pass. */
export interface KillTwilioVerdict {
  /** True when the settings are valid, each life ended as its arm expects, and `control` passed each gate. */
  readonly read: boolean;
  readonly results: Readonly<Record<KillTwilioArm, KillTwilioResult>>;
  readonly pass: boolean;
  readonly problems: readonly string[];
}

/** The records of one run of the arms. */
export interface KillTwilioRun {
  readonly id: string;
  readonly settings: KillSettings;
  readonly records: readonly KillTwilioRecord[];
  readonly verdict: KillTwilioVerdict;
}

/** This function starts one arm: a scripted Twilio API, a proxy, and one or two lives of the runtime. */
export async function runKillTwilioArm(arm: KillTwilioArm, settings: KillSettings = CASE_10_SETTINGS): Promise<KillTwilioRecord> {
  const seed = `${CASE_10_TWILIO_ID}-${arm}`;
  const server = await startScriptedServer({ routes: twilioApi(settings.receipts) });
  const proxy = await startFaultProxy({ target: { host: server.host, port: server.port }, plan: faultPlanOf([]), protocol: "http" });
  const base = `http://${proxy.host}:${String(proxy.port)}`;
  const lives = await runLives({ seed, channel: "twilio", point: arm === "control" ? "none" : arm, base, settings });
  const calls = twilioLedgerOf(server.requests);
  await proxy.close();
  await server.close();
  return { arm, seed, calls, faults: proxy.records.length, ...lives };
}

/** This function starts each arm, in order. It gives the records and the verdict. */
export async function runKillTwilio(given: Partial<KillSettings> = {}): Promise<KillTwilioRun> {
  const settings: KillSettings = { ...CASE_10_SETTINGS, ...given };
  const records: KillTwilioRecord[] = [];
  for (const arm of KILL_TWILIO_ARMS) records.push(await runKillTwilioArm(arm, settings));
  return { id: CASE_10_TWILIO_ID, settings, records, verdict: killTwilioVerdictOf(records, settings) };
}

/** This function gives the gates of one record, and a problem for each gate that fails. */
export function killTwilioGatesOf(record: KillTwilioRecord): KillTwilioResult {
  const { arm, calls, log } = record;
  const problems: string[] = [];
  const kept = new Set(log.deliveries.flatMap((delivery) => delivery.call ?? []));
  const delivered = calls.some((call) => kept.has(call.sid));
  if (!delivered) problems.push(`${arm}: the API has ${String(calls.length)} calls, and the log has the delivery of none of them. The alert is lost.`);

  const last = record.lives.at(-1)?.run;
  const unlogged = calls.filter((call) => call.run === last && !kept.has(call.sid));
  for (const call of unlogged) problems.push(`${arm}: the log has no delivery of the call ${call.sid} of the last life.`);

  // The log gives no order of an acknowledgment and a call. Thus one acknowledgment in the log passes the gate.
  const repeats = log.acknowledgments > 0 ? [] : calls.slice(1).filter((call, index) => !((calls[index]?.endedAt ?? Number.POSITIVE_INFINITY) < call.at));
  for (const call of repeats) problems.push(`${arm}: the call ${call.sid} repeats an earlier call with no cancel and no acknowledgment. The phone of the person rings again.`);
  return { gates: { delivered, logged: unlogged.length === 0, once: repeats.length === 0 }, problems };
}

/** This function gives a problem for an arm whose calls do not show its stop point. */
export function killTwilioProblemsOf(record: KillTwilioRecord): string[] {
  const { arm, lives, calls, log } = record;
  const problems = lifeEndProblemsOf(arm, arm === "control" ? "none" : arm, lives);
  if (record.faults > 0) problems.push(`${arm}: the proxy recorded a fault.`);
  if (record.error !== undefined) problems.push(`${arm}: the arm failed: ${record.error}`);
  const [first] = lives;
  if (arm === "control" || first === undefined) return problems;
  const early = calls.filter((call) => call.run === first.run);
  const kept = new Set(log.deliveries.flatMap((delivery) => delivery.call ?? []));
  const logged = early.filter((call) => kept.has(call.sid)).length;
  const expected = { unsent: [0, 0], "accepted-unlogged": [1, 0], "logged-unacked": [1, 1] }[arm];
  if (early.length !== expected[0] || logged !== expected[1]) {
    problems.push(`${arm}: the first life has ${String(early.length)} calls at the API and ${String(logged)} in the log, not ${String(expected[0])} and ${String(expected[1])}.`);
  }
  return problems;
}

/** This function gives the verdict of the records of a run. A gate with a known fault must fail. */
export function killTwilioVerdictOf(
  records: readonly KillTwilioRecord[],
  settings: KillSettings = CASE_10_SETTINGS,
  known: readonly KillTwilioFault[] = KILL_TWILIO_KNOWN_FAULTS,
): KillTwilioVerdict {
  const problems: string[] = [];
  // The second life needs the start of a process, a send, a retry and two reads.
  const need = settings.channelLimitMs + settings.retryMs + 2 * settings.pollEveryMs + 2000;
  if (settings.armMs < need) problems.push(`The arm (${String(settings.armMs)} ms) is shorter than the time that the second life needs (${String(need)} ms).`);
  if (settings.lifeLimitMs <= settings.armMs) problems.push(`The limit of a life (${String(settings.lifeLimitMs)} ms) is not longer than the arm (${String(settings.armMs)} ms).`);
  const results = {} as Record<KillTwilioArm, KillTwilioResult>;
  const failed: string[] = [];
  for (const arm of KILL_TWILIO_ARMS) {
    const of = records.filter((record) => record.arm === arm);
    const record = of[0];
    if (of.length !== 1 || record === undefined) {
      problems.push(`${arm}: ${String(of.length)} records, not 1.`);
      results[arm] = { gates: { delivered: false, logged: false, once: false }, problems: [] };
      continue;
    }
    if (record.calls.length >= settings.receipts) problems.push(`${arm}: ${String(record.calls.length)} calls used each SID of the scripted API.`);
    problems.push(...killTwilioProblemsOf(record));
    const result = killTwilioGatesOf(record);
    results[arm] = result;
    if (arm === "control") problems.push(...result.problems.map((problem) => `${problem} The control arm fails, thus the case cannot read.`));
    for (const gate of KILL_TWILIO_GATES) {
      const fault = known.find((one) => one.arm === arm && one.gate === gate);
      if (result.gates[gate] && fault !== undefined) failed.push(`${arm}: the gate ${gate} passes, and the list of known faults has it. Remove it from the list.`);
      if (!result.gates[gate] && fault === undefined && arm !== "control") failed.push(...result.problems);
    }
  }
  const read = problems.length === 0;
  return { read, results, pass: read && failed.length === 0, problems: [...problems, ...new Set(failed)] };
}
