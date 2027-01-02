import { describe, expect, it } from "vitest";
import {
  CASE_16_KEY,
  CASE_16_SETTINGS,
  channelFaultGatesOf,
  channelFaultOf,
  type ChannelFaultRecord,
  channelFaultVerdictOf,
  expectedOutcomeOf,
  expectedRequestsOf,
  FAULT_ARMS,
  FAULT_CHANNELS,
  type FaultArm,
  type FaultChannel,
} from "./channel-faults.ts";

/** This function gives a good record of one arm of one channel. */
const good = (channel: FaultChannel, arm: FaultArm, extra: Partial<ChannelFaultRecord> = {}): ChannelFaultRecord => {
  const fault = channelFaultOf(arm);
  return {
    channel,
    arm,
    first: expectedOutcomeOf(channel, arm),
    firstMs: arm === "hang" ? CASE_16_SETTINGS.limitMs : 20,
    second: "ok",
    requests: expectedRequestsOf(arm),
    ids: channel === "webhook" ? [CASE_16_KEY] : [],
    faults: fault === undefined ? [] : [fault.kind],
    errors: [],
    ...extra,
  };
};
const run = (...changed: readonly ChannelFaultRecord[]): ChannelFaultRecord[] =>
  FAULT_CHANNELS.flatMap((channel) => FAULT_ARMS.map((arm) => changed.find((one) => one.channel === channel && one.arm === arm) ?? good(channel, arm)));

describe("the gates of the channels behind a fault proxy", () => {
  it("passes one good record of each arm of each channel", () => {
    const verdict = channelFaultVerdictOf(run());
    expect(verdict).toMatchObject({ read: true, pass: true, problems: [] });
    expect(verdict.results).toHaveLength(FAULT_CHANNELS.length * FAULT_ARMS.length);
  });

  it.each([
    ["an accept of a request that hung", good("twilio", "hang", { first: "ok" }), "typed"],
    ["a refusal in place of a fault of the server", good("webhook", "unavailable", { first: "refused" }), "typed"],
    ["a channel that throws", good("sounder", "reset", { first: "threw", errors: ["no device"] }), "typed"],
    ["a send with no time limit", good("sounder", "hang", { firstMs: CASE_16_SETTINGS.hangMs }), "bounded"],
    ["a channel that stays down after the fault", good("twilio", "reset", { second: "network" }), "recovered"],
    ["a channel that sends the request again by itself", good("twilio", "lost-answer", { requests: 3 }), "copies"],
    ["a new webhook id for each send", good("webhook", "lost-answer", { ids: ["a", "b"] }), "copies"],
    ["a webhook id that is not the delivery key", good("webhook", "lost-answer", { ids: ["a"] }), "copies"],
  ] as const)("fails on %s", (_name, record, gate) => {
    const { gates } = channelFaultGatesOf(record);
    expect(Object.entries(gates).filter(([, pass]) => !pass)).toEqual([[gate, false]]);
    expect(channelFaultVerdictOf(run(record))).toMatchObject({ read: true, pass: false });
  });

  it("gives no read when a fault did not fall, a record is missing, the control fails or the hold is short", () => {
    expect(channelFaultVerdictOf(run(good("webhook", "reset", { faults: [] }))).problems).toEqual(["webhook, reset: the faults of the proxy are none, not reset."]);
    expect(channelFaultVerdictOf(run().slice(1)).read).toBe(false);
    expect(channelFaultVerdictOf(run(good("sounder", "control", { second: "server" }))).read).toBe(false);
    expect(channelFaultVerdictOf(run(), { ...CASE_16_SETTINGS, hangMs: CASE_16_SETTINGS.limitMs }).read).toBe(false);
  });
});
