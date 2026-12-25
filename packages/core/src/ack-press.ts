/**
 * The acknowledgment of an alert call by the key 1 of the phone.
 *
 * - A call channel with `ackKey` can ask for the key 1. The switch `callAck` of the configuration turns it on for each copy.
 * - With the switch, the channel tells of an acknowledgment by its receipt (`ack` is `poll`). Thus a press ends the escalation
 *   as an acknowledgment in the app does, and a drill of the call path can pass.
 * - Without the switch, the channel has no acknowledgment, and the load refuses a drill of the call path.
 */
import type { ChannelDescriptor, MessagePress } from "./contracts.ts";

/** The system of the subject of a press that acknowledges an alert. The id of the subject is the delivery key. */
export const ACK_PRESS_SYSTEM = "acknowledgment";

/** The text that an alert call says after its message. */
export const ACK_PRESS_TEXT = "To acknowledge the alert and stop the calls, press 1.";

/** This function gives the press of the message with the delivery key `key`: the key 1 acknowledges it. */
export function ackPress(key: string): MessagePress {
  return { text: ACK_PRESS_TEXT, about: { system: ACK_PRESS_SYSTEM, id: key } };
}

/** This function tells if a channel takes the key 1 of the phone as an acknowledgment. The channel has `ackKey`, and the switch is on. */
export function takesAckPress(channel: ChannelDescriptor): boolean {
  return channel.ackKey === true && channel.ack !== "none";
}

/**
 * This function gives the channels as the switch `callAck` sets them. With the switch, a channel with `ackKey` has the
 * acknowledgment `poll`. Each other channel stays as it is.
 */
export function ackChannels(channels: readonly ChannelDescriptor[], callAck: boolean | undefined): readonly ChannelDescriptor[] {
  return callAck === true ? channels.map((channel) => (channel.ackKey === true ? { ...channel, ack: "poll" as const } : channel)) : channels;
}
