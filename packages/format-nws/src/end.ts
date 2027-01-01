/**
 * The end of an alert with no expiry time. CAP 1.2 permits an alert with no `expires`. With no end, its incident stays live, and
 * the escalation of a person does not stop. This module gives such an alert the longest time of its kind.
 */

import { hasKind, type Instant } from "@mark1russell7/alerts";

import { PHENOMENA } from "./kinds.ts";
import { eventSpan, type Vtec } from "./vtec.ts";

/**
 * The name of the parameter of a report with an expiry time from `defaultEnd`. Its value is the basis: `event` or `kind`. A
 * report with an expiry time of its message does not have it.
 */
export const DEFAULT_END_PARAMETER = "cap.defaultExpires";

/**
 * This function gives the longest time of the events of a kind: the longest `eventSpan` of the VTEC phenomena of the kind. A
 * kind below a phenomenon uses the span of that phenomenon. A kind with no phenomenon uses the phenomena of the kind above it.
 * With no phenomenon at all, the function gives the longest time of all.
 */
export function kindSpan(kind: string): number {
  const parts = kind.split(".");
  for (let count = parts.length; count > 0; count -= 1) {
    const prefix = parts.slice(0, count).join(".");
    const spans = Object.entries(PHENOMENA).flatMap(([phenomenon, hazard]) => (hasKind([prefix], hazard.code) ? [eventSpan(phenomenon)] : []));
    if (spans.length > 0) return Math.max(...spans);
  }
  return eventSpan();
}

/** The facts of an alert with no expiry time that tell its end. */
export interface EndFacts {
  readonly kind: string;
  readonly sent: Instant;
  readonly onset?: Instant | undefined;
  /** The end of the event, when the message gives it in a field of its own. */
  readonly ends?: Instant | undefined;
  readonly vtec: readonly Vtec[];
}

/** The end of an alert with no expiry time, and its basis. */
export interface DefaultEnd {
  readonly expires: Instant;
  /** `event`: the message tells the end of its event. `kind`: the longest time of the kind gives the end. */
  readonly basis: "event" | "kind";
}

/**
 * This function gives the end of an alert with no expiry time.
 *
 * - The end of the event is the end of the alert, when the message tells it and it is after the sent time. The latest end of
 *   the VTEC strings counts only when each string has an end.
 * - In each other case, the alert ends after the longest time of its kind. The time starts at the onset or at the sent time,
 *   whichever is later. The VTEC phenomena decide the longest time, and the kind decides it with no VTEC.
 */
export function defaultEnd({ kind, sent, onset, ends, vtec }: EndFacts): DefaultEnd {
  const last = ends ?? (vtec.length === 0 ? undefined : vtec.reduce((latest, one) => Math.max(latest, one.end ?? Number.POSITIVE_INFINITY), 0));
  if (last !== undefined && Number.isFinite(last) && last > sent) return { expires: last, basis: "event" };
  const span = vtec.length === 0 ? kindSpan(kind) : Math.max(...vtec.map((one) => eventSpan(one.phenomenon)));
  return { expires: Math.max(sent, onset ?? sent) + span, basis: "kind" };
}
