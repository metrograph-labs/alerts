/**
 * The windows of the up share of a check (AL-261): their sizes and the share of each window.
 *
 * This module is a leaf: it imports no module of the runtime. Thus the events and the joint watch both use it, with no
 * import cycle (AL-265).
 */
import type { Duration, Instant } from "@mark1russell7/alerts";

const DAY = 24 * 60 * 60_000;

export interface UptimeWindowSize {
  readonly name: string;
  readonly size: Duration;
}

/** The windows of the up share at each read (AL-261): 24 hours, 3 days and 7 days. */
export const UPTIME_WINDOWS: readonly UptimeWindowSize[] = [
  { name: "24h", size: DAY },
  { name: "3d", size: 3 * DAY },
  { name: "7d", size: 7 * DAY },
];

/** The up share of a check in one window. */
export interface UptimeWindow extends UptimeWindowSize {
  /** The sum of the down spans in the window. */
  readonly down: Duration;
  /** The count of the down spans in the window. */
  readonly spans: number;
  /** The share of the window with the check up, from 0 to 1. */
  readonly share: number;
}

/** The state of a check at the start of a window (AL-297). */
export interface WindowStart {
  /** The start of the window: the time of the read minus the window. */
  readonly at: Instant;
  /** The value `true` tells that the check was up at the start. */
  readonly up: boolean;
}
