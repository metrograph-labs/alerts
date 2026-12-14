/**
 * This module holds the acknowledgment by the link of a message: the decision on one delivery key. The function reads the
 * state only, and it has no clock.
 *
 * - The event is the event of an acknowledgment from a channel, with the way `link`. Thus the escalation ends, the next step
 *   cancels each delivery of the person, and the exchange shares the event with the other copies.
 * - An acknowledgment that covers the delivery is sufficient. A second push of the button writes nothing.
 */
import { DEFAULT_LINK_POLICY, incidents, LEVELS, linkRule, type Instant, type LinkPolicy } from "@mark1russell7/alerts";
import { envelope, type AcknowledgmentEvent } from "./events.ts";
import { cancelledKeys, type RuntimeState } from "./state.ts";

/**
 * The result of an acknowledgment by a link.
 *
 * - `acknowledged`: the log has the new acknowledgment.
 * - `again`: the log had an acknowledgment of the incident and the person at this level or above. Nothing is new.
 * - `unknown`: the copy has no delivery with the key.
 * - `ended`: the incident ended, or its message has no more repeats. Nothing waits for an acknowledgment.
 */
export type LinkAckOutcome = "acknowledged" | "again" | "unknown" | "ended";

/** The decision on one key. Only the outcome `acknowledged` has an event to write. */
export type LinkAck = { readonly outcome: "acknowledged"; readonly event: AcknowledgmentEvent } | { readonly outcome: Exclude<LinkAckOutcome, "acknowledged"> };

/**
 * This function gives the decision on the acknowledgment of the delivery `key` at the time `at`. The acknowledgment has the
 * incident, the person and the level of the delivery.
 *
 * - An acknowledgment before an open delivery is not sufficient, because the delivery can be of a later episode (`route`). Thus
 *   the link does not tell a success for a message that continues to repeat.
 * - The time of the new acknowledgment is not before the delivery, also when the clock of this copy is behind.
 */
export function linkAckOf(state: Pick<RuntimeState, "merge" | "cancelled" | "cancelTombstones">, key: string, at: Instant, link: LinkPolicy = DEFAULT_LINK_POLICY): LinkAck {
  const stopped = cancelledKeys(state).has(key);
  const delivery = state.merge.deliveries.find((item) => item.key === key);
  // A tombstone keeps the key of a retired incident after its deliveries go.
  if (delivery === undefined) return { outcome: stopped ? "ended" : "unknown" };
  const incident = incidents(state.merge, at, { link: linkRule(link) }).find((item) => item.reports.includes(delivery.incident));
  const reports = new Set(incident?.reports ?? [delivery.incident]);
  // The rule of the escalation (`escalate`): an acknowledgment of a level also covers each lower level.
  const least = LEVELS.indexOf(delivery.level);
  const covered = state.merge.acks.some((ack) => ack.person === delivery.person && reports.has(ack.incident) && LEVELS.indexOf(ack.level) >= least && (stopped || ack.at >= delivery.at));
  if (covered) return { outcome: "again" };
  if (incident?.live !== true || stopped) return { outcome: "ended" };
  const acknowledgment = { incident: delivery.incident, level: delivery.level, person: delivery.person, at: Math.max(at, delivery.at), via: "link" as const };
  return { outcome: "acknowledged", event: { ...envelope("acknowledgment", `ack:link:${key}`, at), acknowledgment } };
}
