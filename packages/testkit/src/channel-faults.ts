/**
 * Case 16: the Twilio call channel, the sounder channel and the webhook channel behind a fault proxy. Each arm sends one
 * `life-safety` message two times through a channel, as the delivery step does after a failed send. The proxy puts its
 * fault into the first connection only. The arms:
 *
 * - `control`: no fault. This arm is the control of the case.
 * - `reset`: the proxy resets the connection before the request goes through.
 * - `hang`: the proxy holds the request for longer than the time limit of the channel.
 * - `unavailable`: the proxy answers the request with HTTP 503.
 * - `lost-answer`: the server accepts the request, and the proxy resets the connection before the answer.
 *
 * The sounder starts a real program for each sound (`sound-request.ts`), with the command runner of the runtime. The
 * program sends one request through the proxy, as the tool of a device on the network does.
 *
 * The gates of each arm of each channel:
 *
 * - `typed`: the first send gives the failure kind of the arm. It does not give an accept, and it does not throw.
 * - `bounded`: the first send ends in the time limit of the channel and a margin.
 * - `recovered`: the second send gets an accept.
 * - `copies`: the server has the expected count of requests. Each webhook request has the delivery key as its id, thus
 *   the receiver can drop the second one.
 */
import { fileURLToPath } from "node:url";
import type { Address, ChannelProcedures, Message, PersonId, ReportId, SendOutcome } from "@mark1russell7/alerts";
import { commandSounder, createSounderChannel } from "@mark1russell7/alerts-channel-sounder";
import { createTwilioCallChannel } from "@mark1russell7/alerts-channel-twilio";
import { createWebhookChannel, parseWebhookSecrets, WEBHOOK_HEADERS } from "@mark1russell7/alerts-channel-webhook";
import { commandRunner } from "@mark1russell7/alerts-runtime";
import { type Fault, faultPlanOf } from "@mark1russell7/rigor-chaos";
import { startFaultProxy } from "@mark1russell7/rigor-proxy";
import { type ScriptedRequest, type ScriptedRoute, startScriptedServer } from "@mark1russell7/rigor-testkit/http";
import { errorMessage } from "@mark1russell7/text";
import { TWILIO_FAKE, twilioApi, twilioFetchTo, twilioLedgerOf } from "./twilio-fake.ts";

/** The id of the case. */
export const CASE_16_ID = "case-16";

/** The channels of the case. */
export const FAULT_CHANNELS = ["twilio", "sounder", "webhook"] as const;
/** One channel of the case. */
export type FaultChannel = (typeof FAULT_CHANNELS)[number];

/** The arms of each channel. */
export const FAULT_ARMS = ["control", "reset", "hang", "unavailable", "lost-answer"] as const;
/** One arm of a channel. */
export type FaultArm = (typeof FAULT_ARMS)[number];

/** The gates of each arm. */
export const FAULT_GATES = ["typed", "bounded", "recovered", "copies"] as const;
/** One gate of an arm. */
export type FaultGate = (typeof FAULT_GATES)[number];

/** The settings of the case. Each time is in milliseconds. */
export interface ChannelFaultSettings {
  /** The time limit of one request, or of one program of the sounder. It includes the start of the program. */
  readonly limitMs: number;
  /** The time of the hold of `hang`. It is longer than two limits. */
  readonly hangMs: number;
  /** The longest time of a send after its limit: the stop of a program and the work of the channel. */
  readonly marginMs: number;
}

/** The settings of the case in CI. */
export const CASE_16_SETTINGS: ChannelFaultSettings = { limitMs: 3000, hangMs: 8000, marginMs: 1500 };

/** The outcome of one send. `threw` tells that the channel broke its contract. */
export type SentOutcome = "ok" | "threw" | Extract<SendOutcome, { readonly ok: false }>["kind"];

/** The record of one arm of one channel. */
export interface ChannelFaultRecord {
  readonly channel: FaultChannel;
  readonly arm: FaultArm;
  readonly first: SentOutcome;
  readonly firstMs: number;
  readonly second: SentOutcome;
  /** The count of the requests that the server read whole. */
  readonly requests: number;
  /** The ids of the webhook requests, each one time. The other channels give no id. */
  readonly ids: readonly string[];
  /** The kinds of the faults that the proxy recorded. */
  readonly faults: readonly string[];
  /** The text of each error that a send threw. */
  readonly errors: readonly string[];
}

/** The result of one arm of one channel. */
export interface ChannelFaultResult {
  readonly channel: FaultChannel;
  readonly arm: FaultArm;
  readonly gates: Readonly<Record<FaultGate, boolean>>;
}

/** The verdict of the case. A case with no read does not pass. */
export interface ChannelFaultVerdict {
  /** True when each arm of each channel has one record, each fault fell one time, and each control arm passed. */
  readonly read: boolean;
  readonly results: readonly ChannelFaultResult[];
  readonly pass: boolean;
  readonly problems: readonly string[];
}

