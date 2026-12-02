/**
 * The record of a send that the throttle stopped, with no function.
 *
 * This module is a leaf: it imports only types of the contracts. `throttle.ts` re-exports these types.
 * Thus the delivery names a suppression with no import cycle (AL-265).
 */
import type { ChannelId, Instant, Level, PersonId, ReportId } from "./contracts.ts";

/**
 * The reason of a suppression.
 *
 * - `same-level`: the channel already sent a message of the same level and stream to the person in the window.
 * - `lower-level`: the channel already sent a message of a higher level and of the same stream to the person in the window.
 */
export type SuppressionReason = "same-level" | "lower-level";

/** A send that the throttle stopped. The send does not go, and the next digest tells its incident. */
export interface Suppression {
  /** The delivery key of the send (`messageKey`). */
  readonly key: string;
  readonly incident: ReportId;
  readonly level: Level;
  readonly person: PersonId;
  readonly channel: ChannelId;
  readonly step: number;
  /** The episode of the escalation. */
  readonly episode: number;
  readonly at: Instant;
  readonly reason: SuppressionReason;
  /** The highest level of the stream that the channel sent to the person in the window, or that it sends in the same pass. */
  readonly over: Level;
}
