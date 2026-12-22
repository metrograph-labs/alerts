/**
 * The shape of the state of the runtime: the types of the fold of the log. It also has the small reads that the fold needs.
 *
 * This module is a leaf of the runtime: it imports no module of the fold. `state.ts` has the fold, and it re-exports these types.
 * Thus the retention and the modes of the sources read the state with no import cycle (AL-265).
 */
import type {
  ChannelId,
  CheckInRecord,
  ClockStep,
  Cursor,
  EscalationEnd,
  EscalationHold,
  EscalationStart,
  FetchGap,
  HealthTrack,
  Instant,
  LogRecovery,
  LoopBlock,
  MergeState,
  Suppression,
  SystemLines,
} from "@mark1russell7/alerts";
import type { RefusalKind } from "./events.ts";

/** The shared state of one side: this copy, or the other copies of the system. */
export interface SharedState {
  /** The reports, the deliveries, the acknowledgments and the end marks. */
  readonly merge: MergeState;
  /** The ends of the escalations, in the order of the log. */
  readonly escalationEnds: readonly EscalationEnd[];
}

/** The read position in the log of another copy. */
export interface ExchangeCursor {
  /** The id of the first event of the log of the copy. */
  readonly log: string;
  /** The position of the last entry that the read examined. */
  readonly next: number;
}

/** The state of the runtime: a fold of the log. */
export interface RuntimeState {
  /** The time of the first start. Each health track starts at it. */
  readonly start?: Instant;
  /** The time of the latest event. */
  readonly time: Instant;
  /** The reports, the deliveries and the acknowledgments of each copy: the join of `own` and `imported`. */
  readonly merge: MergeState;
  /** The shared state that this copy wrote. A step of the wall clock moves it. Without imports, its merge is `merge`. */
  readonly own: SharedState;
  /**
   * The shared state that the other copies wrote (AL-16). It has the times of their clocks, thus a step of the wall clock
   * of this copy does not move it.
   */
  readonly imported: SharedState;
  /** The read position in the log of each other copy, by the id of the copy. */
  readonly exchanges: Readonly<Record<string, ExchangeCursor>>;
  /** The health track of each source, by its id. Only a fetch record moves it. A view at a later time advances a copy. */
  readonly health: Readonly<Record<string, HealthTrack>>;
  /** The start of the last fetch of each source, by its id. */
  readonly fetched: Readonly<Record<string, Instant>>;
  /** The cursor of each source for its next fetch, by its id. */
  readonly cursors: Readonly<Record<string, Cursor>>;
  /** The open lines of the system reports. */
  readonly lines: SystemLines;
  /** The keys of the deliveries with no more repeats, sorted. */
  readonly cancelled: readonly string[];
  /**
   * The own time of entry of each key of `cancelled`: the time of the state at the fold of its cancel. A retirement drops
   * a key with no delivery in the merge only at the horizon after this time. A key with no time of entry stays.
   */
  readonly cancelledSince: Readonly<Record<string, Instant>>;
  /**
   * The tombstones of the cancelled keys of the retired incidents, in the order of their keys. A cancel of a key with a
   * tombstone stays out of `cancelled`. Thus a new read of the log of another copy does not bring back old keys.
   */
  readonly cancelTombstones: readonly CancelTombstone[];
  /** The start of each escalation, in the order of the log. */
  readonly starts: readonly EscalationStart[];
  /**
   * The end of the escalations of a person in a live incident that no longer reaches the person. It holds the ends of
   * `own`, then the ends of `imported`.
   */
  readonly escalationEnds: readonly EscalationEnd[];
  /** The holds of the send limit of this copy (AL-72), in the order of the log. Each copy keeps its own holds. */
  readonly holds: readonly EscalationHold[];
  /** The suppressions of the throttle of this copy (AL-72 part 4), in the order of the log. Each copy keeps its own. */
  readonly suppressions: readonly Suppression[];
  /**
   * The open copies, by copy id: each send on a channel that repeats with no delivery of its copy and no
   * `settled` event. The channel can repeat them. After a restart, the delivery step stops them.
   */
  readonly copies: Readonly<Record<string, OpenCopy>>;
  /**
   * The last refusal of each delivery key with no later delivery of the key, by the key. A start of a run and
   * a refusal drop each refusal whose retry is at or before their time. Thus the record keeps only the waits.
   */
  readonly refusals: Readonly<Record<string, Refusal>>;
  /** The count of the deliveries of each channel in the log, by the channel id. */
  readonly delivered: Readonly<Record<string, number>>;
  /**
   * The steps of the wall clock, in the order of the log. A later step moves the time of each earlier step, as it
   * moves each own instant of the state.
   */
  readonly steps: readonly ClockStep[];
  /** The recoveries of the log from a broken file, in the order of the log. A later step of the wall clock moves their times. */
  readonly recoveries: readonly LogRecovery[];
  /**
   * The blocks of the event loop of this runtime in `LOOP_BLOCK_WINDOW` before the last block, in the order of the log
   * (AL-88). A later step of the wall clock moves their times.
   */
  readonly blocks: readonly LoopBlock[];
  /**
   * The gaps of the own fetch rounds of this copy in `DARK_WINDOW` before the last gap, in the order of the log (AL-236). A
   * later step of the wall clock moves their times. A state with no gap has no list. Thus a snapshot of the old fold holds.
   */
  readonly gaps?: readonly FetchGap[];
  /**
   * The check-ins of this copy, by the id of the check-in (AL-68). Each record has the first start and the last `CHECK_IN_TAPS`
   * taps, in the order of the log. A later step of the wall clock moves their times. A state with no check-in has no record. Thus a
   * snapshot of the old fold holds.
   */
  readonly checkIns?: Readonly<Record<string, CheckInTrack>>;
  /**
   * The check-ins of the other copies, by the id of the check-in (AL-68-runtime-2): the imports of their events `checkin`.
   * Each record has the first start and the last `CHECK_IN_TAPS` taps of the imports. The instants come from the clocks of
   * the other copies, thus a step of the clock of this copy does not move them. A state with no import of a check-in has no record.
   */
  readonly importedCheckIns?: Readonly<Record<string, CheckInTrack>>;
  /** The last start of each drill of this copy, by the id of the drill (AL-43). A later step of the wall clock moves them. */
  readonly drills: Readonly<Record<string, Instant>>;
  /**
   * The last start on demand of each drill of this copy, by the id of the drill. A later step of the wall clock moves them. The
   * schedule does not read them. A state with no such start has no record. Thus a snapshot of the old fold holds.
   */
  readonly demands?: Readonly<Record<string, Instant>>;
  /**
   * The mode of each source with a mode event (AL-73): the start of its observe mode, and the time that it went live. A
   * source with no entry has no mode yet. The mode `live` stays: a later event `observe` does not change it.
   */
  readonly modes: Readonly<Record<string, SourceModeTrack>>;
  /**
   * The time of the last step of the retirement (AL-109): the time of its event. The next step comes before the first event
   * at the interval `every` or more after it. A state with no retention in its context has none.
   */
  readonly retiredAt?: Instant;
}