/** The records of one run of the case. */
export interface ChannelFaultRun {
  readonly id: string;
  readonly settings: ChannelFaultSettings;
  readonly records: readonly ChannelFaultRecord[];
  readonly verdict: ChannelFaultVerdict;
}

/** The program of one sound. */
const SOUND_PROGRAM = fileURLToPath(new URL("./sound-request.ts", import.meta.url));

/** The delivery key of the message: the form of a SHA-256. */
export const CASE_16_KEY: string = "16".repeat(32);

/** The message of the case. */
const MESSAGE: Message = {
  key: CASE_16_KEY,
  person: "person-1" as PersonId,
  level: "life-safety",
  title: "Tornado Warning for Sedgwick County KS",
  body: "TAKE COVER NOW!",
  incident: "case-16:w1" as ReportId,
  quiet: false,
};

/** This function gives the fault of an arm on the first connection, or `undefined` for `control`. */
export function channelFaultOf(arm: FaultArm, settings: ChannelFaultSettings = CASE_16_SETTINGS): Fault | undefined {
  switch (arm) {
    case "control":
      return undefined;
    case "reset":
      return { connection: 0, direction: "up", at: { byte: 0 }, kind: "reset" };
    case "hang":
      return { connection: 0, direction: "up", at: { byte: 0 }, kind: "stall", ms: settings.hangMs };
    case "unavailable":
      return { connection: 0, direction: "up", at: { frame: 0 }, kind: "answer", status: 503 };
    case "lost-answer":
      return { connection: 0, direction: "down", at: { byte: 0 }, kind: "reset" };
  }
}

/**
 * This function gives the outcome of the first send that the contract asks for. The program of a sounder tells only its
 * exit code. Thus a lost connection is `server` there, and it is `network` for a channel that sends its own request.
 */
export function expectedOutcomeOf(channel: FaultChannel, arm: FaultArm): SentOutcome {
  if (arm === "control") return "ok";
  if (arm === "hang") return "timeout";
  return arm === "unavailable" || channel === "sounder" ? "server" : "network";
}

/** This function gives the count of the requests at the server: one for each send whose request goes through. */
export const expectedRequestsOf = (arm: FaultArm): number => (arm === "control" || arm === "lost-answer" ? 2 : 1);

/** The paths of the receivers of the scripted server. */
const PATHS = { sounder: "/sound", webhook: "/hook" } as const;

/** The routes of the scripted server: the Twilio API, the device of the sounder and the receiver of the webhook. */
const ROUTES: readonly ScriptedRoute[] = [...twilioApi(4), ...Object.values(PATHS).map((path): ScriptedRoute => ({ method: "POST", path, replies: [{ status: 204 }] }))];

/** This function makes a channel whose requests go to `base`, and the address of the person on it. */
function channelTo(channel: FaultChannel, base: string, limitMs: number): { readonly procedures: ChannelProcedures; readonly address: Address } {
  if (channel === "twilio") {
    const procedures = createTwilioCallChannel({ credentials: TWILIO_FAKE.credentials, from: TWILIO_FAKE.from, fetch: twilioFetchTo(base, CASE_16_ID), timeoutMs: limitMs });
    return { procedures, address: { to: TWILIO_FAKE.to } };
  }
  if (channel === "webhook") {
    const secrets = parseWebhookSecrets(`whsec_${Buffer.from("s".repeat(32)).toString("base64")}`);
    if (!secrets.ok) throw new Error(secrets.problem);
    return { procedures: createWebhookChannel({ secrets: secrets.secrets, fetch, timeoutMs: limitMs }), address: { url: `${base}${PATHS.webhook}` } };
  }
  const sounder = commandSounder({ sound: [process.execPath, SOUND_PROGRAM, `${base}${PATHS.sounder}`], run: commandRunner, limitMs });
  // One sound for each send. Thus the count of the requests is the count of the sends that reach the device.
  return { procedures: createSounderChannel({ sounders: { home: sounder }, sounds: { "life-safety": 1 } }), address: { device: "home" } };
}

/** This function gives the ids of the webhook requests, each one time. */
const idsOf = (requests: readonly ScriptedRequest[]): string[] => [...new Set(requests.flatMap((request) => request.fields[WEBHOOK_HEADERS.id] ?? []))];

