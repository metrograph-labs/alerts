import { describe, expect, it } from "vitest";
import { ACK_PRESS_SYSTEM, ACK_PRESS_TEXT, ackChannels, ackPress, takesAckPress } from "./ack-press.ts";
import type { ChannelDescriptor, ChannelId, PersonId } from "./contracts.ts";
import { drillProblems, type DrillConfig } from "./drill.ts";
import { channelDescriptorSchema } from "./schemas.ts";

const MINUTE = 60_000;
const call = "call" as ChannelId;
const CALL: ChannelDescriptor = { id: call, title: "Phone call", dependsOn: [], uses: ["internet", "dns"], breaksThrough: true, repeats: false, ack: "none", ackKey: true, maxTitle: 100, maxBody: 400 };
const { ackKey: _key, ...TEXT }: ChannelDescriptor = { ...CALL, id: "text" as ChannelId };
const DRILL: DrillConfig = { id: "call-weekly", person: "person-1" as PersonId, path: { kind: "channel", channel: call }, every: 6 * 24 * 60 * MINUTE, window: { zone: "America/Chicago", start: "11:00", end: "17:00", days: [6] }, ackWithin: 30 * MINUTE };

describe("the acknowledgment of an alert call by the key 1", () => {
  it("gives a press with the delivery key and the text that stops the calls", () => {
    expect(ackPress("key-1")).toEqual({ text: ACK_PRESS_TEXT, about: { system: ACK_PRESS_SYSTEM, id: "key-1" } });
    expect(ACK_PRESS_TEXT).toContain("press 1");
  });

  it("turns on the acknowledgment of a channel with a key only with the switch, and changes no other channel", () => {
    expect(ackChannels([CALL, TEXT], undefined)).toEqual([CALL, TEXT]);
    expect(ackChannels([CALL, TEXT], false)).toEqual([CALL, TEXT]);
    expect(ackChannels([CALL, TEXT], true)).toEqual([{ ...CALL, ack: "poll" }, TEXT]);
    expect([CALL, TEXT, { ...TEXT, ack: "poll" as const }, ...ackChannels([CALL], true)].map(takesAckPress)).toEqual([false, false, false, true]);
  });

  it("makes a drill of the call path possible", () => {
    expect(drillProblems(DRILL, ackChannels([CALL], undefined))).toHaveLength(1);
    expect(drillProblems(DRILL, ackChannels([CALL], true))).toEqual([]);
  });

  it("passes the schema of a descriptor", () => {
    expect(channelDescriptorSchema.parse(CALL)).toEqual(CALL);
    expect(channelDescriptorSchema.safeParse({ ...CALL, ackKey: false }).success).toBe(false);
  });
});