/** The facts of one check-in of this copy (AL-68). */
export interface CheckInTrack {
  /** The first start of the check-in in this copy. It is the start of the first cycle. */
  readonly since: Instant;
  /** The last taps of the person, in the order of the log. */
  readonly taps: readonly CheckInRecord[];
}

/** The mode of one source (`ModeEvent`). */
export interface SourceModeTrack {
  /** The start of the observe mode. A source that went live with no observe mode has none. */
  readonly since?: Instant;
  /** The time that the source went live. */
  readonly live?: Instant;
}

/**
 * The tombstone of a cancelled key of a retired incident. A delivery key does not name its incident, thus the key has a
 * tombstone of its own. It has the end of the tombstones of its retirement, and the next retirement after that end drops it.
 */
export interface CancelTombstone {
  readonly key: string;
  readonly until: Instant;
}

/** The last refusal of a delivery key. */
export interface Refusal {
  readonly channel: ChannelId;
  readonly kind: RefusalKind;
  /** The time of the refusal. */
  readonly at: Instant;
  readonly retryAt: Instant;
  /**
   * The count of the deliveries of the channel in the log before the refusal. When `delivered` of the
   * channel is larger, a delivery on the channel came after the refusal in the log.
   */
  readonly deliveries: number;
  /** The count of the refusals of the key in a row, with this refusal (`refusalStreak`). */
  readonly streak: number;
}

/** The send of an open copy. */
export interface OpenCopy {
  /** The delivery key of the send. */
  readonly key: string;
  readonly channel: ChannelId;
}

/**
 * This function gives the last start of a drill in the state, on its schedule or on demand. It gives `undefined` before the
 * first start. The verdict and the retirement read this start. The schedule reads only its own starts (`RuntimeState.drills`).
 */
export function lastDrillStart(state: Pick<RuntimeState, "drills" | "demands">, drill: string): Instant | undefined {
  const planned = state.drills[drill];
  const demanded = state.demands?.[drill];
  return planned === undefined || demanded === undefined ? (planned ?? demanded) : Math.max(planned, demanded);
}
