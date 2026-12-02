/**
 * The records that the system reports read from the other parts of the core, with no function.
 *
 * This module is a leaf: it imports only types of the contracts. The modules that make these records re-export them.
 * Thus the system reports read them with no import cycle (AL-265).
 */
import type { Duration, Instant, Level, PersonId, ReportId, SourceId } from "./contracts.ts";

/** One step of the wall clock. */
export interface ClockStep {
  /** The time of the step on the wall clock after the step. A later step moves it. */
  readonly at: Instant;
  /** The size of the step in milliseconds: negative for a step back. */
  readonly size: Duration;
}

/**
 * One block of the event loop of the runtime (AL-88). During a block, the runtime starts no timer, sends no alert and
 * answers no probe.
 */
export interface LoopBlock {
  /** The start of the block on the wall clock. A later step of the wall clock moves it. */
  readonly at: Instant;
  /** The length of the block in milliseconds. */
  readonly size: Duration;
  /** The processor time of the thread in the block, in milliseconds (AL-180). A block with much less processor time than its length waited. */
  readonly cpu?: Duration;
  /** The count of the reads of memory pages from the disk in the block, for example from swap (AL-180). */
  readonly faults?: number;
  /** The time of the pauses of the garbage collector in the block, in milliseconds (AL-180). */
  readonly gc?: Duration;
}

/** The holds of one person in the window of the send limit (AL-81). */
export interface HeldPerson {
  readonly person: PersonId;
  /** The time of the first hold in the window. */
  readonly first: Instant;
  /** The time of the last hold in the window. */
  readonly last: Instant;
  /** The time when the last hold leaves the window: one window after it. Then the person has no hold. */
  readonly until: Instant;
  /** The count of the holds in the window. */
  readonly count: number;
  /**
   * The held alerts, one for each incident with its highest held level (AL-98). They come from the highest level, then
   * from the earliest hold. A hold of a report that the state does not have gives no alert.
   */
  readonly alerts: readonly HeldAlert[];
}

/** One held alert of a person: the incident, its highest held level and its headline (AL-98). */
export interface HeldAlert {
  readonly incident: ReportId;
  readonly level: Level;
  readonly headline: string;
}

/** One condition of the observe mode, for the system reports. */
export interface ObserveCondition {
  readonly source: SourceId;
  /**
   * The state of the condition:
   *
   * - `held`: the source has its full observed time, and its verdict fails. The source stays in the observe mode.
   * - `life-safety`: incidents of observing sources only reached a person at `life-safety`, and they went on.
   * - `cut`: the cut held incidents of the source (AL-275). The owner gets their count and their ids in the digest.
   */
  readonly state: "cut" | "held" | "life-safety";
  /** The start of the observe mode of the source. */
  readonly since: Instant;
  /** The reason of the verdict, the reason of a source over its bound (`overBound`), or the empty text. */
  readonly reason: string;
  /** The anchors of the incidents at `life-safety`, or of the held incidents, sorted. A `held` condition has none. */
  readonly incidents: readonly ReportId[];
}