/** This function starts one arm of one channel: a scripted server, a proxy with the fault of the arm, and two sends. */
export async function runChannelFaultArm(channel: FaultChannel, arm: FaultArm, settings: ChannelFaultSettings = CASE_16_SETTINGS): Promise<ChannelFaultRecord> {
  const server = await startScriptedServer({ routes: ROUTES });
  const fault = channelFaultOf(arm, settings);
  const proxy = await startFaultProxy({ target: { host: server.host, port: server.port }, plan: faultPlanOf(fault === undefined ? [] : [fault]), protocol: "http" });
  const { procedures, address } = channelTo(channel, `http://${proxy.host}:${String(proxy.port)}`, settings.limitMs);
  const errors: string[] = [];
  const sendOf = async (copy: string): Promise<SentOutcome> => {
    try {
      const outcome = await procedures.send({ message: MESSAGE, address, copy });
      return outcome.ok ? "ok" : outcome.kind;
    } catch (thrown) {
      errors.push(errorMessage(thrown));
      return "threw";
    }
  };
  const start = performance.now();
  const first = await sendOf(`${CASE_16_ID}-1`);
  const firstMs = Math.round(performance.now() - start);
  const second = await sendOf(`${CASE_16_ID}-2`);
  const { requests } = server;
  const count = channel === "twilio" ? twilioLedgerOf(requests).length : requests.length;
  await proxy.close();
  await server.close();
  return { channel, arm, first, firstMs, second, requests: count, ids: channel === "webhook" ? idsOf(requests) : [], faults: proxy.records.map((record) => record.kind), errors };
}

/** This function starts each arm of each channel, in order. It gives the records and the verdict. */
export async function runChannelFaults(given: Partial<ChannelFaultSettings> = {}): Promise<ChannelFaultRun> {
  const settings: ChannelFaultSettings = { ...CASE_16_SETTINGS, ...given };
  const records: ChannelFaultRecord[] = [];
  for (const channel of FAULT_CHANNELS) for (const arm of FAULT_ARMS) records.push(await runChannelFaultArm(channel, arm, settings));
  return { id: CASE_16_ID, settings, records, verdict: channelFaultVerdictOf(records, settings) };
}

/** This function gives the gates of one record, and a problem for each gate that fails. */
export function channelFaultGatesOf(record: ChannelFaultRecord, settings: ChannelFaultSettings = CASE_16_SETTINGS): ChannelFaultResult & { readonly problems: readonly string[] } {
  const { channel, arm } = record;
  const at = `${channel}, ${arm}`;
  const problems: string[] = [];
  const outcome = expectedOutcomeOf(channel, arm);
  const typed = record.first === outcome;
  if (!typed) problems.push(`${at}: the first send gave ${record.first}, not ${outcome}.`);
  const limit = settings.limitMs + settings.marginMs;
  const bounded = record.firstMs <= limit;
  if (!bounded) problems.push(`${at}: the first send took ${String(record.firstMs)} ms, more than ${String(limit)} ms.`);
  for (const error of record.errors) problems.push(`${at}: a send threw: ${error}`);
  const recovered = record.second === "ok";
  if (!recovered) problems.push(`${at}: the second send gave ${record.second}, not ok.`);
  const count = expectedRequestsOf(arm);
  const oneId = channel !== "webhook" || (record.ids.length === 1 && record.ids[0] === CASE_16_KEY);
  const copies = record.requests === count && oneId;
  if (record.requests !== count) problems.push(`${at}: the server has ${String(record.requests)} requests, not ${String(count)}.`);
  if (!oneId) problems.push(`${at}: the webhook requests have ${String(record.ids.length)} ids, not only the delivery key. The receiver cannot drop a repeated one.`);
  return { channel, arm, gates: { typed, bounded, recovered, copies }, problems };
}

/** This function gives the verdict of the records of a run. */
export function channelFaultVerdictOf(records: readonly ChannelFaultRecord[], settings: ChannelFaultSettings = CASE_16_SETTINGS): ChannelFaultVerdict {
  const problems: string[] = [];
  const failed: string[] = [];
  const results: ChannelFaultResult[] = [];
  if (settings.hangMs <= 2 * settings.limitMs) problems.push(`The hold of hang (${String(settings.hangMs)} ms) is not longer than two limits (${String(2 * settings.limitMs)} ms).`);
  for (const channel of FAULT_CHANNELS) {
    for (const arm of FAULT_ARMS) {
      const at = `${channel}, ${arm}`;
      const of = records.filter((record) => record.channel === channel && record.arm === arm);
      const record = of[0];
      if (of.length !== 1 || record === undefined) {
        problems.push(`${at}: ${String(of.length)} records, not 1.`);
        continue;
      }
      const kind = channelFaultOf(arm, settings)?.kind;
      const expected = kind === undefined ? "none" : kind;
      const faults = record.faults.join(", ") || "none";
      if (faults !== expected) problems.push(`${at}: the faults of the proxy are ${faults}, not ${expected}.`);
      const { problems: missed, ...result } = channelFaultGatesOf(record, settings);
      results.push(result);
      if (arm === "control") problems.push(...missed.map((problem) => `${problem} The control arm fails, thus the case cannot read.`));
      else failed.push(...missed);
    }
  }
  const read = problems.length === 0;
  return { read, results, pass: read && failed.length === 0, problems: [...problems, ...failed] };
}
