/**
 * The reach of a channel: a person, or only a machine. The loud check of the outside heartbeat asks if a copy can tell
 * the person. Thus a channel that reaches only a machine does not count for it. The configuration gives the reach as data.
 * A channel with no stated reach counts as a channel of a person.
 */
import type { ChannelDescriptor, ChannelId } from "./contracts.ts";

/** The kinds of the reach of a channel. */
export const CHANNEL_REACHES = ["person", "machine"] as const;

/** The reach of a channel: `person`, or `machine` for a channel whose messages go only to a program. */
export type ChannelReach = (typeof CHANNEL_REACHES)[number];

/** The reach of the channels as data, by the id of the channel. A channel with no entry is a channel of a person. */
export type ChannelReachConfig = Readonly<Record<string, ChannelReach>>;

/** This function gives the reach of a channel. A channel with no entry gives `person`. */
export function channelReach(config: ChannelReachConfig | undefined, channel: ChannelId): ChannelReach {
  return config !== undefined && Object.hasOwn(config, channel) && config[channel] === "machine" ? "machine" : "person";
}

/** This function gives the ids of the channels that reach only a machine, in the order of the data. */
export function machineChannels(config: ChannelReachConfig | undefined): readonly ChannelId[] {
  return Object.keys(config ?? {}).map((id) => id as ChannelId).filter((id) => channelReach(config, id) === "machine");
}

/**
 * This function tells if the facts of a channel show that it reaches a person. Such a channel sounds through silent mode,
 * repeats, takes an acknowledgement, holds one voice call at a time, or needs the opt-in of a person.
 */
export function showsPerson(channel: ChannelDescriptor): boolean {
  return channel.breaksThrough || channel.repeats || channel.ack !== "none" || channel.exclusive === true || (channel.address ?? []).some((field) => field.optIn === true);
}

/**
 * This function gives the problems of the reach of the channels. A wrong entry can hide a stuck channel of a person from
 * the loud check. Thus the load refuses these entries:
 *
 * - a name that is no channel of the instance
 * - the reach `machine` for a channel whose facts show a person (`showsPerson`)
 * - a machine channel in a configuration with no contact on a channel of a person: the loud check then has nothing to tell.
 */
export function channelReachProblems(config: ChannelReachConfig, channels: readonly ChannelDescriptor[], contacts: readonly { readonly channel: ChannelId }[]): string[] {
  const problems: string[] = [];
  for (const id of Object.keys(config)) {
    const known = channels.find((channel) => channel.id === id);
    if (known === undefined) problems.push(`The field channelReach names the channel ${id}, and the instance has no such channel.`);
    else if (channelReach(config, known.id) === "machine" && showsPerson(known)) problems.push(`The field channelReach gives the channel ${id} the reach machine, and the channel reaches a person.`);
  }
  if (machineChannels(config).length > 0 && !contacts.some((contact) => channelReach(config, contact.channel) === "person")) problems.push("The field channelReach leaves no contact on a channel of a person.");
  return problems;
}
