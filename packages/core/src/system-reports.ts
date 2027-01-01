/**
 * The reports of the system itself. Each source that is down or late becomes a line of reports with the
 * status `system`. Each gap of the coverage and each stage of the quota of a channel also becomes such a line.
 * Each recent step of the wall clock is also a line. So the merge, the assessment and the escalation carry them as they carry the reports of a source.
 *
 * The function is a fold over snapshots of the health and the coverage. A condition that starts
 * gives an alert. A change of its facts gives an update that references the last key of the line.
 * The end of the condition gives a cancel. The fold reads no clock.
 */
import { canonicalJson } from "@mark1russell7/rigor-generators";
import { countOf } from "@mark1russell7/text/english";
import { compareCodeUnits } from "@mark1russell7/text/order";
import { BALANCE_KIND, CHANNEL_KIND, CLOCK_KIND, CONTEXT_KINDS, COPY_KIND, COVERAGE_KIND, DRILL_KIND, ESCALATION_KIND, hasKind, HEALTH_KIND, DRIFT_KIND, JOINT_KIND, LIFE_COVERAGE_KIND, LIFE_SAFETY_KINDS, LIMIT_KIND, LOG_KIND, LOOP_KIND, matchPlaces, PERSON_SUBJECT, PLACE_KIND, QUOTA_KIND, REDUNDANCY_KIND, STATUS_KIND, STORE_KIND, USE_KIND } from "./assess.ts";
import { isPrivate } from "./audience.ts";
import type {
  Area,
  BalanceStage,
  ChannelId,
  ChannelQuota,
  CopyBillingState,
  CopyStage,
  CopyWatch,
  Coverage,
  DriftCheck,
  DriftStage,
  Duration,
  HealthState,
  Incident,
  Instant,
  JointDown,
  JointStage,
  Kind,
  LimitUse,
  Observation,
  Operation,
  PersonId,
  PlaceId,
  ProviderBalance,
  QuotaStage,
  RedundancyStage,
  RedundancyState,
  Report,
  ResponseType,
  Severity,
  Significance,
  SourceDescriptor,
  SourceHealth,
  SourceId,
  UseStage,
  Subject,
  Urgency,
  WatchedPlace,
} from "./contracts.ts";
import { SYSTEM_SOURCE } from "./contracts.ts";
import { channelDownPolicy, runOpens, type ChannelDownConfig, type ChannelDownPolicy, type ChannelRun, type ChannelSnapshot } from "./channel-down.ts";
import { coverageShort, type CoverageCandidates, type CoverageLoss } from "./coverage.ts";
import { DARK_ROUNDS, darkSpans, type DarkCause, type DarkSpan, type FetchGap } from "./host-dark.ts";
import type { Exhaustion } from "./delivery.ts";
import { drillVerdict, watchedDrillMiss, watchedDrillReportAt, type DrillConfig, type DrillRun, type DrillWatch, type DrillWatchMiss } from "./drill.ts";
import { observationId, reportId } from "./ids.ts";
import type { Lateness } from "./lateness.ts";
import { HOLD_PARAMETER, systemHoldOf, type SystemHold } from "./system-holds.ts";
import type { ClockStep, HeldPerson, LoopBlock, ObserveCondition, StatusNotice } from "./system-inputs.ts";
import { kindLabel } from "./taxonomy.ts";

// These names are in a leaf module, so the other parts of the core use them with no import cycle (AL-265).
export type { ClockStep, LoopBlock } from "./system-inputs.ts";

/** The system of the subjects of the health reports. The id of a subject is the id of a source. */
export const SOURCE_SUBJECT = "alerts.source";

/** The system of the subjects of the quota reports. The id of a subject is the id of a channel. */
export const CHANNEL_SUBJECT = "alerts.channel";

/** The system of the subject of the clock reports. The id of the subject is `wall`: the wall clock of the computer. */
export const CLOCK_SUBJECT = "alerts.clock";

/** The system of the subject of the log reports. The id of the subject is `runtime`: the log file of the runtime. */
export const LOG_SUBJECT = "alerts.log";

/**
 * The subject system of a copy of the system. The id of a subject is the id of the copy. A report of another copy is about
 * that copy. A block of the event loop is about this copy (AL-88). The joint down time is about the id `all`: the copies together (AL-148).
 */
export const COPY_SUBJECT = "alerts.copy";

/** The system of the subjects of the drill reports. The id of a subject is the id of a drill. */
export const DRILL_SUBJECT = "alerts.drill";

/** The system of the subjects of the store reports (AL-86). The id of a subject is the store and the family, as `shapes/fire`. */
export const STORE_SUBJECT = "alerts.store";

/** The system of the subjects of the use reports (AL-111). The id of a subject is the id of a hard limit, as `github:<account>/actions`. */
export const LIMIT_SUBJECT = "alerts.limit";

/** The subject system of an incident. The id of a subject is a report of the incident: an exhausted escalation links its warning. */
export const INCIDENT_SUBJECT = "alerts.incident";
/** The subject system of a function of the alert chain (AL-90). The id of a subject is the id of the part of the function in the stack. */
export const FUNCTION_SUBJECT = "alerts.function";

/** The subject system of a watched place (AL-40). The id of a subject is the id of a place. */
export const PLACE_SUBJECT = "alerts.place";

/**
 * These systems hold the subjects of the reports about the system itself (AL-121). A report of one of them reaches a
 * person only when the person watches its system in `PersonWatch.subjects`. Thus each system needs a person who watches it.
 * The drill, person, place and incident reports have their own routes, and they are not in the list.
 */
export const OPERATOR_SYSTEMS: readonly string[] = [
  SOURCE_SUBJECT,
  CHANNEL_SUBJECT,
  CLOCK_SUBJECT,
  LOG_SUBJECT,
  COPY_SUBJECT,
  STORE_SUBJECT,
  LIMIT_SUBJECT,
  FUNCTION_SUBJECT,
];

/** These systems are each system of the subjects of a report. A watch of another system `alerts.*` matches no report. */
export const REPORT_SYSTEMS: readonly string[] = [...OPERATOR_SYSTEMS, DRILL_SUBJECT, INCIDENT_SUBJECT, PERSON_SUBJECT, PLACE_SUBJECT];

/** The stages of a quota, from the first to the last. */
export const QUOTA_STAGES: readonly QuotaStage[] = ["low", "reserve", "spent"];

/** The stages of a balance. `empty` holds `low`. `unread` comes from the time of the last read. */
export const BALANCE_STAGES: readonly BalanceStage[] = ["low", "empty", "unread"];

/** The stages of the joint down time of the copies (AL-148). `unread` comes from the time of the last read. */
export const JOINT_STAGES: readonly JointStage[] = ["over", "unread"];

/** The stages of the drift check of a copy host (AL-139). `unread` comes from the time of the last read. */
export const DRIFT_STAGES: readonly DriftStage[] = ["changed", "unread"];

/** The most names of changes in the headline of a drift report. The parameter `steps` holds each name of the read. */
export const DRIFT_STEPS_SHOWN = 10;

/** The stages of the use of a hard limit (AL-111). `level` and `token` come from the last read that passed. `unread` comes from its time. */
export const USE_STAGES: readonly UseStage[] = ["level", "unread", "token"];

/** The time before the end of a token of the reads of a use when its line opens: 14 days (AL-231). */
export const USE_TOKEN_NOTICE: Duration = 14 * 24 * 3_600_000;

/**
 * The stages of another copy. `skew` and `config` come from the last read that passed. `unread` comes from its time.
 * `unsteady` comes from the time of the first read that told that the copy is not steady. `dark` comes from the time
 * of the last own fetch round of the copy (AL-236). `memory` comes from the time of the first read under the floor of the
 * free memory of its host (AL-312).
 */
export const COPY_STAGES: readonly CopyStage[] = ["skew", "config", "unread", "unsteady", "dark", "memory"];

/**
 * The longest time that the free memory of the host of another copy is under its floor with no stage `memory` (AL-312).
 * Thus a short drop gives no alert.
 */
export const MEMORY_LOW_LIMIT: Duration = 5 * 60_000;

/**
 * The longest time that another copy is not steady with no stage `unsteady` (AL-108). The limit is longer than a normal
 * start. The longest ready window is 10 minutes, and a copy is steady 5 minutes after its first pass. The limit adds 5
 * minutes to the sum of the two.
 */
export const COPY_STEADY_LIMIT: Duration = 20 * 60_000;

/** The health states that start a line of health reports. */
export const DOWN_STATES: readonly HealthState[] = ["failing", "silent", "changed"];

/**
 * The policy of the end of the line of a down source (AL-75). The line ends only after the source is up for its clear
 * time: the larger of `floor` and `fetches` intervals of the source. A source that is down again in that time keeps its
 * line. Thus a source that flaps gives one incident, not one incident for each failure.
 */
export interface SourceClearPolicy {
  /** The shortest clear time. At 0 with `fetches` at 0, the line ends at the first state that is not down. */
  readonly floor: Duration;
  /** The count of intervals of the source in the clear time. */
  readonly fetches: number;
}

/** The default policy of the end of the line of a down source: 15 minutes, or 3 intervals of the source when that is longer. */
export const DEFAULT_SOURCE_CLEAR: SourceClearPolicy = { floor: 15 * 60_000, fetches: 3 };

/** The policy of the end of the line of a down source in the configuration. Each absent field has its value of `DEFAULT_SOURCE_CLEAR`. */
export interface SourceClearConfig {
  readonly floor?: Duration;
  readonly fetches?: number;
}

/** This function gives the policy of the end of the line of a down source, with the defaults for the absent fields. */
export function sourceClearPolicy(config?: SourceClearConfig): SourceClearPolicy {
  return { floor: config?.floor ?? DEFAULT_SOURCE_CLEAR.floor, fetches: config?.fetches ?? DEFAULT_SOURCE_CLEAR.fetches };
}

/** This function gives the clear time of a source under a policy: the larger of the floor and the intervals of the source. */
export function sourceClearTime(policy: SourceClearPolicy, source: SourceDescriptor | undefined): Duration {
  return Math.max(policy.floor, policy.fetches * (source?.interval ?? 0));
}

/**
 * This function gives the end times after `at` of the open lines of the sources that are up. Each end time is the start
 * of the state of the source plus its clear time. The runtime wakes at these times. Thus a line ends on time, also when
 * no fetch is due.
 */
export function sourceClearAt(lines: SystemLines, snapshot: Pick<SystemSnapshot, "sources" | "health" | "sourceClear">, at: Instant): Instant[] {
  const policy = sourceClearPolicy(snapshot.sourceClear);
  const descriptors = new Map(snapshot.sources.map((source) => [source.id, source]));
  return snapshot.health.flatMap((health) => {
    if (DOWN_STATES.includes(health.state) || lines.open[healthName(health.source)] === undefined) return [];
    const end = health.since + sourceClearTime(policy, descriptors.get(health.source));
    return end > at ? [end] : [];
  });
}

/**
 * The hold time of a loss of the coverage with no active threat, when the configuration does not give it: 5 minutes. A loss
 * is severe only after it. Two failed reads in a row make a source `failing`. On 2026-12-30, that gave three losses, and each
 * one ended after approximately 1 minute. Five minutes is five times that length. A loss with no threat can wait that long, because
 * no warning is live. A warning of the kind at the place ends the hold at once.
 */
export const DEFAULT_COVERAGE_HOLD: Duration = 5 * 60_000;

/**
 * This function gives the end times after `at` of the hold times of the open coverage lines. The runtime wakes at these
 * times. Thus a loss that lasts becomes severe on time, also when no fetch is due. With the rules `holds`, a loss that leaves
 * a source up has the hold time of its rule. Then the `stops` give the starts of the losses of the last source.
 */
export function coverageHoldAt(lines: SystemLines, snapshot: Pick<SystemSnapshot, "coverageHold" | "holds" | "stops">, at: Instant): Instant[] {
  const hold = snapshot.coverageHold ?? DEFAULT_COVERAGE_HOLD;
  const open = openLosses(lines);
  const ends = [...open.values()].flatMap((loss) => [loss.since, loss.stopped].flatMap((start) => (start === undefined ? [] : [start + hold])));
  if (snapshot.holds !== undefined) {
    for (const loss of open.values()) if (loss.since !== undefined) ends.push(loss.since + partialHold(snapshot.holds, loss.kind, hold));
    for (const stop of snapshot.stops ?? []) if (open.get(coverageName(stop.place, stop.kind))?.told === false) ends.push(stop.since + hold);
  }
  return ends.filter((end) => Number.isFinite(end) && end > at);
}

// The hold time of a loss that leaves one source or more up: the time of its rule. With no rules, it is the time of a full loss.
// The report of a group of kinds of danger to life has a code of its own, thus a rule of that code applies to each of these kinds.
function partialHold(holds: readonly SystemHold[] | undefined, kind: string, full: Duration): Duration {
  if (holds === undefined) return full;
  const hold = systemHoldOf(holds, `${COVERAGE_KIND}.${kind}`, ...(hasKind(LIFE_SAFETY_KINDS, kind) ? [LIFE_COVERAGE_KIND] : []));
  return hold === "digest" ? Number.POSITIVE_INFINITY : hold;
}

/** The stages of an incident that make a gap of the coverage more dangerous. An incident with no stage also counts. */
export const THREAT_STAGES: readonly Significance[] = ["warning", "watch"];

/**
 * One recovery of the log of the runtime from a broken file. The runtime moved the file into quarantine, and it wrote
 * each event that the salvage read into a new file.
 */
export interface LogRecovery {
  /** The time of the recovery. A later step of the wall clock moves it. */
  readonly at: Instant;
  /** The name of the quarantine folder, in the folder of the log. */
  readonly quarantine: string;
  /** The count of the events that the new file got. */
  readonly kept: number;
  /** The count of the positions of the broken file that the salvage could not read. */
  readonly lost: number;
  /** This value tells if the salvage read each part of the broken file with no problem. Then no event is lost. */
  readonly whole: boolean;
}

/**
 * One failed integrity check of the log of the runtime (AL-223). The check ran after the start, and it did not move the
 * file. The next start checks the file before its open, and it recovers a broken file.
 */
export interface LogIntegrity {
  /** The time of the start of the check. */
  readonly at: Instant;
  /** The first problems that the check found. */
  readonly problems: readonly string[];
}

/** One time when the count of the out-of-memory stops of the host of this copy grew (AL-285). */
export interface MemoryKill {
  /** The time of the read that saw the growth. The stop was at this time or before it. */
  readonly at: Instant;
  /** The count of the stops of the host since its start, after the growth. */
  readonly count: number;
}

/**
 * The memory watch of the host of this copy (AL-285). The runtime reads the free memory of the host at each pass. A host
 * with too little free memory slows the runtime, and the kernel can stop the runtime. Each condition is a fact of this copy.
 */
export interface MemoryWatch {
  /** The floor of the free memory of the host in bytes. A free memory below the floor for the time `hold` is a condition. */
  readonly floor: number;
  /** The time that the free memory stays below the floor before it is a condition. */
  readonly hold: Duration;
  /** The last read of the free memory of the host in bytes. A watch with no read keeps the open line of the low memory. */
  readonly read?: { readonly at: Instant; readonly available: number };
  /** The time of the first read below the floor, with no read at or above the floor after it. */
  readonly lowSince?: Instant;
  /** The times when the count of the out-of-memory stops of the host grew, the oldest first. */
  readonly kills: readonly MemoryKill[];
}

/** The time after a stop for lack of memory during which its system report stays open. Thus the digest of the day shows it. */
export const MEMORY_KILL_WINDOW: Duration = 24 * 60 * 60 * 1000;

/** This function gives the time when the low memory of a watch is a condition, or `undefined` when the memory is not low (AL-285). */
export function memoryLowAt(watch: MemoryWatch): Instant | undefined {
  return watch.lowSince === undefined ? undefined : watch.lowSince + watch.hold;
}

/** This function gives the latest stop of a watch in `MEMORY_KILL_WINDOW` before `at`, or `undefined` (AL-285). */
export function recentKill(watch: MemoryWatch, at: Instant): MemoryKill | undefined {
  const kill = watch.kills[watch.kills.length - 1];
  return kill !== undefined && at - kill.at < MEMORY_KILL_WINDOW ? kill : undefined;
}

/** The time after a recovery of the log during which its system report stays open. Thus the digest of the day shows it. */
export const LOG_RECOVERY_WINDOW: Duration = 24 * 60 * 60 * 1000;

/** The time after a step during which its system report stays open. Thus the digest of the day shows the step. */
export const CLOCK_STEP_WINDOW: Duration = 24 * 60 * 60 * 1000;

/** The shortest block of the event loop that is a condition (AL-88). The runtime records only blocks of this length or longer. */
export const LOOP_BLOCK_LIMIT: Duration = 1_000;

/** The time after a block during which its system report stays open. A longer block in the window gives an update. */
export const LOOP_BLOCK_WINDOW: Duration = 60 * 60 * 1000;

/**
 * The lower bounds of the classes of the length of a block, in milliseconds. A block of a higher class than the longest
 * block of an open line gives an update. A block of the same class or a lower class gives no update.
 */
export const LOOP_BLOCK_CLASSES: readonly Duration[] = [1_000, 2_000, 5_000, 10_000, 20_000, 60_000];

/**
 * This function gives the blocks at `at` or before it, in `LOOP_BLOCK_WINDOW` before `at`, in their order. A block
 * shorter than `LOOP_BLOCK_LIMIT` is not in the list.
 */
export function recentBlocks(blocks: readonly LoopBlock[], at: Instant): readonly LoopBlock[] {
  return blocks.filter((block) => block.size >= LOOP_BLOCK_LIMIT && block.at <= at && at - block.at < LOOP_BLOCK_WINDOW);
}

/** This function gives the class of the length of a block: the highest bound of `LOOP_BLOCK_CLASSES` at the length or under it, or 0. */
export function blockClass(size: Duration): Duration {
  let found = 0;
  for (const bound of LOOP_BLOCK_CLASSES) if (size >= bound) found = bound;
  return found;
}

/** This function gives the length of a block in a text: tenths of a second under 10 s, and else whole seconds. 1840 ms is `1.8 s`. */
export function blockSizeText(size: Duration): string {
  return size < 10_000 ? `${(Math.round(size / 100) / 10).toFixed(1)} s` : `${String(Math.round(size / 1000))} s`;
}

/**
 * This function gives the cause of a block in a text, from its processor time, its page reads and its pauses (AL-180). It
 * gives `undefined` for a block with none of them. A block with less processor time than half its length was a wait.
 */
export function blockCauseText(block: LoopBlock): string | undefined {
  const parts: string[] = [];
  if (block.cpu !== undefined) parts.push(`${blockSizeText(block.cpu)} of processor time`);
  if (block.faults !== undefined) parts.push(`${countOf(block.faults, "page read")} from the disk`);
  if (block.gc !== undefined) parts.push(`${blockSizeText(block.gc)} of pauses of the garbage collector`);
  if (parts.length === 0) return undefined;
  const last = parts.pop() ?? "";
  const list = parts.length === 0 ? last : `${parts.join(", ")} and ${last}`;
  const kind = block.cpu === undefined ? "" : block.cpu * 2 < block.size ? " Thus the block was mostly a wait, for example for swap or the disk." : " Thus the block was mostly work of the processor.";
  return `The block had ${list}.${kind}`;
}

/** This function gives the measures of the cause of a block (AL-180), with no field for a measure that the block lacks. */
export function blockCause(block: Pick<LoopBlock, "cpu" | "faults" | "gc">): Pick<LoopBlock, "cpu" | "faults" | "gc"> {
  return {
    ...(block.cpu === undefined ? {} : { cpu: block.cpu }),
    ...(block.faults === undefined ? {} : { faults: block.faults }),
    ...(block.gc === undefined ? {} : { gc: block.gc }),
  };
}

/**
 * The fill of one family of a store of the runtime (AL-86), as the fire zones of the store of shapes. A store fills after each
 * start. A family with no entry at the end of its window is a condition.
 */
export interface StoreFill {
  /** The id of the store, as `shapes`. */
  readonly store: string;
  /** The family of the entries, as `fire`. */
  readonly family: string;
  /** The count of the entries of the family at the time of the snapshot. */
  readonly entries: number;
  /** The start of the instance that fills the store. */
  readonly since: Instant;
  /** The time after the start in which the family gets its first entry. */
  readonly within: Duration;
  /** The sources that feed the store. A person who watches one of them gets the report. */
  readonly sources: readonly SourceId[];
}

/**
 * The fill of a store with a bound (AL-145). At the bound, the store keeps out the entries of low priority. They wait
 * outside until the store has space again.
 */
export interface StoreBound {
  /** The id of the store, as `state`. */
  readonly store: string;
  /** The family of the entries, as `reports`. */
  readonly family: string;
  /** The count of the entries of the family at the time of the snapshot. */
  readonly entries: number;
  /** The bound of the count of the entries. */
  readonly limit: number;
  /** The count of the entries that wait outside the store at the time of the snapshot. */
  readonly waiting: number;
  /** The sources of the entries that wait. A person who watches one of them gets the report. */
  readonly sources: readonly SourceId[];
}

/** This function tells if a store is at its bound: it has `limit` entries or more, or an entry waits outside it. */
export function atBound(bound: StoreBound): boolean {
  return bound.entries >= bound.limit || bound.waiting > 0;
}

/**
 * The routes of the last delivery step, with their limit (AL-154). A route is one live incident for one person. The heap
 * and the peak memory of a start grow with the count of the routes. Over the limit, a start can fill its heap.
 */
export interface RouteLoad {
  /** The count of the routes of the last delivery step. */
  readonly routes: number;
  /** The count of the routes at which the line opens. */
  readonly limit: number;
}

/** The store and the family of the routes in the line `system.store.routes` (AL-154). */
export const ROUTE_STORE = "delivery";
export const ROUTE_FAMILY = "routes";

/** The time after a start in which each family of a store gets its first entry (AL-86). */
export const STORE_FILL_WINDOW: Duration = 60 * 60 * 1000;

/** This function gives the time when a family with no entry becomes a condition: the end of its window after the start. */
export function storeEmptyAt(fill: StoreFill): Instant {
  return fill.since + fill.within;
}

/**
 * This function gives the size of a step in a text: whole hours, whole minutes, or else whole seconds. A step of
 * 3600000 ms is `1 h`, a step of 600000 ms is `10 min`, and a step of 90000 ms is `90 s`.
 */
export function stepSizeText(size: Duration): string {
  const ms = Math.abs(size);
  if (ms >= 3_600_000 && ms % 3_600_000 === 0) return `${String(ms / 3_600_000)} h`;
  if (ms >= 60_000 && ms % 60_000 === 0) return `${String(ms / 60_000)} min`;
  return `${String(Math.round(ms / 1000))} s`;
}

/** An open line of reports. The fold keeps it until the condition ends. */
export interface SystemLine {
  /** The key of the last report of the line. The next report references it. */
  readonly key: string;
  /** The canonical JSON of the facts of the last report. Only a change of the facts gives an update. */
  readonly facts: string;
  readonly kind: Kind;
  readonly areas: readonly Area[];
  readonly about: readonly Subject[];
  /** The persons of a private line (AL-81). Its cancel goes to the same persons. */
  readonly addresses?: readonly PersonId[];
}

/** The state of the fold. It is data, so the runtime can keep it in its log. */
export interface SystemLines {
  /** The count of the reports of the fold. Each key has it, so each key is new. */
  readonly count: number;
  /** The open lines, by the name of the condition. */
  readonly open: Readonly<Record<string, SystemLine>>;
}

/** The state of the fold before the first snapshot. */
export const NO_SYSTEM_LINES: SystemLines = { count: 0, open: {} };

/** A place and a kind with a live watch or warning. */
export interface Threat {
  readonly place: PlaceId;
  /** The taxonomy code of the incident. */
  readonly kind: string;
}

/** One drill of one copy in a snapshot. */
export interface DrillSnapshot {
  /** The id of the copy that starts the drill. */
  readonly copy: string;
  readonly drill: DrillConfig;
  /** The last run of the drill in the copy. A drill that is due has a run that starts at the time of the snapshot. */
  readonly run?: DrillRun;
  /**
   * This value tells that the drill has no next start: `nextDrillAt` gives `undefined`. Such a drill is a condition, a
   * failure with the reason `no-start`. Thus the path of the life-safety warnings does not lose its test with no report.
   */
  readonly noStart?: boolean;
  /**
   * The start that the drill missed (`missedDrillAt`). Such a drill is a condition, a failure with the reason `missed`.
   * The next run ends it.
   */
  readonly missed?: Instant;
}

/** One missed start of a drill that a copy told (`drillMissesTold`). */
export interface DrillMissTold {
  readonly drill: string;
  /** The start that the drill missed. */
  readonly due: Instant;
  /** The copy that starts the drill. A watch of a drill with no list of copies names none. */
  readonly copy?: string;
  /** The teller: the copy that starts the drill (`copy`), or the watch of another copy (`watch`). */
  readonly by: "copy" | "watch";
}

/**
 * This function gives the missed starts of the drills that each copy told, from the reports of the merge state. A watch that
 * cannot read a copy (`no-read`) tells of no missed start. A report of an older build has no due start, thus it counts for nothing.
 */
export function drillMissesTold(reports: readonly Report[]): DrillMissTold[] {
  return reports.flatMap((report): DrillMissTold[] => {
    if (report.source !== SYSTEM_SOURCE || report.op === "cancel" || report.kind.code !== `${DRILL_KIND}.failed`) return [];
    const [why] = report.parameters["why"] ?? [];
    const [drill] = report.parameters["drill"] ?? [];
    const [copy] = report.parameters["copy"] ?? [];
    const due = Number(report.parameters["due"]?.[0] ?? Number.NaN);
    if (drill === undefined || !Number.isFinite(due) || (why !== "missed" && why !== "unseen")) return [];
    return [{ drill, due, by: why === "missed" ? "copy" : "watch", ...(copy === undefined ? {} : { copy }) }];
  });
}

/** One snapshot of the system. */
export interface SystemSnapshot {
  /** The descriptors of the sources. The reports take their titles. */
  readonly sources: readonly SourceDescriptor[];
  readonly health: readonly SourceHealth[];
  readonly coverage: readonly Coverage[];
  /**
   * This value tells if the gaps of a place are in groups (AL-241). With `true`, the short coverages of a place that are
   * not life-safety and have one grade are one line, `coverage/<place>/grade:<severity>`. Thus a new source adds no
   * line for each of its kinds. With no value, each kind has its own line.
   * The gaps of the kinds of danger to life have groups of their own. Each place, grade and start of a loss has one line. The
   * gaps of the configuration have one line. Such a kind with no source during a threat keeps its own line. A snapshot with
   * no `losses` has one line for each such kind.
   * In each mode, a new line continues an open line of the other mode with the same kind, so the change sends no new alert.
   */
  readonly coverageGroups?: boolean;
  /** The places and the kinds with a live watch or warning. The function `threats` gives them. */
  readonly threats: readonly Threat[];
  /**
   * The starts of the losses of the coverage (`coverageLosses`). With this list, a loss with no threat has a hold time
   * before it is severe. A loss with no entry starts at the time of its first snapshot. With no list, a loss has no hold time.
   */
  readonly losses?: readonly CoverageLoss[];
  /**
   * The times from which no source that is up covers a kind (`coverageStops`). The list changes the kinds of
   * danger to life. A kind can lose its last source after its line told of a smaller gap. After the hold time, it then has
   * a new line and a new message, also when the person acknowledged the first line.
   */
  readonly stops?: readonly CoverageLoss[];
  /** The hold time of a loss with no threat. The default is `DEFAULT_COVERAGE_HOLD`. At 0, each loss is severe at once. */
  readonly coverageHold?: Duration;
  /**
   * The rules of the hold times of the notices of the system (`DEFAULT_SYSTEM_HOLDS`). In its hold time, a condition is `minor`,
   * thus it goes to the digest. A loss of the coverage that leaves a source up gets the hold time of its rule. A loss of the last
   * source keeps the time `coverageHold`. With no rules, no other condition has a hold time.
   */
  readonly holds?: readonly SystemHold[];
  /**
   * The starts of the down times of the sources (`downSince`). The hold time of a down source starts there. Without an entry,
   * it starts at the last change of the state of the source.
   */
  readonly down?: ReadonlyMap<SourceId, Instant>;
  /** The sources that can cover each kind at each place, up or down. With them, a source gets no message when a loss of its kinds told its fault. */
  readonly candidates?: readonly CoverageCandidates[];
  /** The lateness of the sources that carry the reports of other sources. Each `late` entry is a condition. */
  readonly lateness?: readonly Lateness[];
  /**
   * The quotas of the channels. Each stage that `quotaStages` gives is a condition. With no quotas, each
   * open line of a quota stays open: a failed read of a count ends no line.
   */
  readonly quotas?: readonly ChannelQuota[];
  /**
   * The balances of the provider accounts. Each stage that `balanceStages` gives is a condition. With no
   * balances, each open line of a balance stays open. Only one copy reports the stages `low` and `empty` (`reportsShared`).
   */
  readonly balances?: readonly ProviderBalance[];
  /**
   * The watches of the use of the hard limits of the provider accounts (AL-111). Each stage that `useStages` gives is a
   * condition. With no list, each open line of a use stays open. Only one copy reports the stage `level` (`reportsShared`).
   */
  readonly uses?: readonly LimitUse[];
  /**
   * The watch of the joint down time of the copies (AL-148). Each stage that `jointStages` gives is a condition. The value
   * `null` tells that this copy has no watch: each open line of the joint down time ends. With no field, each open line
   * stays open. Only one copy reports the stage `over` (`reportsShared`).
   */
  readonly joint?: JointDown | null;
  /**
   * The drift checks of the host of this copy (AL-139). Each stage that `driftStages` gives is a condition. The value
   * `null` tells that this copy has no drift check: each open line of a drift ends. With no field, each open line stays
   * open. Each stage is a fact of this copy, because each copy has its own checks.
   */
  readonly drift?: readonly DriftCheck[] | null;
  /** The id of this copy. With the watches of the other copies, it chooses the copy that reports the facts of a shared account. */
  readonly copy?: string;
  /**
   * The watches of the other copies of the system. Each stage that `copyStages` gives is a condition. With no copies,
   * each open line of a copy stays open.
   */
  readonly copies?: readonly CopyWatch[];
  /** The steps of the wall clock. The latest step in `CLOCK_STEP_WINDOW` before the time of the snapshot is a condition. */
  readonly steps?: readonly ClockStep[];
  /** The recoveries of the log. The latest recovery in `LOG_RECOVERY_WINDOW` before the time of the snapshot is a condition. */
  readonly recoveries?: readonly LogRecovery[];
  /**
   * The last integrity check of the log of this copy, when it failed (AL-223). A failed check is a condition. The value
   * `null` tells that the last check did not fail: the open line ends. With no field, the open line stays open.
   */
  readonly integrity?: LogIntegrity | null;
  /**
   * The memory watch of the host of this copy (AL-285). The low memory and a recent stop for lack of memory are conditions.
   * The value `null` tells that this copy has no watch: each open line of the memory ends. With no field, each open line
   * stays open. Each condition is a fact of this copy.
   */
  readonly memory?: MemoryWatch | null;
  /** The blocks of the event loop of this copy (AL-88). The blocks in `LOOP_BLOCK_WINDOW` before the time of the snapshot are one condition. */
  readonly blocks?: readonly LoopBlock[];
  /**
   * The gaps of the own fetch rounds of this copy (AL-236). With `steps` and `blocks`, they give the dark spans of this copy
   * (`darkSpans`). The spans in `DARK_WINDOW` before the time of the snapshot are one condition.
   */
  readonly gaps?: readonly FetchGap[];
  /** The poll period of this copy (`pollPeriod`). With no period, the open line of the dark spans stays open. */
  readonly period?: Duration;
  /**
   * The fills of the families of the stores (AL-86). A family with no entry at `storeEmptyAt` is a condition. An open line
   * stays a condition while its family has no entry, also after a restart. With no list, each open line of a store stays open.
   */
  readonly stores?: readonly StoreFill[];
  /**
   * The stores with a bound (AL-145). A store at its bound (`atBound`) is a condition. With no list, each open line of a
   * bound stays open.
   */
  readonly bounds?: readonly StoreBound[];
  /**
   * The routes of the last delivery step (AL-154). A count at the limit or more is a condition. The copies count the routes
   * from the same log, thus only one copy reports it (`reportsShared`). With no field, an open line of the routes stays open.
   */
  readonly routes?: RouteLoad;
  /**
   * The drills of the copy. A run that waits for its acknowledgment is a condition, and a failed last run is a condition.
   * With no drills, each open line of a drill stays open.
   */
  readonly drills?: readonly DrillSnapshot[];
  /**
   * The drills that other copies start, in the watch of this copy (AL-43). The watch reads `copies`. A start that the
   * watch did not see is a condition (`watchedDrillMiss`). With no watches, each open line of a watch stays open.
   */
  readonly drillWatches?: readonly DrillWatch[];
  /**
   * The missed starts of drills that a copy told already (`drillMissesTold`). A stopped copy and the watch of another copy
   * see the same missed start. The first one tells it, and the other one opens no line for it.
   */
  readonly drillsTold?: readonly DrillMissTold[];
  /**
   * The exhausted escalations of the real warnings (`exhaustions`, AL-21). Each one is a condition, for the people who
   * watch the person. Only one copy reports them (`reportsShared`). With no list, each open line of an exhaustion stays open.
   */
  readonly exhausted?: readonly Exhaustion[];
  /**
   * The persons with a hold of the send limit in its window (`heldPersons`, AL-81). Each one is a private condition for
   * that person. Only one copy reports them (`reportsShared`). With no list, each open line of a hold stays open.
   */
  readonly held?: readonly HeldPerson[];
  /**
   * The channels of this copy, with their runs of failed calls (AL-65). A run that `runOpens` under the policy is a
   * condition. An open line stays a condition until a good call at or after its onset, also with no run. With no list,
   * each open line of a channel stays open.
   */
  readonly channels?: readonly ChannelSnapshot[];
  /** The policy of a down channel. Each absent field has its value of `DEFAULT_CHANNEL_DOWN`. */
  readonly channelDown?: ChannelDownConfig;
  /**
   * The conditions of the observe mode of the new sources (`observeConditions`, AL-73). With no list, each open line
   * of the observe mode stays open.
   */
  readonly observing?: readonly ObserveCondition[];
  /** The policy of the end of the line of a down source (AL-75). Each absent field has its value of `DEFAULT_SOURCE_CLEAR`. */
  readonly sourceClear?: SourceClearConfig;
  /**
   * The functions of the alert chain, from the open incidents of their parts (AL-90). A function that stops is a condition,
   * and a function with a new single point of failure is a condition. With no list, each open line of a function stays open.
   */
  readonly redundancy?: readonly RedundancyState[];
  /**
   * The stale moving places of this copy (AL-40). Each one is a private condition for the persons of the place. With no
   * list, each open line of a moving place stays open.
   */
  readonly stale?: readonly StalePlace[];
  /**
   * The open status messages of the persons (`statusStep`). Each one is a private condition for its person, and its first
   * report has the text. With no list, each open line of a status stays open.
   */
  readonly statuses?: readonly StatusNotice[];
}

/**
 * A moving place with no fresh fix on this copy (AL-40). It holds the label of the place and no position. The runtime
 * gives it only for a place that took a fix on this copy. Thus a copy that takes no fixes tells nothing.
 */
export interface StalePlace {
  readonly place: PlaceId;
  /** The label of the place, for the text of the report. */
  readonly label: string;
  /** The persons who watch the place. Only they get the report. */
  readonly persons: readonly PersonId[];
}

/** The result of one step of the fold. */
export interface SystemStep {
  readonly lines: SystemLines;
  /** The new reports, in the order of the names of their conditions. */
  readonly reports: readonly Report[];
  /** The observation of each new report. The log keeps them, as it keeps the observations of the sources. */
  readonly observations: readonly Observation[];
  /** The earliest end of a hold time of an open line (`SystemSnapshot.holds`). At this time, the line goes to the phone. */
  readonly holdAt?: Instant;
}

/**
 * This function gives the places and the kinds with a live threat. A threat is an incident with the
 * status `actual`, a stage in `THREAT_STAGES` or no stage, and an area that covers a watched place.
 */
export function threats(incidents: readonly Incident[], places: readonly WatchedPlace[]): Threat[] {
  return incidents.flatMap((incident) => {
    const stage = incident.kind.significance;
    if (isPrivate(incident) || !incident.live || incident.status !== "actual" || (stage !== undefined && !THREAT_STAGES.includes(stage))) return [];
    return matchPlaces(incident, places).map((match) => ({ place: match.place, kind: incident.kind.code }));
  });
}

/**
 * This function gives the stages that a quota reached, in the order of `QUOTA_STAGES`. Each later stage
 * holds the earlier stages. Thus each stage is one line, and the line of the entry into the reserve is
 * one alert in a window.
 */
export function quotaStages(quota: ChannelQuota): QuotaStage[] {
  const left = quota.limit - quota.used;
  const spent = quota.blockedUntil !== undefined || left <= 0;
  const reached: Readonly<Record<QuotaStage, boolean>> = { low: spent || left <= 2 * quota.reserve, reserve: spent || left <= quota.reserve, spent };
  return QUOTA_STAGES.filter((stage) => reached[stage]);
}

/**
 * This function gives the stages of a balance at the time `at`, in the order of `BALANCE_STAGES`.
 *
 * - `low` and `empty` come from the last read that passed, also when the read is old.
 * - `unread` starts at `balanceUnreadAt`. A read that passes ends it.
 */
export function balanceStages(balance: ProviderBalance, at: Instant): BalanceStage[] {
  const read = balance.read;
  const empty = read !== undefined && read.balance <= 0;
  const reached: Readonly<Record<BalanceStage, boolean>> = {
    low: balanceFloorsBelow(balance).length > 0,
    empty,
    unread: at >= balanceUnreadAt(balance),
  };
  return BALANCE_STAGES.filter((stage) => reached[stage]);
}

/** This function gives the time when a balance reaches `unread`: the maximum age after the last read, or after the start with no read. */
export function balanceUnreadAt(balance: ProviderBalance): Instant {
  return (balance.read?.at ?? balance.since) + balance.maxAge;
}

/**
 * This function gives the floors that the last read of a balance is below, from the highest to the lowest, each one time.
 * At 0 or less, the balance is below each floor. With no read, the list is empty.
 */
export function balanceFloorsBelow(balance: ProviderBalance): number[] {
  const read = balance.read;
  if (read === undefined) return [];
  return [...new Set(balance.floors)].filter((floor) => read.balance <= 0 || read.balance < floor).sort((a, b) => b - a);
}

/**
 * This function gives the stages of the use of a hard limit at the time `at`, in the order of `USE_STAGES`.
 *
 * - `level` comes from the last read that passed, also when the read is old. A read with no level gives no stage `level`.
 * - `unread` starts at `useUnreadAt`. A read that passes ends it.
 * - `token` starts at `useTokenNoticeAt`. A read with a later end of the token ends it.
 */
export function useStages(use: LimitUse, at: Instant): UseStage[] {
  const notice = useTokenNoticeAt(use);
  const reached: Readonly<Record<UseStage, boolean>> = { level: useLevelsReached(use).length > 0, unread: at >= useUnreadAt(use), token: notice !== undefined && at >= notice };
  return USE_STAGES.filter((stage) => reached[stage]);
}

/** This function gives the time of the stage `unread` of a use: the maximum age after the last read. With no read, the age counts from the start. */
export function useUnreadAt(use: LimitUse): Instant {
  return (use.read?.at ?? use.since) + use.maxAge;
}

/**
 * This function gives the time of the stage `token` of a use: `USE_TOKEN_NOTICE` before the end of the token of the last
 * read (AL-231). A read with no end of its token gives `undefined`.
 */
export function useTokenNoticeAt(use: LimitUse): Instant | undefined {
  const ends = use.read?.token?.ends;
  return ends === undefined ? undefined : ends - USE_TOKEN_NOTICE;
}

/**
 * This function gives the levels of the watch that the last read reached, from the lowest to the highest, each one time.
 * A level is reached when it is the level of the read or lower. With no read, or a read with no level, the list is empty.
 */
export function useLevelsReached(use: LimitUse): number[] {
  const level = use.read?.level;
  if (level === undefined) return [];
  return [...new Set(use.levels)].filter((one) => one <= level).sort((a, b) => a - b);
}

/**
 * This function gives the stages of the joint down time of the copies at the time `at`, in the order of `JOINT_STAGES` (AL-148).
 *
 * - `over` comes from the last read that passed, also when the read is old. The down time must be longer than the limit.
 * - `unread` starts at `jointUnreadAt`. A read that passes ends it.
 */
export function jointStages(joint: JointDown, at: Instant): JointStage[] {
  const reached: Readonly<Record<JointStage, boolean>> = { over: joint.read !== undefined && joint.read.down > joint.limit, unread: at >= jointUnreadAt(joint) };
  return JOINT_STAGES.filter((stage) => reached[stage]);
}

/** This function gives the time of the stage `unread` of the joint down time: the maximum age after the last read. With no read, the age counts from the start. */
export function jointUnreadAt(joint: JointDown): Instant {
  return (joint.read?.at ?? joint.since) + joint.maxAge;
}

/**
 * This function gives the stages of the drift check of a copy host at the time `at`, in the order of `DRIFT_STAGES` (AL-139).
 *
 * - `changed` comes from the last read that passed, also when the read is old. The read must count one change or more.
 * - `unread` starts at `driftUnreadAt`. A read that passes ends it.
 */
export function driftStages(check: DriftCheck, at: Instant): DriftStage[] {
  const reached: Readonly<Record<DriftStage, boolean>> = { changed: check.read !== undefined && check.read.changes > 0, unread: at >= driftUnreadAt(check) };
  return DRIFT_STAGES.filter((stage) => reached[stage]);
}

/** This function gives the time of the stage `unread` of a drift check: the maximum age after the last read. With no read, the age counts from the start. */
export function driftUnreadAt(check: DriftCheck): Instant {
  return (check.read?.at ?? check.since) + check.maxAge;
}

/**
 * This function gives the stages of another copy at the time `at`, in the order of `COPY_STAGES`.
 *
 * - `skew` and `config` come from the last read that passed, also when the read is old.
 * - `unread` starts at `copyUnreadAt`. A read that passes ends it.
 * - `unsteady` starts at `copyUnsteadyAt`. A steady read ends it.
 * - `dark` starts at `copyDarkAt`. A read that tells a new fetch round ends it. A failed read keeps it.
 * - `memory` starts at `copyMemoryAt`. A read at or above the floor ends it. A failed read keeps it.
 */
export function copyStages(watch: CopyWatch, at: Instant): CopyStage[] {
  const read = watch.read;
  const dark = copyDarkAt(watch);
  const memory = copyMemoryAt(watch);
  const reached: Readonly<Record<CopyStage, boolean>> = {
    skew: read !== undefined && Math.abs(read.skew) > watch.skewLimit,
    config: read !== undefined && !read.sameConfig,
    unread: at >= copyUnreadAt(watch),
    unsteady: watch.unsteadySince !== undefined && at >= watch.unsteadySince + COPY_STEADY_LIMIT,
    dark: dark !== undefined && at >= dark,
    memory: memory !== undefined && at >= memory,
  };
  return COPY_STAGES.filter((stage) => reached[stage]);
}

/** This function gives the time when a copy reaches `unread`: the maximum age after the last read, or after the start with no read. */
export function copyUnreadAt(watch: CopyWatch): Instant {
  return (watch.read?.at ?? watch.since) + watch.maxAge;
}

/**
 * This function gives the time when a copy reaches `dark` (AL-236): `DARK_ROUNDS` poll periods after its last own fetch
 * round. A copy that tells no round or no period gives `undefined`.
 */
export function copyDarkAt(watch: CopyWatch): Instant | undefined {
  return watch.fetched === undefined || watch.period === undefined ? undefined : watch.fetched + DARK_ROUNDS * watch.period;
}

/**
 * This function gives the time when a copy reaches `memory` (AL-312): `MEMORY_LOW_LIMIT` after the first read under the floor.
 * A copy with free memory at or above its floor, or with no floor, gives `undefined`.
 */
export function copyMemoryAt(watch: CopyWatch): Instant | undefined {
  return watch.memoryLowSince === undefined ? undefined : watch.memoryLowSince + MEMORY_LOW_LIMIT;
}

/** This function gives the time when a copy reaches `unsteady`, or `undefined` when the copy is steady or tells nothing. */
export function copyUnsteadyAt(watch: CopyWatch): Instant | undefined {
  return watch.unsteadySince === undefined ? undefined : watch.unsteadySince + COPY_STEADY_LIMIT;
}

/** The time with no read of another copy after which this copy also reports the facts of a shared account (AL-62). It is longer than a restart. */
export const SHARED_HANDOVER: Duration = 15 * 60_000;

/**
 * This function tells if this copy reports the facts of a shared account at the time `at` (AL-62). Each copy reads the
 * same account, thus each copy sees the same stages `low` and `empty` of a balance.
 *
 * - The copy with the smallest id of the copies that answer reports them. Thus the copies send one alert, not one alert each.
 * - Another copy answers until `SHARED_HANDOVER` after its last read that passed, or after the start of its watch.
 * - With no id of this copy, or with no watches of other copies, this copy reports them.
 */
export function reportsShared(copy: string | undefined, copies: readonly CopyWatch[] | undefined, at: Instant): boolean {
  const from = sharedHandoverAt(copy, copies);
  return from === undefined || from <= at;
}

/**
 * This function gives the time from which this copy reports the facts of a shared account. A copy with a smaller id
 * that answers before that time moves it. With no copy with a smaller id, it gives `undefined`.
 */
export function sharedHandoverAt(copy: string | undefined, copies: readonly CopyWatch[] | undefined): Instant | undefined {
  if (copy === undefined || copies === undefined) return undefined;
  const smaller = copies.filter((watch) => compareCodeUnits(watch.copy, copy) < 0);
  if (smaller.length === 0) return undefined;
  return Math.max(...smaller.map((watch) => (watch.read?.at ?? watch.since) + SHARED_HANDOVER));
}

/**
 * This function gives the latest item at `at` or before it, in `window` before `at`, or `undefined`. Of two items at
 * the same time, it gives the last in the list.
 */
export function latestIn<T extends { readonly at: Instant }>(items: readonly T[], at: Instant, window: Duration): T | undefined {
  let found: T | undefined;
  for (const item of items) if (item.at <= at && at - item.at < window && (found === undefined || item.at >= found.at)) found = item;
  return found;
}

/** This function gives the latest step at `at` or before it, in `CLOCK_STEP_WINDOW` before `at`, or `undefined`. */
export function recentStep(steps: readonly ClockStep[], at: Instant): ClockStep | undefined {
  return latestIn(steps, at, CLOCK_STEP_WINDOW);
}

/** This function gives the latest recovery of the log at `at` or before it, in `LOG_RECOVERY_WINDOW` before `at`, or `undefined`. */
export function recentRecovery(recoveries: readonly LogRecovery[], at: Instant): LogRecovery | undefined {
  return latestIn(recoveries, at, LOG_RECOVERY_WINDOW);
}

/**
 * This function gives the CAP severity and urgency of a gap of the coverage. The assessment policy
 * gives the level from them:
 *
 * - No independent source during a threat of the kind: `extreme` and `immediate`.
 * - Fewer independent sources than the policy needs: `severe` and `expected`.
 * - The same loss in its hold time (`held`), with no threat of the kind: `minor` and `future`. It reaches the digest at most.
 * - A count that the search did not prove: `moderate` and `expected`.
 */
export function gapGrade(entry: Coverage, threatened: boolean, held = false): { readonly severity: Severity; readonly urgency: Urgency } {
  if (entry.independent === 0 && threatened) return { severity: "extreme", urgency: "immediate" };
  if (entry.independent < entry.required && held && !threatened) return { severity: "minor", urgency: "future" };
  if (entry.independent < entry.required) return { severity: "severe", urgency: "expected" };
  return { severity: "moderate", urgency: "expected" };
}

/**
 * This function adds one snapshot to the fold at the time `at`. Each of these is a condition:
 *
 * - Each source in `DOWN_STATES`, each late expectation and each coverage that is short. The open line of a source that is
 *   up stays a condition for the clear time of the source (`sourceClearTime`).
 * - Each stage of a quota, each stage of a balance and each stage of another copy. Only one copy reports the stages
 *   `low` and `empty` of a balance (`reportsShared`). The stage `unread` is a fact of each copy.
 * - Each level that the use of a hard limit reached, and the stage `unread` of its watch. Only one copy reports a level (`reportsShared`).
 * - Each stage of the joint down time of the copies (AL-148). Only one copy reports `over` (`reportsShared`).
 * - Each stage of the drift check of the host of this copy (AL-139). Each stage is a fact of this copy.
 * - The latest step of the wall clock in `CLOCK_STEP_WINDOW` before `at`.
 * - The dark spans of this copy in `DARK_WINDOW` before `at` (AL-236): the gaps of its fetch rounds and the sleeps of its host.
 * - The latest recovery of the log in `LOG_RECOVERY_WINDOW` before `at`.
 * - Each run of a drill that waits for its acknowledgment, and each drill whose last run failed.
 * - Each start of a drill of another copy that the watch of this copy did not see (`watchedDrillMiss`).
 * - Each exhausted escalation of a real warning. Only one copy reports it (`reportsShared`).
 * - Each person with a hold of the send limit in its window. The report is private. Only one copy reports it (`reportsShared`).
 * - Each down channel of the copy: a run that opens a line, or an open line with no good call since its onset.
 * - Each open status message of a person (`statusStep`). The report is private.
 * - Each family of a store with no entry at the end of its window after the start, or with an open line and no entry.
 *
 * A loss of the coverage with no threat is `minor` in its hold time, and its line keeps the start of the loss. Thus a
 * restart does not start the hold time again.
 *
 * With the rules `holds`, each other condition also has a hold time (`systemHoldOf`). A source whose kind has a loud line of the
 * coverage gets no message of its own, because that line tells its fault.
 *
 * An open line with no condition in the snapshot ends with a cancel. Equal snapshots give no new report.
 */
export function systemReports(lines: SystemLines, snapshot: SystemSnapshot, at: Instant): SystemStep {
  const conditions = new Map<string, Condition>();
  const titles = new Map(snapshot.sources.map((source) => [source.id, source.title]));
  const context = new Set(snapshot.sources.filter(contextSource).map((source) => source.id));
  const descriptors = new Map(snapshot.sources.map((source) => [source.id, source]));
  const clear = sourceClearPolicy(snapshot.sourceClear);
  for (const health of snapshot.health) {
    const name = healthName(health.source);
    // A source that is up keeps its open line for its clear time, with the facts of the line. Thus a source that flaps
    // gives no cancel and no new alert (AL-75). On 2026-11-18, a source that failed 2 fetches of 4 gave one incident for each flap.
    const state = DOWN_STATES.includes(health.state) ? health.state : heldState(lines.open[name], health, at, sourceClearTime(clear, descriptors.get(health.source)));
    if (state === undefined) continue;
    // A source that is up again in its clear time is not down. Thus that time does not count in its hold time.
    const condition = healthCondition({ ...health, state }, titles.get(health.source) ?? health.source, context.has(health.source));
    conditions.set(name, state === health.state ? { ...condition, began: Math.min(snapshot.down?.get(health.source) ?? health.since, health.since) } : { ...condition, lasted: 0 });
  }
  for (const entry of snapshot.lateness ?? []) {
    if (entry.state === "late") conditions.set(lateName(entry.expectation), lateCondition(entry, titles));
  }
  const groups = new Map<string, GroupEntry[]>();
  const lossOf = lossReader(lines, snapshot, at);
  const lifeLine = lifeGroupLines(lines, snapshot, at);
  // The lines of a kind of danger to life that lost its last source. Such a line does not continue a line that a person knows.
  const apart = new Set<string>();
  for (const entry of snapshot.coverage) {
    if (!coverageShort(entry)) continue;
    const threatened = snapshot.threats.some((threat) => threat.place === entry.place && hasKind([entry.kind], threat.kind));
    const loss = lossOf(entry, threatened);
    const { severity } = gapGrade(entry, threatened, loss?.held);
    const life = hasKind(LIFE_SAFETY_KINDS, entry.kind);
    // With no list of the losses, a new loss looks as an old gap. Thus each kind of danger to life then has its own line.
    if (snapshot.coverageGroups !== true || (life && (snapshot.losses === undefined || severity === "extreme"))) {
      conditions.set(coverageName(entry.place, entry.kind), coverageCondition({ ...entry, threatened, loss }));
      continue;
    }
    const { name, stopped, fresh } = life ? lifeLine(entry, severity) : { name: coverageGroupName(entry.place, severity) };
    if (fresh === true) apart.add(name);
    groups.set(name, [...(groups.get(name) ?? []), { ...entry, threatened, loss, ...(stopped === undefined ? {} : { stopped }) }]);
  }
  for (const [name, entries] of groups) conditions.set(name, coverageGroupCondition(entries));
  for (const quota of snapshot.quotas ?? []) {
    for (const stage of quotaStages(quota)) conditions.set(quotaName(quota.channel, stage), quotaCondition(quota, stage));
  }
  // The stages low and empty are facts of the account, and one copy reports them. The stage unread is a fact of this copy.
  const shared = reportsShared(snapshot.copy, snapshot.copies, at);
  for (const balance of snapshot.balances ?? []) {
    for (const stage of balanceStages(balance, at)) {
      if (stage !== "unread" && !shared) continue;
      if (stage !== "low") conditions.set(balanceName(balance.provider, stage), balanceCondition(balance, stage, at));
      // Each floor that the balance is below is its own line. Thus each floor gives its own alert.
      else for (const floor of balanceFloorsBelow(balance)) conditions.set(balanceName(balance.provider, stage, floor), balanceCondition(balance, stage, at, floor));
    }
  }
  // A level is a fact of the account, and one copy reports it. The stage unread is a fact of this copy.
  // A use with no read keeps its open levels: after a restart, the first read comes later. Thus a restart sends nothing.
  const unreadUses = (snapshot.uses ?? []).filter((use) => use.read === undefined).map((use) => `${USE_LINE}${encodeURIComponent(use.id)}/level/`);
  for (const use of snapshot.uses ?? []) {
    for (const stage of useStages(use, at)) {
      if (stage === "token") continue;
      if (stage === "unread") conditions.set(useName(use.id, stage), useCondition(use, stage, at));
      // Each level that the share reached is its own line. Thus each level gives its own alert, and one time in a month.
      else if (shared && use.read !== undefined) {
        const month = use.read.month;
        for (const level of useLevelsReached(use)) conditions.set(useName(use.id, stage, { level, month }), useCondition(use, stage, at, level));
      }
    }
  }
  // The token of the reads is a fact of this copy: each copy has its own secret store. Limits with one token have one line (AL-231).
  const tokens = useTokens(snapshot.uses ?? []);
  for (const [key, found] of tokens) if (useStages(found.last, at).includes("token")) conditions.set(useTokenName(key), useTokenCondition(key, found.ends, found.uses));
  // After a restart, a use has no read before its first read. Then an open line of a token with no read stays open.
  const tokensUnread = (snapshot.uses ?? []).some((use) => use.read === undefined);
  // The joint down time is a fact of the shared check, and one copy reports it. The stage unread is a fact of this copy.
  const joint = snapshot.joint ?? undefined;
  if (joint !== undefined) {
    for (const stage of jointStages(joint, at)) if (stage === "unread" || shared) conditions.set(jointName(stage), jointCondition(joint, stage, at));
    // A watch with no read keeps its open line over. Thus after a restart, a failed first read sends no cancel and no new alert.
    const over = jointName("over");
    if (joint.read === undefined && shared && lines.open[over] !== undefined) conditions.set(over, jointCondition(joint, "over", at));
  }
  // Each copy has its own drift checks in its settings (copy.json). Thus each stage of a drift is a fact of this copy.
  for (const check of snapshot.drift ?? []) {
    for (const stage of driftStages(check, at)) conditions.set(driftName(check.name, stage), driftCondition(check, stage, at));
    // A check with no read keeps its open line changed. Thus after a restart, a failed first read sends no cancel and no new alert.
    const changed = driftName(check.name, "changed");
    const open = lines.open[changed];
    if (check.read === undefined && open !== undefined) conditions.set(changed, driftCondition(check, "changed", at, open));
  }
  for (const watch of snapshot.copies ?? []) {
    for (const stage of copyStages(watch, at)) conditions.set(copyName(watch.copy, stage), copyCondition(watch, stage, at));
    // A copy that starts again and again answers in each try, and it stops after each try. Thus an open line of the copy
    // ends only at a steady read (AL-108). On 2026-11-21, a copy made 125 starts, and its line unread opened at each stop.
    // An open line unsteady also stays open over a restart of this copy, until the first steady read.
    const steadyRead = watch.read !== undefined && watch.unsteadySince === undefined;
    for (const stage of ["unread", "unsteady"] as const) {
      const name = copyName(watch.copy, stage);
      const held = stage === "unread" ? watch.unsteadySince !== undefined : !steadyRead;
      if (held && !conditions.has(name) && lines.open[name] !== undefined) conditions.set(name, copyCondition(watch, stage, at));
    }
  }
  const step = recentStep(snapshot.steps ?? [], at);
  if (step !== undefined) conditions.set(CLOCK_LINE, clockCondition(step));
  const recovery = recentRecovery(snapshot.recoveries ?? [], at);
  if (recovery !== undefined) conditions.set(LOG_LINE, logCondition(recovery));
  if (snapshot.integrity !== undefined && snapshot.integrity !== null) conditions.set(INTEGRITY_LINE, integrityCondition(snapshot.integrity));
  // The memory of the host is a fact of this copy (AL-285). A watch with no read keeps its open lines: after a restart, the
  // first read comes later, and the list of stops starts empty. Thus a restart sends no cancel and no new alert.
  const memory = snapshot.memory ?? undefined;
  if (memory !== undefined) {
    // An open line keeps its start while the memory stays low, also across a restart with a new span.
    const lowOpen = lines.open[MEMORY_LOW_LINE];
    const kept = lowOpen === undefined ? undefined : (openSince(lowOpen) ?? at);
    const low = memoryLowAt(memory);
    if (memory.lowSince !== undefined && low !== undefined && (kept !== undefined || at >= low)) conditions.set(MEMORY_LOW_LINE, memoryLowCondition(memory, snapshot.copy, kept ?? memory.lowSince));
    else if (memory.read === undefined && kept !== undefined) conditions.set(MEMORY_LOW_LINE, memoryLowCondition(memory, snapshot.copy, kept));
    const kill = recentKill(memory, at) ?? openKill(lines.open[MEMORY_KILL_LINE], at);
    if (kill !== undefined) conditions.set(MEMORY_KILL_LINE, memoryKillCondition(kill, snapshot.copy));
  }
  const blocks = recentBlocks(snapshot.blocks ?? [], at);
  if (blocks.length > 0) conditions.set(LOOP_LINE, loopCondition(blocks, snapshot.copy, lineClass(lines.open[LOOP_LINE])));
  // The dark spans come from the own records of this copy, not from the merged receipts (AL-236). Imports can fill the receipts.
  const dark = darkSpans({ gaps: snapshot.gaps ?? [], steps: snapshot.steps ?? [], blocks: snapshot.blocks ?? [], period: snapshot.period }, at);
  if (dark.length > 0) conditions.set(DARK_LINE, darkCondition(dark, snapshot.copy));
  for (const entry of snapshot.drills ?? []) {
    const { copy, drill, run } = entry;
    if (entry.noStart === true) conditions.set(`${drillLine(copy, drill.id)}/no-start`, drillNoStartCondition(copy, drill));
    if (run === undefined || run.drill !== drill.id) continue;
    const { missed } = entry;
    const missedName = `${drillLine(copy, drill.id)}/missed`;
    // The watch of another copy told of a start after the last run while the copy was stopped. Thus the person gets one notice, not two.
    const seen = (snapshot.drillsTold ?? []).some((told) => told.by === "watch" && told.drill === drill.id && told.due > run.at && (told.copy ?? copy) === copy);
    if (missed !== undefined && (!seen || lines.open[missedName] !== undefined)) conditions.set(missedName, drillMissedCondition(copy, drill, run, missed));
    const verdict = drillVerdict(drill, run, at);
    if (verdict.state === "pending") conditions.set(drillLine(copy, drill.id), drillRunCondition(copy, drill, run));
    else if (verdict.state === "failed") conditions.set(`${drillLine(copy, drill.id)}/failed`, drillFailedCondition(copy, drill, run, verdict.why));
  }
  // A copy that stops for the full window of a start tells nothing in that time. Thus each other copy tells of it.
  for (const watch of snapshot.drillWatches ?? []) {
    const name = drillWatchName(watch);
    const miss = watchedDrillMiss(watch, snapshot.copies ?? [], at, heldDue(lines.open[name]));
    if (miss === undefined) continue;
    // The copy came back before the grace of the watch, and it told of its missed start.
    const seen = (snapshot.drillsTold ?? []).some((told) => told.by === "copy" && told.drill === watch.drill.id && told.due >= miss.due && (watch.copy === undefined || told.copy === watch.copy));
    if (!seen || lines.open[name] !== undefined) conditions.set(name, drillWatchCondition(watch, miss));
  }
  // The two copies see the same exhaustion in the shared log. Thus one copy reports it, as with a shared balance.
  if (shared) for (const entry of snapshot.exhausted ?? []) conditions.set(exhaustionName(entry), exhaustionCondition(entry));
  // Each copy counts the deliveries of all the copies, thus each copy holds the same burst. One copy tells each person (AL-81).
  if (shared) for (const entry of snapshot.held ?? []) conditions.set(heldName(entry), heldCondition(entry));
  // Each copy reports its own down channels, because each copy has its own network path to the provider.
  const policy = channelDownPolicy(snapshot.channelDown);
  for (const entry of snapshot.channels ?? []) {
    const name = channelName(entry.copy, entry.channel);
    const condition = channelCondition(entry, lines.open[name], policy);
    if (condition !== undefined) conditions.set(name, condition);
  }
  for (const entry of snapshot.observing ?? []) conditions.set(observeName(entry), observeCondition(entry, titles.get(entry.source) ?? entry.source, context.has(entry.source)));
  // A restart gives a new start. Thus an open line of a family with no entry stays open, and it gives no new alert.
  for (const fill of snapshot.stores ?? []) {
    const name = storeName(fill);
    if (fill.entries === 0 && (at >= storeEmptyAt(fill) || lines.open[name] !== undefined)) conditions.set(name, storeCondition(fill, titles));
  }
  for (const bound of snapshot.bounds ?? []) if (atBound(bound)) conditions.set(boundName(bound), boundCondition(bound, titles));
  if (shared && snapshot.routes !== undefined && snapshot.routes.routes >= snapshot.routes.limit) conditions.set(ROUTES_LINE, routesCondition(snapshot.routes));
  for (const state of snapshot.redundancy ?? []) {
    const stage = redundancyStage(state);
    if (stage !== undefined) conditions.set(redundancyName(state.function.id, stage), redundancyCondition(state, stage));
  }
  // A stale moving place is a fact of this copy: only this copy takes the fixes of the phone. A place with no person tells nobody.
  for (const entry of snapshot.stale ?? []) if (entry.persons.length > 0) conditions.set(placeName(snapshot.copy, entry.place), staleCondition(entry, snapshot.copy));
  for (const notice of snapshot.statuses ?? []) conditions.set(statusName(notice), statusCondition(notice));
  const names = [...new Set([...Object.keys(lines.open), ...conditions.keys()])].sort(compareCodeUnits);
  // A new coverage line continues an open coverage line of the other mode with the same kind (AL-241).
  const moves = coverageMoves(lines, conditions, apart);
  const moved = new Set(moves.values());
  const explained = explainedSources(conditions, snapshot);
  const holdEnds: Instant[] = [];
  let count = lines.count;
  const open = new Map(Object.entries(lines.open));
  const reports: Report[] = [];
  const observations: Observation[] = [];
  for (const name of names) {
    if (moved.has(name)) continue;
    const from = moves.get(name);
    const line = lines.open[from ?? name];
    const found = conditions.get(name);
    const waiting = found === undefined ? undefined : systemHoldStep(found, line, snapshot.holds, explained.has(name), at);
    if (waiting?.end !== undefined) holdEnds.push(waiting.end);
    const condition = waiting?.condition;
    if (condition === undefined && snapshot.quotas === undefined && name.startsWith(QUOTA_LINE)) continue;
    if (condition === undefined && snapshot.balances === undefined && name.startsWith(BALANCE_LINE)) continue;
    if (condition === undefined && snapshot.uses === undefined && name.startsWith(USE_LINE)) continue;
    if (condition === undefined && snapshot.joint === undefined && name.startsWith(JOINT_LINE)) continue;
    if (condition === undefined && snapshot.integrity === undefined && name === INTEGRITY_LINE) continue;
    if (condition === undefined && snapshot.memory === undefined && name.startsWith(MEMORY_LINE)) continue;
    if (condition === undefined && snapshot.period === undefined && name === DARK_LINE) continue;
    if (condition === undefined && snapshot.drift === undefined && name.startsWith(DRIFT_LINE)) continue;
    if (condition === undefined && unreadUses.some((prefix) => name.startsWith(prefix))) continue;
    if (condition === undefined && name.startsWith(USE_TOKEN_LINE) && (snapshot.uses === undefined || (tokensUnread && ![...tokens.keys()].some((key) => useTokenName(key) === name)))) continue;
    if (condition === undefined && snapshot.copies === undefined && name.startsWith(COPY_LINE)) continue;
    if (condition === undefined && snapshot.drills === undefined && name.startsWith(DRILL_LINE)) continue;
    if (condition === undefined && snapshot.drillWatches === undefined && name.startsWith(DRILL_WATCH_LINE)) continue;
    if (condition === undefined && snapshot.exhausted === undefined && name.startsWith(EXHAUSTION_LINE)) continue;
    if (condition === undefined && snapshot.held === undefined && name.startsWith(HELD_LINE)) continue;
    if (condition === undefined && snapshot.channels === undefined && name.startsWith(CHANNEL_LINE)) continue;
    if (condition === undefined && snapshot.observing === undefined && name.startsWith(OBSERVE_LINE)) continue;
    if (condition === undefined && snapshot.stores === undefined && name.startsWith(STORE_LINE)) continue;
    if (condition === undefined && snapshot.bounds === undefined && name.startsWith(BOUND_LINE)) continue;
    // Only the copy that reports the shared facts ends the line of the routes. Thus the other copy does not end it at each pass.
    if (condition === undefined && (snapshot.routes === undefined || !shared) && name === ROUTES_LINE) continue;
    if (condition === undefined && snapshot.redundancy === undefined && name.startsWith(REDUNDANCY_LINE)) continue;
    if (condition === undefined && snapshot.statuses === undefined && name.startsWith(STATUS_LINE)) continue;
    // A copy ends only its own lines of the stale places. Each other copy watches the fixes of its own phones.
    if (condition === undefined && name.startsWith(PLACE_LINE) && (snapshot.stale === undefined || !name.startsWith(placePrefix(snapshot.copy)))) continue;
    const draft = condition === undefined ? (line === undefined ? undefined : cancelOf(line)) : condition;
    if (draft === undefined) continue;
    const facts = canonicalJson(draft.facts, { form: "json" });
    if (from === undefined && line !== undefined && condition !== undefined && line.facts === facts) continue;
    const op: Operation = condition === undefined ? "cancel" : line === undefined ? "alert" : "update";
    count += 1;
    const key = `${name}#${count}`;
    const observation = observationOf(name, op, draft.facts, at);
    observations.push(observation);
    reports.push(reportOf(draft, { key, op, references: line === undefined ? [] : [line.key], at, observation: observation.id }));
    if (from !== undefined) open.delete(from);
    if (op === "cancel") open.delete(name);
    else open.set(name, { key, facts, kind: draft.kind, areas: draft.areas, about: draft.about, ...(draft.addresses === undefined ? {} : { addresses: draft.addresses }) });
  }
  const sorted = [...open.entries()].sort(([a], [b]) => compareCodeUnits(a, b));
  return { lines: { count, open: Object.fromEntries(sorted) }, reports, observations, ...(holdEnds.length === 0 ? {} : { holdAt: Math.min(...holdEnds) }) };
}

// The lines of the down sources whose fault a message of the coverage told. A loss of all the sources of a hazard is then one
// message, and not one more message for each source. A source counts only for a loss that it is a part of: it covers the kind at
// the place, and it stopped before the message went out. Thus a gap of the configuration and a loss of other sources hide nothing.
function explainedSources(conditions: ReadonlyMap<string, Condition>, snapshot: SystemSnapshot): ReadonlySet<string> {
  const { holds, down, candidates, losses = [], stops = [], coverageHold: hold = DEFAULT_COVERAGE_HOLD } = snapshot;
  const found = new Set<string>();
  if (holds === undefined || down === undefined || candidates === undefined) return found;
  // A kind of danger to life that loses its last source gets a new line with a new message. Each other kind stays in its line.
  const since = (first: readonly CoverageLoss[], last: readonly CoverageLoss[]): ReadonlyMap<string, Instant> => new Map([...last, ...first].map((loss) => [coverageName(loss.place, loss.kind), loss.since]));
  const lifeStarts = since(stops, losses);
  const otherStarts = since(losses, stops);
  const sources = new Map(candidates.map((entry) => [coverageName(entry.place, entry.kind), new Set(entry.sources)]));
  for (const [name, condition] of conditions) {
    if (!name.startsWith("coverage/") || !loudCoverage(condition)) continue;
    const life = name.includes("/life:");
    const starts = life ? lifeStarts : otherStarts;
    const { place } = condition.facts as { readonly place: PlaceId };
    const kinds = factsKinds(JSON.stringify(condition.facts)).map((kind) => coverageName(place, kind));
    for (const [source, stopped] of down) {
      const isPart = (kind: string): boolean => sources.get(kind)?.has(source) === true && stopped <= (starts.get(kind) ?? Number.NEGATIVE_INFINITY) + hold;
      // A new kind in a line that is not of danger to life is an update with no message. Thus each kind of it must be a loss of the source.
      if (life ? kinds.some(isPart) : kinds.every(isPart)) found.add(healthName(source));
    }
  }
  return found;
}

// True for a loss of the coverage after its own hold time or during a threat.
function loudCoverage(condition: Condition): boolean {
  return condition.severity === "severe" || condition.severity === "extreme";
}

/**
 * This function applies the rule of the hold time to a condition. In its hold time, the condition is `minor`, and its facts have
 * the start in the field `hold`. Thus a restart does not start the hold time again, and the end of the hold time is a change of
 * the facts. That change gives an update with the real grade.
 *
 * - A line that told its fault with its real grade stays told.
 * - A loud loss of the coverage had its own hold time (`lossReader`).
 * - `end` is the time at which the condition goes to the phone, when that time is known.
 */
function systemHoldStep(condition: Condition, line: SystemLine | undefined, holds: readonly SystemHold[] | undefined, explained: boolean, at: Instant): { readonly condition: Condition; readonly end?: Instant } {
  const hold = systemHoldOf(holds ?? [], condition.kind.code);
  if (hold === 0 || condition.severity === "minor" || condition.urgency === "past") return { condition };
  if (hasKind([COVERAGE_KIND], condition.kind.code) && loudCoverage(condition)) return { condition };
  const known = line === undefined ? undefined : (JSON.parse(line.facts) as { readonly hold?: unknown; readonly severity?: unknown });
  const stored = typeof known?.hold === "number" ? known.hold : undefined;
  if (hold !== "digest" && known !== undefined && stored === undefined && known.severity !== "minor") return { condition };
  const since = stored ?? Math.min(at, condition.began ?? condition.onset ?? at);
  // The start of a fault that comes and goes moves. The facts keep the first start, thus the movement gives no update.
  const from = condition.began ?? since;
  const end = hold === "digest" || condition.lasted !== undefined ? undefined : from + hold;
  if (!explained && (end === undefined ? hold !== "digest" && condition.lasted! >= hold : at >= end)) {
    // A condition with no new read can have the facts of its open line. Without the start, the facts change, and an update goes.
    const { hold: _, ...facts } = condition.facts;
    return { condition: { ...condition, facts } };
  }
  const held: Condition = { ...condition, severity: "minor", urgency: "future", facts: { ...condition.facts, hold: since }, parameters: { ...condition.parameters, [HOLD_PARAMETER]: [String(since)] } };
  return end === undefined || end <= at ? { condition: held } : { condition: held, end };
}

/**
 * This function adds the reports of the fold to the lines, in their order. It gives the lines that
 * `systemReports` gave with these reports. Thus the runtime rebuilds the lines from its log, and the
 * log holds no copy of the state. A report of another source changes nothing.
 *
 * The observation of each report gives the facts of its line. The function throws when an observation
 * is not in `observations`, because then the log is not complete.
 */
export function addSystemReports(lines: SystemLines, reports: readonly Report[], observations: readonly Observation[]): SystemLines {
  const bodies = new Map(observations.map((observation) => [observation.id, observation.body]));
  let count = lines.count;
  const open = new Map(Object.entries(lines.open));
  for (const report of reports) {
    if (report.source !== SYSTEM_SOURCE) continue;
    const mark = report.key.lastIndexOf("#");
    const name = report.key.slice(0, mark);
    const body = bodies.get(report.observation);
    if (mark < 0 || body === undefined) throw new Error(`The system report ${report.key} has no observation ${report.observation}.`);
    const { facts } = JSON.parse(body) as { readonly facts: Condition["facts"] };
    count = Math.max(count, Number(report.key.slice(mark + 1)));
    // An update under a new name moves its line (AL-241): the old name ends with no cancel.
    const before = report.op === "update" && open.get(name)?.key !== report.references[0] ? [...open].find(([, line]) => line.key === report.references[0])?.[0] : undefined;
    if (before !== undefined) open.delete(before);
    if (report.op === "cancel") open.delete(name);
    else open.set(name, { key: report.key, facts: canonicalJson(facts, { form: "json" }), kind: report.kind, areas: report.areas, about: report.about, ...(report.addresses === undefined ? {} : { addresses: report.addresses }) });
  }
  const sorted = [...open.entries()].sort(([a], [b]) => compareCodeUnits(a, b));
  return { count, open: Object.fromEntries(sorted) };
}

// The parts of a report that a condition gives. The fold adds the key, the references, the times and the observation.
interface Condition {
  readonly facts: Readonly<Record<string, unknown>>;
  readonly kind: Kind;
  readonly severity: Severity;
  readonly urgency: Urgency;
  readonly response: readonly ResponseType[];
  readonly onset?: Instant;
  /** The start of the fault for its hold time. Without it, the start is the onset, or the first report of the line. */
  readonly began?: Instant;
  /** The length of the fault for its hold time, when it is not the time since the start. */
  readonly lasted?: Duration;
  /** The time after which the report is not live. A channel that repeats a message stops its repeats at this time. */
  readonly expires?: Instant;
  readonly areas: readonly Area[];
  readonly about: readonly Subject[];
  /** The persons of a private condition (AL-81). Only they get its report. */
  readonly addresses?: readonly PersonId[];
  readonly headline: string;
  readonly description?: string;
  readonly instruction?: string;
  readonly parameters: Readonly<Record<string, readonly string[]>>;
}

const HEADLINES: Readonly<Record<string, string>> = {
  failing: "the fetches fail",
  silent: "the source gives no new data",
  changed: "the format of the source changed",
};

function healthName(source: SourceId): string {
  return `health/${encodeURIComponent(source)}`;
}

function lateName(expectation: string): string {
  return `late/${encodeURIComponent(expectation)}`;
}

// The start of the name of each line of a quota.
const QUOTA_LINE = "quota/";

function quotaName(channel: string, stage: QuotaStage): string {
  return `${QUOTA_LINE}${encodeURIComponent(channel)}/${stage}`;
}

// The start of the name of each line of a balance.
const BALANCE_LINE = "balance/";

function balanceName(provider: string, stage: BalanceStage, floor?: number): string {
  const name = `${BALANCE_LINE}${encodeURIComponent(provider)}/${stage}`;
  return floor === undefined ? name : `${name}/${String(floor)}`;
}

// The start of the name of each line of the joint down time of the copies (AL-148).
const JOINT_LINE = "joint/";

function jointName(stage: JointStage): string {
  return `${JOINT_LINE}${stage}`;
}

// The start of the name of each line of the drift check of a copy host (AL-139).
const DRIFT_LINE = "drift/";

function driftName(check: string, stage: DriftStage): string {
  return `${DRIFT_LINE}${encodeURIComponent(check)}/${stage}`;
}

// The start of the name of each line of the use of a hard limit (AL-111).
const USE_LINE = "use/";

// The name of a line of a use. A line `level` also has the level and the month. Thus a level of the next month is a new line.
function useName(id: string, stage: UseStage, level?: { readonly level: number; readonly month: string }): string {
  const name = `${USE_LINE}${encodeURIComponent(id)}/${stage}`;
  return level === undefined ? name : `${name}/${String(level.level)}/${level.month}`;
}

// The start of the name of each line of the token of the reads of a use (AL-231).
const USE_TOKEN_LINE = "use-token/";

function useTokenName(key: string): string {
  return `${USE_TOKEN_LINE}${encodeURIComponent(key)}`;
}

// The tokens of the last reads, by their key: the end from the newest read, the use of that read, and each use of the token.
function useTokens(uses: readonly LimitUse[]): Map<string, { readonly ends: Instant; readonly last: LimitUse; readonly uses: readonly LimitUse[] }> {
  const tokens = new Map<string, { readonly ends: Instant; readonly last: LimitUse; readonly uses: readonly LimitUse[] }>();
  for (const use of uses) {
    const token = use.read?.token;
    if (token === undefined) continue;
    const known = tokens.get(token.key);
    const all = [...(known?.uses ?? []), use];
    const newer = known === undefined || (use.read?.at ?? 0) > (known.last.read?.at ?? 0);
    tokens.set(token.key, newer ? { ends: token.ends, last: use, uses: all } : { ...known, uses: all });
  }
  return tokens;
}

// The start of the name of each line of a function of the alert chain (AL-90).
const REDUNDANCY_LINE = "redundancy/";

function redundancyName(part: string, stage: RedundancyStage): string {
  return `${REDUNDANCY_LINE}${encodeURIComponent(part)}/${stage}`;
}

/** This function gives the stage of a function of the alert chain, or `undefined` for a function with its full redundancy (AL-90). */
export function redundancyStage(state: Pick<RedundancyState, "works" | "points">): RedundancyStage | undefined {
  if (!state.works) return "stopped";
  return state.points.length > 0 ? "single" : undefined;
}

// The start of the name of each line of another copy.
const COPY_LINE = "copy/";

function copyName(copy: string, stage: CopyStage): string {
  return `${COPY_LINE}${encodeURIComponent(copy)}/${stage}`;
}

// The start of the name of each line of a drill. The id of the copy is in the name, because each copy starts its own runs.
const DRILL_LINE = "drill/";

/**
 * This function gives the name of the line of a run of the drill `drill` in the copy `copy`. The line is open while the run
 * waits for its acknowledgment. The other lines of the drill have this name and an end, for example `/failed`.
 */
export function drillLine(copy: string, drill: string): string {
  return `${DRILL_LINE}${encodeURIComponent(copy)}/${encodeURIComponent(drill)}`;
}

// The start of the name of each line of the watch of a drill of another copy. A watch with no copy has an empty part.
const DRILL_WATCH_LINE = "drill-watch/";

function drillWatchName(watch: DrillWatch): string {
  return `${DRILL_WATCH_LINE}${encodeURIComponent(watch.copy ?? "")}/${encodeURIComponent(watch.drill.id)}`;
}

// The due start of an open line of a watch. The line keeps it over a restart of this copy, because the log rebuilds the lines.
function heldDue(line: SystemLine | undefined): Instant | undefined {
  if (line === undefined) return undefined;
  const { due } = JSON.parse(line.facts) as { readonly due?: unknown };
  return typeof due === "number" && Number.isFinite(due) ? due : undefined;
}

/**
 * This function gives the time when the watch of a drill of another copy tells of a miss. The open line of the watch in
 * `lines` keeps its due start. The function gives `undefined` when the watch waits for no start. A timer can wait for the time.
 */
export function drillWatchAt(lines: SystemLines, watch: DrillWatch, copies: readonly CopyWatch[]): Instant | undefined {
  return watchedDrillReportAt(watch, copies, heldDue(lines.open[drillWatchName(watch)]));
}

// The name of the line of the steps of the wall clock. A step in the window of an open line gives an update.
const CLOCK_LINE = "clock";

// The name of the line of the recoveries of the log. A second recovery in the window of an open line gives an update.
const LOG_LINE = "log";

// The name of the line of the failed integrity check of the log. A later failed check in an open line gives an update.
const INTEGRITY_LINE = "log-check";

// The start of the name of each line of the memory of the host of this copy (AL-285).
const MEMORY_LINE = "memory/";

// The name of the line of the low memory of the host. Its start is its only fact, thus a change of the free memory gives no update.
const MEMORY_LOW_LINE = `${MEMORY_LINE}low`;

// The name of the line of the stops for lack of memory. A later stop in the window of an open line gives an update.
const MEMORY_KILL_LINE = `${MEMORY_LINE}kill`;

// The name of the line of the blocks of the event loop. A block of a higher class in the window of an open line gives an update.
const LOOP_LINE = "loop";

// The name of the line of the dark spans of this copy (AL-236). A new span in the window of an open line gives an update.
const DARK_LINE = "dark";

// The start of the name of each line of a store. The store and the family follow it.
const STORE_LINE = "store/";

function storeName(fill: StoreFill): string {
  return `${STORE_LINE}${encodeURIComponent(fill.store)}/${encodeURIComponent(fill.family)}`;
}

const BOUND_LINE = "bound/";

function boundName(bound: StoreBound): string {
  return `${BOUND_LINE}${encodeURIComponent(bound.store)}/${encodeURIComponent(bound.family)}`;
}

function coverageName(place: PlaceId, kind: string): string {
  return `coverage/${encodeURIComponent(place)}/${encodeURIComponent(kind)}`;
}

/** The name of the group line of the gaps of one place and one grade (AL-241). An encoded kind has no colon, so no kind line has this name. */
function coverageGroupName(place: PlaceId, severity: Severity): string {
  return `coverage/${encodeURIComponent(place)}/grade:${severity}`;
}

/**
 * This function gives the reader of the group line of a gap of a kind of danger to life. The gaps of one place,
 * one grade and one start are one line, `coverage/<place>/life:<severity>:<start>`. Thus one source that goes down gives one
 * message and not one for each kind, and the send limit keeps its room for the warnings.
 *
 * - A gap that is not a loss, thus a gap of the configuration, has the start `standing`. A later loss has a different start.
 *   Thus the loss is a new line and a new message, also when a person acknowledged the line of the standing gaps.
 * - A kind stays in its open line while the grade stays. The start of a loss can move by some seconds from one snapshot to the
 *   next, and this movement gives no new line.
 * - A kind that loses its last source leaves a line that told of a smaller gap. After the hold time, it goes to the line of the
 *   time of that stop. Until then, it stays in its line, and the facts of the line hold the time.
 */
function lifeGroupLines(lines: SystemLines, snapshot: SystemSnapshot, at: Instant): (entry: Coverage, severity: Severity) => LifeLine {
  const { losses = [], stops = [], coverageHold: hold = DEFAULT_COVERAGE_HOLD } = snapshot;
  const starts = new Map(losses.map((loss) => [coverageName(loss.place, loss.kind), loss.since]));
  const stopOf = new Map(stops.map((stop) => [coverageName(stop.place, stop.kind), stop.since]));
  const prefix = (place: PlaceId, severity: Severity): string => `coverage/${encodeURIComponent(place)}/life:${severity}:`;
  const open = Object.entries(lines.open).flatMap(([name, line]) => (name.startsWith("coverage/") && name.includes("/life:") ? [{ name, gaps: factsGaps(line.facts) }] : []));
  return (entry, severity) => {
    const start = prefix(entry.place, severity);
    const key = coverageName(entry.place, entry.kind);
    const line = open.find(({ name, gaps }) => name.startsWith(start) && gaps.has(entry.kind));
    if (line === undefined) return { name: `${start}${starts.get(key) ?? "standing"}` };
    const stop = stopOf.get(key);
    const known = line.gaps.get(entry.kind)!;
    // The line already told that no source is up, or a source is up, or the time of the stop is not known.
    if (stop === undefined || entry.independent > 0 || (known.independent === 0 && known.stopped === undefined)) return { name: line.name };
    const stopped = Math.min(at, stop, known.stopped ?? stop);
    return at - stopped < hold ? { name: line.name, stopped } : { name: `${start}${stop}`, fresh: true };
  };
}

/** The group line of a gap of a kind of danger to life. */
interface LifeLine {
  readonly name: string;
  /** The time of the loss of the last source, in the hold time of that loss. The line did not tell of it with a new message. */
  readonly stopped?: Instant;
  /** The hold time of the loss of the last source ended. The line is a new line, also when a line of a smaller gap is open. */
  readonly fresh?: boolean;
}

/** A loss of the coverage: its start, and if it is in its hold time. */
interface Loss {
  readonly since: Instant;
  readonly held: boolean;
  /** The time of the loss of the last source, with the rules `holds`. The hold time of a full loss starts there. */
  readonly stopped?: Instant;
}

/** A short coverage in a group, with the threat of its kind at its place and its loss. */
type GroupEntry = Coverage & { readonly threatened: boolean; readonly loss: Loss | undefined; readonly stopped?: Instant };

/** The loss of one kind at one place in an open line. A line in its hold time has the start of the loss. */
interface OpenLoss {
  readonly kind: string;
  readonly since?: Instant;
  /** The time of the loss of the last source, while it waits for the end of its hold time. */
  readonly stopped?: Instant;
  /** The line is `severe` or `extreme`. Thus the persons know of the loss, and it gets no new hold time. */
  readonly told: boolean;
}

/** This function gives the losses of the open coverage lines, by the name of the kind line of their place and kind. */
function openLosses(lines: SystemLines): Map<string, OpenLoss> {
  const found = new Map<string, OpenLoss>();
  for (const [name, line] of Object.entries(lines.open)) {
    if (!name.startsWith("coverage/")) continue;
    const facts = JSON.parse(line.facts) as LossFacts & { readonly place: PlaceId; readonly severity?: unknown; readonly kinds?: readonly LossFacts[] };
    const told = facts.severity === "severe" || facts.severity === "extreme";
    for (const { kind, since, stopped } of facts.kinds ?? [facts]) {
      if (typeof kind === "string") found.set(coverageName(facts.place, kind), { kind, told, ...(typeof since === "number" ? { since } : {}), ...(typeof stopped === "number" ? { stopped } : {}) });
    }
  }
  return found;
}

/** The part of the facts of a coverage line that tells of one loss. */
interface LossFacts {
  readonly kind?: unknown;
  readonly since?: unknown;
  readonly stopped?: unknown;
}

/**
 * This function gives the reader of the losses of one snapshot. The reader gives `undefined` for a gap with no loss, and for
 * each gap of a snapshot with no list of the losses.
 *
 * - The start is the earliest of the start in the open line, the start in the snapshot and `at`.
 * - A loss is in its hold time while less than the hold time passed. A threat or an open line that told it ends the hold time.
 * - With the rules `holds`, a loss that leaves a source up has the hold time of its rule, because the system can still warn. When
 *   its last source stops, the hold time of a full loss starts at that stop.
 * - Two losses of one start are one fault and one line. When one of them has no source up, its hold time applies to both. Else the
 *   second loss comes later as an update of a line that told its message, and no message tells of it.
 */
function lossReader(lines: SystemLines, snapshot: SystemSnapshot, at: Instant): (entry: Coverage, threatened: boolean) => Loss | undefined {
  const { losses } = snapshot;
  if (losses === undefined) return () => undefined;
  const hold = snapshot.coverageHold ?? DEFAULT_COVERAGE_HOLD;
  const starts = new Map(losses.map((loss) => [coverageName(loss.place, loss.kind), loss.since]));
  const stops = new Map((snapshot.stops ?? []).map((stop) => [coverageName(stop.place, stop.kind), stop.since]));
  const open = openLosses(lines);
  // The time of the loss of the last source of a gap. The estimate of this time moves when a restart moves the reads. Thus the line
  // keeps the first estimate.
  const stopOf = (entry: Coverage, name: string): Instant | undefined => {
    const stop = snapshot.holds === undefined || entry.independent > 0 ? undefined : (open.get(name)?.stopped ?? stops.get(name));
    return stop === undefined ? undefined : Math.min(at, stop);
  };
  const faultOf = (entry: Coverage, name: string): string => JSON.stringify([entry.place, hasKind(LIFE_SAFETY_KINDS, entry.kind), starts.get(name) ?? null]);
  // The faults with a loss of the last source that is after its hold time.
  const over = new Set(
    snapshot.coverage.flatMap((entry) => {
      const name = coverageName(entry.place, entry.kind);
      const stopped = entry.required > 0 && starts.has(name) ? stopOf(entry, name) : undefined;
      return stopped !== undefined && at - stopped >= hold ? [faultOf(entry, name)] : [];
    }),
  );
  return (entry, threatened) => {
    if (entry.independent >= entry.required) return undefined;
    const name = coverageName(entry.place, entry.kind);
    const line = open.get(name);
    const since = Math.min(at, starts.get(name) ?? at, line?.since ?? at);
    const stopped = stopOf(entry, name);
    const waits = entry.independent > 0 ? at - since < partialHold(snapshot.holds, entry.kind, hold) && !over.has(faultOf(entry, name)) : at - (stopped ?? line?.stopped ?? since) < hold;
    return { since, held: !threatened && line?.told !== true && waits, ...(stopped === undefined ? {} : { stopped }) };
  };
}

/** The sentence of the start of a loss, or no sentence. */
function lossText(loss: Loss | undefined): string[] {
  return loss === undefined ? [] : [`The loss started at ${new Date(loss.since).toISOString()}.`];
}

/** This function gives the kinds of the facts of a coverage line, as canonical JSON: one kind, or the kinds of a group. */
function factsKinds(text: string): readonly string[] {
  const facts = JSON.parse(text) as { readonly kind?: unknown; readonly kinds?: readonly { readonly kind?: unknown }[] };
  if (typeof facts.kind === "string") return [facts.kind];
  return (facts.kinds ?? []).flatMap((entry) => (typeof entry.kind === "string" ? [entry.kind] : []));
}

/** This function gives the count of independent sources and the waiting stop of each kind of a coverage line. */
function factsGaps(text: string): ReadonlyMap<string, { readonly independent?: number | undefined; readonly stopped?: number | undefined }> {
  type Gap = { readonly kind?: unknown; readonly independent?: unknown; readonly stopped?: unknown };
  const facts = JSON.parse(text) as Gap & { readonly kinds?: readonly Gap[] };
  const count = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
  return new Map((facts.kinds ?? [facts]).flatMap((gap) => (typeof gap.kind === "string" ? [[gap.kind, { independent: count(gap.independent), stopped: count(gap.stopped) }] as const] : [])));
}

/**
 * This function gives the moves of the coverage lines (AL-241), as the new name and the old name. A coverage condition
 * with no open line can continue an old line: an open coverage line of the same place with no condition. The two lines
 * must have a kind in common. The first such line in the order of the names continues, and each old line continues at
 * most one new line. Thus a change between kind lines and group lines gives updates of the same incidents. The other old
 * lines end with a cancel, and the runtime sends no message for an end.
 *
 * A line of `apart` does not continue a line that is `severe` or `extreme`. A person can know such a line, and its update
 * sends no message. A line in its hold time sent no message, and a line of `apart` can continue it.
 */
function coverageMoves(lines: SystemLines, conditions: ReadonlyMap<string, Condition>, apart: ReadonlySet<string>): Map<string, string> {
  const moves = new Map<string, string>();
  const used = new Set<string>();
  const free = Object.keys(lines.open)
    .filter((name) => name.startsWith("coverage/") && !conditions.has(name))
    .sort(compareCodeUnits);
  for (const [name, condition] of [...conditions].sort(([a], [b]) => compareCodeUnits(a, b))) {
    if (!name.startsWith("coverage/") || lines.open[name] !== undefined) continue;
    const place = name.slice(0, name.indexOf("/", "coverage/".length) + 1);
    const kinds = new Set(factsKinds(canonicalJson(condition.facts, { form: "json" })));
    const from = free.find((old) => !used.has(old) && old.startsWith(place) && !(apart.has(name) && toldLine(lines.open[old]!)) && factsKinds(lines.open[old]!.facts).some((kind) => kinds.has(kind)));
    if (from === undefined) continue;
    moves.set(name, from);
    used.add(from);
  }
  return moves;
}

// True for a coverage line that told of its gap with a message: a line that is severe or extreme.
function toldLine(line: SystemLine): boolean {
  const { severity } = JSON.parse(line.facts) as { readonly severity?: unknown };
  return severity === "severe" || severity === "extreme";
}

// The start of the name of each line of an exhausted escalation. The copy is not in the name: one copy reports it.
const CHANNEL_LINE = "channel/";

function channelName(copy: string, channel: string): string {
  return `${CHANNEL_LINE}${copy}/${channel}`;
}

/** This function gives the channels of a copy with an open line of a down channel, in the order of their ids. The runtime probes them. */
export function downChannels(lines: SystemLines, copy: string): ChannelId[] {
  const prefix = channelName(copy, "");
  return Object.keys(lines.open)
    .filter((name) => name.startsWith(prefix))
    .map((name) => name.slice(prefix.length) as ChannelId)
    .sort(compareCodeUnits);
}

// The facts of the line of a down channel. A new count is not a fact, so the line gives one alert. A new cause gives an update.
interface ChannelDownFacts {
  readonly copy: string;
  readonly channel: string;
  readonly onset: Instant;
  /** `key`: the provider refuses the key of the channel. `outage`: the calls get no answer, or a fault of the provider. */
  readonly cause: "key" | "outage";
}

function causeOf(run: ChannelRun): ChannelDownFacts["cause"] {
  return run.kind === "auth" ? "key" : "outage";
}

// The time of a run in a text: whole seconds under 2 min, else whole minutes.
function spanText(span: number): string {
  return stepSizeText(span < 120_000 ? Math.round(span / 1000) * 1000 : Math.round(span / 60_000) * 60_000);
}

const FAILURE_TEXT: Readonly<Record<string, string>> = {
  network: "the network to the provider failed",
  timeout: "the provider gave no answer in time",
  server: "the provider gave a server error",
  auth: "the provider refused the key",
};

// The condition of one channel of a copy. An open line stays until a good call at or after its onset. A restart
// empties the run, and an empty run does not end the line. A closed line opens only for a run that `runOpens`.
function channelCondition(entry: ChannelSnapshot, line: SystemLine | undefined, policy: ChannelDownPolicy): Condition | undefined {
  const { copy, channel, title, run, good } = entry;
  const open = line === undefined ? undefined : (JSON.parse(line.facts) as ChannelDownFacts);
  let facts: ChannelDownFacts;
  if (open !== undefined) {
    if (good !== undefined && good >= open.onset) return undefined;
    facts = run === undefined ? open : { ...open, cause: causeOf(run) };
  } else {
    if (run === undefined || !runOpens(run, policy) || (good !== undefined && good >= run.first)) return undefined;
    facts = { copy, channel, onset: run.first, cause: causeOf(run) };
  }
  const code = `${CHANNEL_KIND}.down`;
  const count = run === undefined ? "" : ` ${String(run.failures)} calls failed in ${spanText(run.last - run.first)}, and ${FAILURE_TEXT[run.kind] ?? run.kind} at the last call.`;
  const text =
    facts.cause === "key"
      ? {
          headline: `The provider of ${title} refuses the key of the channel. This is not an outage.`,
          description: `The copy ${copy} cannot send on ${title}.${count} The fault does not end by itself.`,
          instruction: "Replace the key of the channel in the secrets of the copy. Until then, the other channels carry the alerts.",
        }
      : {
          headline: `${title} is down for the copy ${copy}.`,
          description: `The calls of the copy ${copy} to the provider of ${title} fail.${count}`,
          instruction: "The other channels carry the alerts. The line ends at the next call that passes.",
        };
  return {
    facts: { ...facts },
    kind: { code, label: kindLabel(code) },
    severity: "severe",
    urgency: "expected",
    response: ["assess"],
    onset: facts.onset,
    areas: [],
    about: [{ system: CHANNEL_SUBJECT, id: channel, label: title }, ...(entry.api ?? []).flatMap(entitySubject)],
    ...text,
    parameters: { copy: [copy], channel: [channel], cause: [facts.cause], ...(run === undefined ? {} : { failures: [String(run.failures)], last: [run.kind] }) },
  };
}

// The subject of the key of an entity, as `domain:api.twilio.com`. The id is the text after the first colon.
// The schema refuses an endpoint key with no system or no id. A descriptor in code has no parse, thus such a key gives no subject.
function entitySubject(key: string): Subject[] {
  const colon = key.indexOf(":");
  if (colon <= 0 || colon === key.length - 1) return [];
  return [{ system: key.slice(0, colon), id: key.slice(colon + 1) }];
}

// The start of the name of each line of the observe mode.
const OBSERVE_LINE = "observe/";
// The held incidents that the headline of a cut line names, and the length of each shown id (AL-275). The parameters have all the ids.
const CUT_IDS_SHOWN = 5;
const CUT_ID_LENGTH = 8;

function observeName(entry: ObserveCondition): string {
  return `${OBSERVE_LINE}${encodeURIComponent(entry.source)}/${entry.state}`;
}

function observeCondition(entry: ObserveCondition, title: string, context: boolean): Condition {
  // As with the health, a condition of a source of context reaches the digest at most.
  const terms = context ? ({ severity: "minor", urgency: "future" } as const) : ({ severity: "moderate", urgency: "expected" } as const);
  const about = [{ system: SOURCE_SUBJECT, id: entry.source, label: title }];
  if (entry.state === "held") {
    return {
      // The reason has counts, so it is not a fact: a new count gives no update.
      facts: { source: entry.source, state: entry.state },
      kind: { code: `${HEALTH_KIND}.observe`, label: "Source held in observe mode" },
      ...terms,
      response: ["assess"],
      onset: entry.since,
      areas: [],
      about,
      headline: `${title}: the source stays in the observe mode.`,
      ...(entry.reason === "" ? {} : { description: entry.reason }),
      instruction: "Examine the areas of the source. The source goes live after one day with no cap passed.",
      parameters: { state: [entry.state] },
    };
  }
  // Each new incident is a new fact, so it gives an update.
  const count = entry.incidents.length;
  if (entry.state === "cut") {
    // The held incidents reach the digest of the owner of the source at most (AL-275). A new held incident gives an update,
    // and the digest tells an updated system line again. Thus no cut is silent.
    const shown = entry.incidents.slice(0, CUT_IDS_SHOWN).map((id) => id.slice(0, CUT_ID_LENGTH));
    const more = count - shown.length;
    return {
      facts: { source: entry.source, state: entry.state, incidents: entry.incidents },
      kind: { code: `${HEALTH_KIND}.observe-cut`, label: "Alerts held by the observe mode" },
      severity: "minor",
      urgency: "future",
      response: ["assess"],
      ...(Number.isFinite(entry.since) ? { onset: entry.since } : {}),
      areas: [],
      about,
      headline: `${title}: the observe mode held ${String(count)} ${count === 1 ? "alert" : "alerts"}: ${shown.join(", ")}${more > 0 ? ` and ${String(more)} more` : ""}.`,
      description: entry.reason === "" ? "The source is in the observe mode. Its alerts go to no person below life-safety." : `The source is over its volume bound: ${entry.reason}.`,
      instruction: "Examine each held alert. The source goes live after one day with no cap passed, or when its count falls under its bound.",
      parameters: { state: [entry.state], incident: entry.incidents },
    };
  }
  return {
    facts: { source: entry.source, state: entry.state, incidents: entry.incidents },
    kind: { code: `${HEALTH_KIND}.observe-life-safety`, label: "Life-safety alert from a source in observe mode" },
    ...terms,
    response: ["assess"],
    ...(Number.isFinite(entry.since) ? { onset: entry.since } : {}),
    areas: [],
    about,
    headline: `${title}: a source in the observe mode gave ${String(count)} life-safety ${count === 1 ? "alert" : "alerts"}.`,
    description: "The observe mode sent each life-safety alert, because a missed real warning is worse than a wrong one.",
    instruction: "Examine the areas of the source and each alert. A wrong area makes alerts for a person away from the event.",
    parameters: { state: [entry.state], incident: entry.incidents },
  };
}

const EXHAUSTION_LINE = "exhausted/";

function exhaustionName(entry: Exhaustion): string {
  return `${EXHAUSTION_LINE}${encodeURIComponent(entry.person)}/${encodeURIComponent(entry.incident)}/${String(entry.episode)}/${entry.level}`;
}

// The severity and the urgency of an exhaustion at each level. The table of the class `system-escalation` gives back the level.
const EXHAUSTION_TERMS: Readonly<Record<Exhaustion["level"], { readonly severity: Severity; readonly urgency: Urgency }>> = {
  "life-safety": { severity: "extreme", urgency: "immediate" },
  urgent: { severity: "severe", urgency: "expected" },
  notice: { severity: "moderate", urgency: "future" },
  digest: { severity: "minor", urgency: "past" },
};

function exhaustionCondition(entry: Exhaustion): Condition {
  const code = `${ESCALATION_KIND}.exhausted`;
  return {
    // The facts do not change while the escalation stays exhausted. Thus it gives one alert, and an acknowledgment or the end gives its cancel.
    // The title is not a fact: a new text of the warning gives no new alert.
    facts: { person: entry.person, incident: entry.incident, episode: entry.episode, level: entry.level, at: entry.at },
    kind: { code, label: kindLabel(code) },
    ...EXHAUSTION_TERMS[entry.level],
    response: ["assess"],
    onset: entry.at,
    // The report has no area. Thus it reaches only the people who watch the person, and not the people at the place.
    areas: [],
    about: [
      { system: PERSON_SUBJECT, id: entry.person, label: `Person ${entry.person}` },
      { system: INCIDENT_SUBJECT, id: entry.incident, label: entry.title },
    ],
    // The headline tells what the person missed: the kind, the title and the level of the warning.
    headline: `${entry.person} did not acknowledge ${entry.kind.label} (${entry.level})${entry.title === entry.kind.label ? "" : `: ${entry.title}`}`,
    description: `The warning reached ${entry.person} at the level ${entry.level}. No acknowledgment came before ${new Date(entry.at).toISOString()}, the end of the escalation.`,
    instruction: `Speak to ${entry.person}. An acknowledgment of the warning by ${entry.person} ends this alert.`,
    parameters: { person: [entry.person], level: [entry.level], kind: [entry.kind.code], incident: [entry.incident] },
  };
}

const HELD_LINE = "held/";

/** The count of the held alerts that a notice of the send limit names (AL-98). The next digest tells each one. */
export const HELD_SHOWN = 3;

/**
 * This function gives the text of a notice of the send limit (AL-98). It names the held alerts from the highest level,
 * with their levels, and the count of the rest. The text is the text of the first report of the line. Thus a later hold
 * in the window does not change it.
 *
 * The first line has the count and the names (AL-286). A receiver that shows only the first line of a body, as a webhook
 * receiver can, thus shows them.
 */
export function heldText(entry: Pick<HeldPerson, "alerts">): string {
  const end = "The next digest tells each held alert. The limit does not hold a life-safety warning.";
  if (entry.alerts.length === 0) return `More new alerts came than your send limit lets through in one window.\n${end}`;
  const shown = entry.alerts.slice(0, HELD_SHOWN).map((alert) => `${alert.headline} (${alert.level})`);
  const rest = entry.alerts.length - shown.length;
  const names = rest > 0 ? [...shown, countOf(rest, "other alert")] : shown;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${heldHeadline(entry)}: ${list}.\n${end}`;
}

/** This function gives the headline of a notice of the send limit. It has the count of the held alerts when it is known (AL-286). */
export function heldHeadline(entry: Pick<HeldPerson, "alerts">): string {
  return entry.alerts.length === 0 ? "The send limit holds new alerts for you" : `The send limit holds ${countOf(entry.alerts.length, "new alert")} for you`;
}

function heldName(entry: HeldPerson): string {
  return `${HELD_LINE}${encodeURIComponent(entry.person)}`;
}

function heldCondition(entry: HeldPerson): Condition {
  const code = `${LIMIT_KIND}.held`;
  return {
    // The person is the only fact. Thus the first hold of a window gives one alert, and a later hold in the window gives no report.
    // The line ends one window after the last hold. A hold after that end opens a new line, thus a new message.
    facts: { person: entry.person },
    kind: { code, label: kindLabel(code) },
    // The table of the system reports gives the level `notice`.
    severity: "moderate",
    urgency: "expected",
    response: ["none"],
    onset: entry.first,
    // The report is private. Thus only the person with the holds gets it, and the people who watch the person do not.
    areas: [],
    about: [{ system: PERSON_SUBJECT, id: entry.person, label: `Person ${entry.person}` }],
    addresses: [entry.person],
    // The notice has no instruction. Thus the first line of the body is the first line of the description (AL-286).
    headline: heldHeadline(entry),
    description: heldText(entry),
    parameters: { person: [entry.person] },
  };
}

const STATUS_LINE = "status/";

/** This function gives the name of the line of a status message. The time is in the name, thus each message has its own line. */
export function statusName(notice: StatusNotice): string {
  const place = notice.type === "level" ? `${encodeURIComponent(notice.place)}/` : "";
  return `${STATUS_LINE}${notice.type}/${encodeURIComponent(notice.person)}/${place}${String(notice.at)}`;
}

/**
 * This function tells if a report of the system goes to the other copies of the system. Most system reports are facts of
 * one copy, thus they stay in it. These reports go out, because two copies can tell the same fact and the person gets it one time:
 *
 * - the status messages (`statusStep`)
 * - the missed starts of a drill, from the copy of the drill and from the watch of another copy (`drillMissesTold`)
 *
 * A cancel has the key of its line, thus it goes too.
 */
export function sharedSystemReport(report: Pick<Report, "source" | "key">): boolean {
  const { source, key } = report;
  if (source !== SYSTEM_SOURCE) return false;
  return key.startsWith(STATUS_LINE) || key.startsWith(DRILL_WATCH_LINE) || (key.startsWith(DRILL_LINE) && key.slice(0, key.lastIndexOf("#")).endsWith("/missed"));
}

function statusCondition(notice: StatusNotice): Condition {
  const code = `${STATUS_KIND}.${notice.type}`;
  const { person, at } = notice;
  // The table of the system reports gives the level `notice`. The report is private: only the person gets it.
  const base = { kind: { code, label: kindLabel(code) }, severity: "moderate", urgency: "expected", response: ["none"], onset: at, areas: [], addresses: [person] } as const;
  // The text is not a fact. Thus an open line gives no update.
  if (notice.type === "daily") {
    return { ...base, facts: { person, at }, about: [{ system: PERSON_SUBJECT, id: person, label: `Person ${person}` }], headline: notice.headline, description: notice.description, parameters: { person: [person] } };
  }
  const { place, label, level, from } = notice;
  const clear = level === "none";
  return {
    ...base,
    facts: { person, place, level, from, at },
    about: [{ system: PLACE_SUBJECT, id: place, label }],
    headline: clear ? `${label}: no alert at this time` : `${label}: the threat level is ${level}`,
    description: clear
      ? `The threat level before was ${from}. No alert of the level notice or higher is open at the place. An alert that the system does not get is not in this level.`
      : `The threat level before was ${from === "none" ? "no alert" : from}. The level is the highest level of the open alerts at the place.`,
    parameters: { person: [person], place: [place], level: [level], from: [from] },
  };
}

const PLACE_LINE = "place/";

// The start of the names of the lines of the stale places of one copy.
function placePrefix(copy: string | undefined): string {
  return `${PLACE_LINE}${encodeURIComponent(copy ?? "")}/`;
}

// The copy is in the name: each copy tells only of the fixes that it takes.
function placeName(copy: string | undefined, place: PlaceId): string {
  return `${placePrefix(copy)}${encodeURIComponent(place)}`;
}

function staleCondition(entry: StalePlace, copy: string | undefined): Condition {
  const code = `${PLACE_KIND}.stale`;
  return {
    // The copy and the place are the facts. Thus a line gives one alert, and the next good fix gives its cancel.
    facts: { copy: copy ?? null, place: entry.place },
    kind: { code, label: kindLabel(code) },
    // The table of the system reports gives the level `notice`.
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    // The report is private, and it holds no position. Only the persons of the place get it.
    areas: [],
    about: [{ system: PLACE_SUBJECT, id: entry.place, label: entry.label }],
    addresses: [...entry.persons],
    headline: `The watch of the moving place ${entry.label} stopped.`,
    description: "The phone of the place sent no good fix in the age limit of the place. Thus no alert at the position of the phone reaches you.",
    instruction: "Open the phone app, and send a fix. Examine the network path from the phone to the runtime.",
    parameters: { place: [entry.place] },
  };
}

function drillRunCondition(copy: string, drill: DrillConfig, run: DrillRun): Condition {
  const code = `${DRILL_KIND}.run`;
  const minutes = String(Math.round(drill.ackWithin / 60_000));
  return {
    // The start is the only fact. Thus a run gives one alert, and the end of the wait gives its cancel.
    facts: { copy, drill: drill.id, at: run.at },
    kind: { code, label: kindLabel(code) },
    severity: "extreme",
    urgency: "immediate",
    response: ["none"],
    onset: run.at,
    // The wait of the drill is its expiry. A channel that repeats the message, for example Pushover at priority 2,
    // stops at this time, also when the cancel at the end of the wait does not go. A real warning repeats for longer.
    expires: run.at + drill.ackWithin,
    areas: [],
    about: [{ system: DRILL_SUBJECT, id: drill.id, label: `Drill ${drill.id}` }],
    headline: `Drill ${drill.id}: acknowledge this message. This is not a warning.`,
    description: `This message tests the path of the life-safety warnings from the copy ${copy}. An acknowledgment in ${minutes} minutes passes the drill. The message repeats until the acknowledgment, for ${minutes} minutes at most.`,
    instruction: "Open the message in the app of the channel, and push the button Acknowledge under the message. The notice on the lock screen does not have this button.",
    parameters: { drill: [drill.id], copy: [copy] },
  };
}

// A time as a call can say it (AL-188): "15:00 UTC on 24 November 2026". An ISO time reads as a list of digits.
const SPOKEN_TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const SPOKEN_DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "long", year: "numeric" });

// The time as a call can say it, in UTC.
function spokenInstant(at: Instant): string {
  return `${SPOKEN_TIME.format(at)} UTC on ${SPOKEN_DAY.format(at)}`;
}

function drillFailedCondition(copy: string, drill: DrillConfig, run: DrillRun, why: "no-ack" | "late-ack"): Condition {
  const code = `${DRILL_KIND}.failed`;
  const late = why === "late-ack";
  const minutes = `${String(Math.round(drill.ackWithin / 60_000))} minutes`;
  return {
    // Each run and each reason is a new fact. Thus a late acknowledgment after a failure gives an update.
    facts: { copy, drill: drill.id, at: run.at, why },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    onset: run.at + drill.ackWithin,
    areas: [],
    about: [{ system: DRILL_SUBJECT, id: drill.id, label: `Drill ${drill.id}` }],
    headline: `The drill ${drill.id} failed: ${late ? `the acknowledgment came after ${minutes}` : `no acknowledgment came in ${minutes}`}.`,
    // A call says the headline and the description (AL-188). Thus the description tells when the drill message went out.
    description: `The drill message went out at ${spokenInstant(run.at)} on the channel ${drill.path.channel}, from the copy ${copy}. A real warning on this path can also go without an answer.`,
    instruction: "Find the drill message in the app. The button Acknowledge is under the message. Examine the channel, the app and the settings of the phone. The next run of the drill tests the path again.",
    parameters: { drill: [drill.id], copy: [copy], why: [why] },
  };
}

function drillMissedCondition(copy: string, drill: DrillConfig, run: DrillRun, due: Instant): Condition {
  const code = `${DRILL_KIND}.failed`;
  return {
    // The missed start comes from the last run, thus it stays the same until the next run ends the line.
    facts: { copy, drill: drill.id, due, why: "missed" },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    onset: due,
    areas: [],
    about: [{ system: DRILL_SUBJECT, id: drill.id, label: `Drill ${drill.id}` }],
    headline: `The drill ${drill.id} did not start at its time.`,
    description: `The drill was due at ${new Date(due).toISOString()} on the channel ${drill.path.channel}, from the copy ${copy}. No run started in its window. The last run started at ${new Date(run.at).toISOString()}.`,
    instruction: "Examine why the copy did not operate in the window of the drill. The next run of the drill tests the path again.",
    parameters: { drill: [drill.id], copy: [copy], why: ["missed"], due: [String(due)] },
  };
}

function drillNoStartCondition(copy: string, drill: DrillConfig): Condition {
  const code = `${DRILL_KIND}.failed`;
  return {
    // The drill and the reason are the only facts. Thus the line gives one alert, and a next start gives its cancel.
    facts: { copy, drill: drill.id, why: "no-start" },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    areas: [],
    about: [{ system: DRILL_SUBJECT, id: drill.id, label: `Drill ${drill.id}` }],
    headline: `The drill ${drill.id} has no next start.`,
    description: `Each time of the window of the drill is in the quiet window of the person, or too near to it. The copy ${copy} does not test the path on the channel ${drill.path.channel}.`,
    instruction: "Change the window of the drill or the quiet window of the person in the configuration.",
    parameters: { drill: [drill.id], copy: [copy], why: ["no-start"] },
  };
}

function drillWatchCondition(watch: DrillWatch, miss: DrillWatchMiss): Condition {
  const code = `${DRILL_KIND}.failed`;
  const { drill } = watch;
  const copy = watch.copy === undefined ? "the copy of rank 0" : `the copy ${watch.copy}`;
  const Copy = `T${copy.slice(1)}`;
  const noRead = miss.why === "no-read";
  const due = `The drill was due at ${new Date(miss.due).toISOString()}, and its window ended at ${new Date(miss.end).toISOString()}.`;
  const read = miss.read === undefined ? `No read of ${copy} passed after the start of the watch.` : `The last read of ${copy} that passed was at ${new Date(miss.read).toISOString()}.`;
  const last = miss.last === undefined ? "No read gave a start of the drill." : `The last start of the drill in the reads was at ${new Date(miss.last).toISOString()}.`;
  return {
    // The due start and the reason are the only facts. Thus a new read and a restart of this copy give no update.
    facts: { watched: watch.copy ?? "", drill: drill.id, due: miss.due, why: miss.why },
    kind: { code, label: kindLabel(code) },
    severity: noRead ? "minor" : "moderate",
    urgency: "expected",
    response: ["assess"],
    onset: miss.end,
    areas: [],
    about: [{ system: DRILL_SUBJECT, id: drill.id, label: `Drill ${drill.id}` }],
    headline: noRead ? `This copy cannot tell if the drill ${drill.id} started.` : `No start of the drill ${drill.id} came from ${copy}.`,
    description: noRead
      ? `${due} ${Copy} answers, but its answers give no starts of drills. A copy of an older build gives none.`
      : `${due} ${read} ${last} The path of the life-safety warnings on the channel ${drill.path.channel} has no test from that copy.`,
    instruction: noRead
      ? `Update ${copy} to the build of this copy. The next start of the drill ends this message.`
      : `Examine ${copy}: its state, its log and the configuration of the drill. The next start of the drill ends this message.`,
    parameters: { drill: [drill.id], ...(watch.copy === undefined ? {} : { copy: [watch.copy] }), why: [miss.why], due: [String(miss.due)] },
  };
}

/**
 * This function tells if each kind of a source is a kind of context (`CONTEXT_KINDS`). The reports of such a source reach the
 * digest at most, so its health also reaches the digest at most. A source with no kind is not a source of context.
 */
export function contextSource(source: SourceDescriptor): boolean {
  return source.kinds.length > 0 && source.kinds.every((kind) => hasKind(CONTEXT_KINDS, kind));
}

// The down state of the open line of a source that is up, while the source is up for less than its clear time. The state
// of the line comes from its facts. A source that is slow after it was up has a later start of its state, so its line
// stays open for longer: this error keeps a line, and it never ends a line early.
function heldState(line: SystemLine | undefined, health: SourceHealth, at: Instant, clear: Duration): HealthState | undefined {
  if (line === undefined || at - health.since >= clear) return undefined;
  const { state } = JSON.parse(line.facts) as { readonly state?: unknown };
  return DOWN_STATES.find((down) => down === state);
}

function healthCondition(health: SourceHealth, title: string, context: boolean): Condition {
  return {
    // The reason of the health has counts and times, so it is not a fact: a new count gives no update.
    facts: { source: health.source, state: health.state },
    kind: { code: `${HEALTH_KIND}.${health.state}`, label: `Source ${health.state}` },
    // With the default policy, the health of a source of context reaches the digest at most.
    severity: context ? "minor" : "moderate",
    urgency: context ? "future" : "expected",
    response: ["assess"],
    onset: health.since,
    areas: [],
    about: [{ system: SOURCE_SUBJECT, id: health.source, label: title }],
    headline: `${title}: ${HEADLINES[health.state] ?? health.state}.`,
    ...(health.reason === "" ? {} : { description: health.reason }),
    parameters: { state: [health.state] },
  };
}

function lateCondition(entry: Lateness, titles: ReadonlyMap<SourceId, string>): Condition {
  const to = titles.get(entry.to) ?? entry.to;
  const from = titles.get(entry.from) ?? entry.from;
  const delay = entry.limit?.delay ?? 0;
  const misses = entry.limit?.misses ?? 1;
  return {
    // Each new miss is a new fact, so it gives an update.
    facts: { expectation: entry.expectation, from: entry.from, to: entry.to, missed: entry.missed },
    kind: { code: `${HEALTH_KIND}.late`, label: "Source late" },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    ...(entry.since === undefined ? {} : { onset: entry.since }),
    areas: [],
    about: [{ system: SOURCE_SUBJECT, id: entry.to, label: to }],
    headline: `${to} is late: it did not carry the reports of ${from} in time.`,
    description: `Reports with no copy: ${entry.missed.length}. The limit of the delay is ${Math.round(delay / 1000)} seconds, and the limit of the misses is ${misses}, from the measured delays and misses.`,
    parameters: { expectation: [entry.expectation], missed: entry.missed, delay: [String(delay)], misses: [String(misses)] },
  };
}

function coverageCondition(entry: GroupEntry): Condition {
  const { threatened, loss } = entry;
  const grade = gapGrade(entry, threatened, loss?.held);
  const lines = [
    entry.independent === 0
      ? `No source that is up covers ${entry.kind} at this place.`
      : `A fault of ${entry.faults.join(", ")} stops each source that covers ${entry.kind} at this place.`,
    ...(entry.proven ? [] : ["The search did not prove the count, so the true count can be smaller."]),
    ...(entry.commonResources.length === 0 ? [] : [`Each of these sources uses the ${entry.commonResources.join(", ")} of this place.`]),
    ...lossText(loss),
  ];
  return {
    // The start is a fact only in the hold time. Thus an open line that told of its loss before gets no update.
    facts: { place: entry.place, kind: entry.kind, ...grade, independent: entry.independent, required: entry.required, proven: entry.proven, faults: entry.faults, ...waitFacts(entry) },
    kind: { code: `${COVERAGE_KIND}.${entry.kind}`, label: `Coverage of ${entry.kind}` },
    ...grade,
    response: entry.independent === 0 ? ["monitor"] : ["assess"],
    areas: [{ type: "place", place: entry.place }],
    about: [],
    headline: `Coverage of ${entry.kind}: ${entry.independent} of ${entry.required} independent sources.`,
    description: lines.join(" "),
    ...(entry.independent === 0 ? { instruction: "Use another source of warnings, for example a weather radio." } : {}),
    parameters: {
      independent: [String(entry.independent)],
      required: [String(entry.required)],
      proven: [String(entry.proven)],
      faults: entry.faults,
      sources: entry.sources,
      ...lossParameters(loss),
    },
  };
}

// The start of a loss in the parameters of its report. In its hold time, the report also has the parameter of a hold.
function lossParameters(loss: Loss | undefined): Readonly<Record<string, readonly string[]>> {
  return loss === undefined ? {} : { since: [String(loss.since)], ...(loss.held ? { [HOLD_PARAMETER]: [String(loss.since)] } : {}) };
}

/** The start of a loss and the time of a stop in the facts of their line: only in their hold times. */
function waitFacts({ loss, stopped }: GroupEntry): LossFacts {
  const stop = stopped ?? (loss?.held === true ? loss.stopped : undefined);
  return { ...(loss?.held === true ? { since: loss.since } : {}), ...(stop === undefined ? {} : { stopped: stop }) };
}

/**
 * This function gives the condition of a group of gaps of one place and one grade (AL-241). A group of one kind gives
 * the condition of its kind. A larger group has the code `system.coverage`, with the kinds in its facts. Thus a new kind in
 * the group is an update of the same incident. A group of kinds of danger to life has the code `LIFE_COVERAGE_KIND`, which
 * reaches the levels of such a kind.
 */
function coverageGroupCondition(entries: readonly GroupEntry[]): Condition {
  const sorted = [...entries].sort((a, b) => compareCodeUnits(a.kind, b.kind));
  const first = sorted[0]!;
  if (sorted.length === 1) return coverageCondition(first);
  const grade = gapGrade(first, first.threatened, first.loss?.held);
  const starts = sorted.flatMap((entry) => (entry.loss === undefined ? [] : [entry.loss]));
  const earliest = starts.reduce<Loss | undefined>((first, loss) => (first === undefined || loss.since < first.since ? loss : first), undefined);
  const none = sorted.filter((entry) => entry.independent === 0);
  const life = hasKind(LIFE_SAFETY_KINDS, first.kind);
  const count = `${countOf(sorted.length, "kind")}${life ? " of danger to life" : ""}`;
  // The kinds that the same faults stop are one sentence, so a long group stays short.
  const byFaults = new Map<string, string[]>();
  for (const entry of sorted) if (entry.independent > 0) byFaults.set(entry.faults.join(", "), [...(byFaults.get(entry.faults.join(", ")) ?? []), entry.kind]);
  const lines = [
    ...(none.length === 0 ? [] : [`No source that is up covers ${none.map((entry) => entry.kind).join(", ")} at this place.`]),
    ...[...byFaults].map(([faults, kinds]) => `A fault of ${faults} stops each source that covers ${kinds.join(", ")} at this place.`),
    ...(sorted.every((entry) => entry.proven) ? [] : ["The search did not prove each count, so a true count can be smaller."]),
    ...lossText(earliest),
  ];
  const union = (pick: (entry: GroupEntry) => readonly string[]): string[] => [...new Set(sorted.flatMap(pick))].sort(compareCodeUnits);
  return {
    facts: {
      place: first.place,
      ...grade,
      kinds: sorted.map((entry) => ({ kind: entry.kind, independent: entry.independent, required: entry.required, proven: entry.proven, faults: entry.faults, ...waitFacts(entry) })),
    },
    kind: { code: life ? LIFE_COVERAGE_KIND : COVERAGE_KIND, label: `Coverage of ${count}` },
    ...grade,
    response: none.length === sorted.length ? ["monitor"] : ["assess"],
    areas: [{ type: "place", place: first.place }],
    about: [],
    headline: `Coverage of ${count}: fewer independent sources than the policy needs.`,
    description: lines.join(" "),
    ...(none.length === 0 ? {} : { instruction: "Use another source of warnings, for example a weather radio." }),
    parameters: {
      kinds: sorted.map((entry) => entry.kind),
      faults: union((entry) => entry.faults),
      sources: union((entry) => entry.sources),
      ...lossParameters(earliest),
    },
  };
}

function quotaCondition(quota: ChannelQuota, stage: QuotaStage): Condition {
  const { channel, limit, reserve, used } = quota;
  const unit = quota.unit ?? "units";
  const until = stage === "spent" ? (quota.blockedUntil ?? quota.resetAt) : quota.resetAt;
  const end = until === undefined ? "" : ` until ${new Date(until).toISOString()}`;
  const text: Readonly<Record<QuotaStage, { readonly headline: string; readonly description: string }>> = {
    low: {
      headline: `${channel}: ${Math.max(0, limit - used)} of ${limit} ${unit} of the window are left.`,
      description: `At ${reserve} ${unit} left, the channel sends only life-safety messages${end}. The other messages then wait for the reset.`,
    },
    reserve: {
      headline: `${channel} sends only life-safety messages${end}.`,
      description: `The channel keeps its last ${reserve} of ${limit} ${unit} for life-safety. The other messages wait for the reset.`,
    },
    spent: {
      headline: `${channel} sends no message${end}.`,
      description: "The provider refuses each message, also a life-safety message. Only the other channels carry the alerts.",
    },
  };
  const code = `${QUOTA_KIND}.${stage}`;
  return {
    // A new count is not a fact. Thus each stage gives one alert in a window, and no update.
    facts: { channel, stage, ...(until === undefined ? {} : { until }) },
    kind: { code, label: kindLabel(code) },
    severity: stage === "low" ? "moderate" : "severe",
    urgency: stage === "spent" ? "immediate" : "expected",
    response: ["assess"],
    areas: [],
    about: [{ system: CHANNEL_SUBJECT, id: channel, label: channel }],
    ...text[stage],
    parameters: { stage: [stage], used: [String(used)], limit: [String(limit)], reserve: [String(reserve)] },
  };
}

// The condition of one stage of a balance. A line `low` has its floor. The other stages have no floor.
function balanceCondition(balance: ProviderBalance, stage: BalanceStage, at: Instant, floor?: number): Condition {
  const { provider, title, floors, read } = balance;
  const amount = read === undefined ? "" : `${read.balance.toFixed(2)} ${read.currency}`;
  const last = read === undefined ? `the start of the watch at ${new Date(balance.since).toISOString()}` : new Date(read.at).toISOString();
  const text: Readonly<Record<BalanceStage, { readonly headline: string; readonly description: string }>> = {
    low: {
      headline: `${title}: the balance is ${amount}, below the floor of ${(floor ?? Math.max(...floors)).toFixed(2)}.`,
      description: "Add money to the account. At 0, the provider refuses each paid message, also a life-safety message.",
    },
    empty: {
      headline: `${title} refuses each paid message: the balance is ${amount}.`,
      description: "Add money to the account. Until then, only the other channels carry the alerts.",
    },
    unread: {
      headline: `The balance of ${title} has no read since ${last}.`,
      description: "The watch cannot see a low balance. Examine the key of the account and the network.",
    },
  };
  const code = `${BALANCE_KIND}.${stage}`;
  return {
    // A new balance is not a fact. Thus each stage, and each floor of `low`, gives one alert, and no update.
    facts: { provider, stage, ...(floor === undefined ? {} : { floor }) },
    kind: { code, label: kindLabel(code) },
    severity: stage === "empty" ? "severe" : "moderate",
    urgency: stage === "empty" ? "immediate" : "expected",
    response: ["assess"],
    areas: [],
    about: balance.channels.map((channel) => ({ system: CHANNEL_SUBJECT, id: channel, label: channel })),
    ...text[stage],
    parameters: {
      stage: [stage],
      floor: floor === undefined ? floors.map(String) : [String(floor)],
      ...(read === undefined ? {} : { balance: [String(read.balance)], currency: [read.currency] }),
      age: [String(at - (read?.at ?? balance.since))],
    },
  };
}

// The text of a share of a limit, as a whole percent: for example `80 %`.
function percent(share: number): string {
  return `${String(Math.round(share * 100))} %`;
}

// The condition of one stage of the use of a hard limit. A line `level` has its level. The stage `unread` has no level.
function useCondition(use: LimitUse, stage: Exclude<UseStage, "token">, at: Instant, level?: number): Condition {
  const { id, provider, title, levels, read } = use;
  const money = (amount: number): string => `${amount.toFixed(2)} ${read?.currency ?? ""}`;
  const last = read === undefined ? `the start of the watch at ${new Date(use.since).toISOString()}` : new Date(read.at).toISOString();
  const text: Readonly<Record<Exclude<UseStage, "token">, { readonly headline: string; readonly description: string }>> = {
    level: {
      headline: `${title}: the use of ${read?.month ?? "the month"} reached ${percent(level ?? 0)} of the limit of ${money(read?.limit ?? 0)}.`,
      description:
        (level ?? 0) >= 1
          ? "The provider stops the paid use until the next month. Raise the limit only if the use is necessary."
          : `The used amount is ${money(read?.used ?? 0)}. At the limit, the provider stops the paid use until the next month.`,
    },
    unread: {
      headline: `The use of ${title} has no read since ${last}.`,
      description: "The watch cannot see a level of the limit. Examine the key of the account and the network.",
    },
  };
  const code = `${USE_KIND}.${stage}`;
  return {
    // A new used amount is not a fact. Thus each level gives one alert in a month, and no update.
    facts: { id, stage, ...(level === undefined ? {} : { level, ...(read === undefined ? {} : { month: read.month }) }) },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    areas: [],
    about: [{ system: LIMIT_SUBJECT, id, label: title }],
    ...text[stage],
    parameters: {
      stage: [stage],
      provider: [provider],
      level: level === undefined ? levels.map(String) : [String(level)],
      ...(read === undefined ? {} : { used: [String(read.used)], limit: [String(read.limit)], currency: [read.currency], month: [read.month] }),
      age: [String(at - (read?.at ?? use.since))],
    },
  };
}

// The condition of a token that ends soon (AL-231). The end is a fact. Thus a renewed token ends the line, and the days that pass give no update.
function useTokenCondition(key: string, ends: Instant, uses: readonly LimitUse[]): Condition {
  const code = `${USE_KIND}.token`;
  const titles = [...new Set(uses.map((use) => use.title))];
  return {
    facts: { key, stage: "token", ends },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["prepare"],
    areas: [],
    about: uses.map((use) => ({ system: LIMIT_SUBJECT, id: use.id, label: use.title })),
    headline: `The token ${key} ends at ${new Date(ends).toISOString()}.`,
    description: `After that time, no read of the use passes: ${titles.join(", ")}. Make a new token, and put it in the secret store.`,
    parameters: { stage: ["token"], token: [key], ends: [new Date(ends).toISOString()], provider: [...new Set(uses.map((use) => use.provider))] },
  };
}

// The text of a joint down time: minutes with one decimal, for example `13.6 min`.
function minutesText(size: Duration): string {
  return `${(size / 60_000).toFixed(1)} min`;
}

// The up share of a window as a percent with two decimals, for example `91.90%` (AL-261). The share of the measure has the same rule.
function shareText(down: Duration, window: Duration): string {
  return `${((1 - down / window) * 100).toFixed(2)}%`;
}

// The text of a window: whole days, or else whole hours. 7 days of milliseconds is `7 days`.
function windowText(size: Duration): string {
  const day = 24 * 3_600_000;
  return size % day === 0 ? countOf(size / day, "day") : `${String(Math.round(size / 3_600_000))} h`;
}

// The condition of one stage of the joint down time of the copies (AL-148).
function jointCondition(joint: JointDown, stage: JointStage, at: Instant): Condition {
  const { window, limit, read } = joint;
  const last = read === undefined ? `the start of the watch at ${new Date(joint.since).toISOString()}` : new Date(read.at).toISOString();
  const text: Readonly<Record<JointStage, { readonly headline: string; readonly description: string }>> = {
    over: {
      headline: `No copy could tell the person for ${read === undefined ? "too long" : `${minutesText(read.down)}, an up share of ${shareText(read.down, window)},`} in the last ${windowText(window)}. The limit is ${minutesText(limit)}.`,
      description: "The shared check of the copies was down for longer than the limit. Find the cause of each down span. When the copies share a cause, add or move a copy.",
    },
    unread: {
      headline: `The joint down time of the copies has no read since ${last}.`,
      description: "The watch cannot see a long down time of the copies. Examine the key of the management API and the network.",
    },
  };
  const code = `${JOINT_KIND}.${stage}`;
  return {
    // A new down time is not a fact. Thus each stage gives one alert, and no update.
    facts: { stage },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    areas: [],
    about: [{ system: COPY_SUBJECT, id: "all", label: "All copies" }],
    ...text[stage],
    parameters: {
      stage: [stage],
      window: [String(window)],
      limit: [String(limit)],
      ...(read === undefined ? {} : { down: [String(read.down)], spans: [String(read.spans)], share: [String(1 - read.down / window)] }),
      age: [String(at - (read?.at ?? joint.since))],
    },
  };
}

// The condition of one stage of the drift check of a copy host (AL-139). A check with no read keeps the facts of its open line.
function driftCondition(check: DriftCheck, stage: DriftStage, at: Instant, open?: SystemLine): Condition {
  const { name, maxAge, read } = check;
  const last = read === undefined ? `the start of the watch at ${new Date(check.since).toISOString()}` : new Date(read.at).toISOString();
  const kept = read === undefined && open !== undefined ? (JSON.parse(open.facts) as Readonly<Record<string, unknown>>) : undefined;
  const shown = (read?.steps ?? []).slice(0, DRIFT_STEPS_SHOWN);
  const more = (read?.changes ?? 0) - shown.length;
  const list = shown.length === 0 ? "" : `: ${shown.join(", ")}${more > 0 ? ` and ${String(more)} more` : ""}`;
  const text: Readonly<Record<DriftStage, { readonly headline: string; readonly description: string }>> = {
    changed: {
      headline: read === undefined ? `The host check ${name} found a change at its last read.` : `The host check ${name} found ${countOf(read.changes, "change")}${list}.`,
      description: "The host does not agree with its code. Examine each change. Then apply the code to the host, or change the code.",
    },
    unread: {
      headline: `The host check ${name} has no good read since ${last}.`,
      description: "The watch cannot see a drift of the host. Examine the command of the check, its access to the host and its time limit.",
    },
  };
  const code = `${DRIFT_KIND}.${stage}`;
  return {
    // A new list of changes is a new fact, thus it gives an update. The stage unread gives one alert, and no update.
    facts: stage === "changed" ? (kept ?? { stage, changes: read?.changes ?? 0, steps: [...(read?.steps ?? [])] }) : { stage },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    areas: [],
    about: [{ system: COPY_SUBJECT, id: name, label: `Host check ${name}` }],
    ...text[stage],
    parameters: {
      stage: [stage],
      check: [name],
      maxAge: [String(maxAge)],
      ...(read === undefined ? {} : { changes: [String(read.changes)], steps: [...read.steps] }),
      age: [String(at - (read?.at ?? check.since))],
    },
  };
}

function redundancyCondition(state: RedundancyState, stage: RedundancyStage): Condition {
  const { function: part, down } = state;
  const points = [...state.points].sort((a, b) => compareCodeUnits(a.id, b.id));
  const names = (parts: readonly { readonly name: string }[]): string => (parts.length === 0 ? "no part" : parts.map((item) => item.name).join(", "));
  const text: Readonly<Record<RedundancyStage, { readonly headline: string; readonly description: string }>> = {
    single: {
      headline: `${part.name} has a single point of failure: ${names(points)}.`,
      description: `The open incidents tell that these parts are down: ${names(down)}. A failure of ${points.length === 1 ? "this point" : "one of these points"} alone stops ${part.name}.`,
    },
    stopped: {
      headline: `${part.name} does not work.`,
      description: `The open incidents tell that these parts are down: ${names(down)}. No path of ${part.name} is left.`,
    },
  };
  const code = `${REDUNDANCY_KIND}.${stage}`;
  return {
    // The list of the down parts is not a fact: a new down part that leaves the same points gives no update.
    facts: { function: part.id, stage, points: points.map((item) => item.id) },
    kind: { code, label: kindLabel(code) },
    severity: stage === "stopped" ? "severe" : "moderate",
    urgency: stage === "stopped" ? "immediate" : "expected",
    response: ["assess"],
    areas: [],
    about: [{ system: FUNCTION_SUBJECT, id: part.id, label: part.name }],
    ...text[stage],
    parameters: { stage: [stage], points: points.map((item) => item.id), down: down.map((item) => item.id).sort(compareCodeUnits) },
  };
}

function copyCondition(watch: CopyWatch, stage: CopyStage, at: Instant): Condition {
  const { copy, read } = watch;
  const last = read === undefined ? `the start of the watch at ${new Date(watch.since).toISOString()}` : new Date(read.at).toISOString();
  const skew = read === undefined ? "" : `${(Math.abs(read.skew) / 1000).toFixed(1)} s`;
  const text: Readonly<Record<CopyStage, { readonly headline: string; readonly description: string; readonly instruction: string }>> = {
    skew: {
      headline: `The clock of the copy ${copy} differs from the clock of this copy by ${skew}.`,
      description: `The rank wait holds a difference of ${(watch.skewLimit / 1000).toFixed(1)} s or less. A larger difference can let two copies send the same alert.`,
      instruction: "Examine the time settings and the time server of each computer.",
    },
    config: {
      headline: `The copy ${copy} has a different configuration.`,
      description: "The copies can route one alert in two ways. Then a person can get an alert from each copy, or on a different channel.",
      instruction: "Give each copy the same file config.json. Then restart each copy.",
    },
    unread: unreadText(copy, last, stage === "unread" ? watch.billing?.state : undefined),
    unsteady: {
      headline: `The copy ${copy} is not steady since ${new Date(watch.unsteadySince ?? watch.since).toISOString()}.`,
      description: "The other copy starts again and again, and it stops before it is steady. It sends no alert. Thus this copy is the only copy that sends.",
      instruction: "Examine the memory and the start log of the other computer.",
    },
    dark: {
      headline: `The copy ${copy} started no fetch round since ${new Date(watch.fetched ?? watch.since).toISOString()}.`,
      description: "The imports of the other copy stopped. It sends no alert from its sources. Thus this copy is the only copy that fetches.",
      instruction: "Examine the power settings, the sleep settings and the event loop of the other computer.",
    },
    memory: {
      headline: `The free memory of the host of the copy ${copy} is ${copyMib(watch.memory?.available)}, under its floor of ${copyMib(watch.memory?.floor)}.`,
      description: "The host can swap and stop the copy at its liveness check. Then this copy is the only copy that sends.",
      instruction: "Examine the memory of the other computer and its large processes.",
    },
  };
  const code = `${COPY_KIND}.${stage}`;
  // The billing state `on` keeps the text of a down copy, thus it is not a fact. A stop or a failed read changes the text (AL-70).
  const billing = stage === "unread" ? watch.billing?.state : undefined;
  return {
    // A new difference or a new age is not a fact. Thus each stage gives one alert, and no update. A new billing state gives an update.
    facts: { copy, stage, ...(billing === "stopped" || billing === "unread" ? { billing } : {}) },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    areas: [],
    about: [{ system: COPY_SUBJECT, id: copy, label: `Copy ${copy}` }],
    ...text[stage],
    parameters: {
      stage: [stage],
      ...(read === undefined ? {} : { skew: [String(read.skew)], sameConfig: [String(read.sameConfig)] }),
      age: [String(at - (read?.at ?? watch.since))],
      ...(billing === undefined ? {} : { billing: [billing] }),
      ...(stage === "dark" && watch.fetched !== undefined ? { fetched: [String(watch.fetched)] } : {}),
      ...(stage === "dark" && watch.period !== undefined ? { period: [String(watch.period)] } : {}),
      ...(stage === "memory" && watch.memory !== undefined ? { available: [String(watch.memory.available)], floor: [String(watch.memory.floor)] } : {}),
    },
  };
}

// A count of bytes in MiB for the text of a copy (AL-312). A watch with no memory gives "an unknown size".
function copyMib(bytes: number | undefined): string {
  return bytes === undefined ? "an unknown size" : `${String(Math.round(bytes / MIB))} MiB`;
}

// The text of the stage `unread` of a copy, with the billing state of its host when the watch has it (AL-70).
function unreadText(copy: string, last: string, billing: CopyBillingState | undefined): { readonly headline: string; readonly description: string; readonly instruction: string } {
  const unread = `No read of the copy ${copy} passed since ${last}.`;
  const description = "This copy cannot see the sends of the other copy. Thus the two copies can both send each alert.";
  if (billing === "stopped") {
    return {
      headline: `The copy ${copy} is down because of a billing stop of its host. ${unread}`,
      description: `The account of the host of the copy stopped its billing, thus the host stopped. ${description}`,
      instruction: "Examine the billing account of the host. Start the billing again, then start the copy.",
    };
  }
  return {
    headline: billing === "unread" ? `${unread} The billing state of its host is unread.` : unread,
    description,
    instruction: "Examine the other computer and the network between the copies.",
  };
}

function clockCondition(step: ClockStep): Condition {
  const code = `${CLOCK_KIND}.step`;
  return {
    // Each step is a new fact, thus a second step in the window gives an update.
    facts: { at: step.at, size: step.size },
    kind: { code, label: kindLabel(code) },
    severity: "minor",
    urgency: "past",
    response: ["assess"],
    onset: step.at,
    areas: [],
    about: [{ system: CLOCK_SUBJECT, id: "wall", label: "Wall clock" }],
    headline: `The wall clock stepped ${step.size < 0 ? "back" : "forward"} by ${stepSizeText(step.size)}.`,
    description: "The alert system moved its own times by the step, thus each timer keeps its time. The times of the sources and the channels did not move.",
    instruction: "Examine the time settings and the time server of the computer.",
    parameters: { size: [String(step.size)] },
  };
}

// A loss of events can repeat a send or lose an acknowledgment, thus it gets `notice`. A recovery with no loss gets `digest`.
function logCondition(recovery: LogRecovery): Condition {
  const code = `${LOG_KIND}.recovered`;
  const lossy = !recovery.whole || recovery.lost > 0;
  const positions = recovery.lost > 0 ? ` (${String(recovery.lost)} positions)` : "";
  const kept = lossy
    ? `It kept ${String(recovery.kept)} events, and it could not read each part of the file${positions}. A lost event can repeat a send or lose an acknowledgment.`
    : `It kept each of the ${String(recovery.kept)} events.`;
  return {
    facts: { at: recovery.at, quarantine: recovery.quarantine, kept: recovery.kept, lost: recovery.lost, whole: recovery.whole },
    kind: { code, label: kindLabel(code) },
    severity: lossy ? "moderate" : "minor",
    urgency: lossy ? "expected" : "past",
    response: ["assess"],
    onset: recovery.at,
    areas: [],
    about: [{ system: LOG_SUBJECT, id: "runtime", label: "Log of the runtime" }],
    headline: "The log file of the alert system was broken.",
    description: `The alert system moved the broken file into the quarantine folder ${recovery.quarantine}, and it started a new log. ${kept}`,
    instruction: "Examine the disk of the computer. Keep the quarantine folder until you know the cause.",
    parameters: { quarantine: [recovery.quarantine], kept: [String(recovery.kept)], lost: [String(recovery.lost)], whole: [String(recovery.whole)] },
  };
}

// A broken file can lose events at the next start, thus a failed check gets the same grade as a recovery with a loss.
function integrityCondition(integrity: LogIntegrity): Condition {
  const code = `${LOG_KIND}.check`;
  const problems = integrity.problems.slice(0, INTEGRITY_PROBLEMS);
  return {
    facts: { at: integrity.at, problems },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    onset: integrity.at,
    areas: [],
    about: [{ system: LOG_SUBJECT, id: "runtime", label: "Log of the runtime" }],
    headline: "The integrity check of the log file of the alert system failed.",
    description: `The check found ${String(integrity.problems.length)} problems in the log file. The file did not move. The first problem: ${problems[0] ?? "none"}`,
    instruction: "Start the runtime again. The start checks the file, and it recovers a broken file. Then examine the disk of the computer.",
    parameters: { problems: [String(integrity.problems.length)] },
  };
}

// The count of the problems of a failed integrity check that its report keeps.
const INTEGRITY_PROBLEMS = 10;

// The class of an open line of the blocks of the event loop, or 0 for no line.
function lineClass(line: SystemLine | undefined): Duration {
  if (line === undefined) return 0;
  const { class: found } = JSON.parse(line.facts) as { readonly class?: unknown };
  return typeof found === "number" ? found : 0;
}

// A block delays each send of the runtime, and a longer block can stop the runtime. Thus it gets `notice` (AL-88). Only the
// class of the longest block is a fact. Thus a second block of the same class in the window gives no update. The class of an
// open line does not fall when its longest block leaves the window. Thus only a longer block gives an update.
function loopCondition(blocks: readonly LoopBlock[], copy: string | undefined, held: Duration): Condition {
  const code = `${LOOP_KIND}.block`;
  const longest = blocks.reduce((found, block) => (block.size > found.size ? block : found));
  // The cause is not a fact: thus a new cause of the same class gives no update (AL-180).
  const cause = blockCauseText(longest);
  const measures = {
    ...(longest.cpu === undefined ? {} : { cpu: [String(longest.cpu)] }),
    ...(longest.faults === undefined ? {} : { faults: [String(longest.faults)] }),
    ...(longest.gc === undefined ? {} : { gc: [String(longest.gc)] }),
  };
  return {
    facts: { class: Math.max(held, blockClass(longest.size)) },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    onset: blocks[0]?.at ?? longest.at,
    // A block is over at its record, and the line stays open for its window. Thus the sum of the blocks is the time of the fault.
    lasted: blocks.reduce((sum, block) => sum + block.size, 0),
    areas: [],
    about: [{ system: COPY_SUBJECT, id: copy ?? "this", label: copy === undefined ? "This copy" : `Copy ${copy}` }],
    headline: `The event loop of the runtime was blocked for ${blockSizeText(longest.size)}.`,
    description: `In the last hour, the event loop of the runtime was blocked ${countOf(blocks.length, "time")} for 1 s or more. During a block, the runtime sends no alert and answers no probe.${cause === undefined ? "" : ` In the longest block: ${cause}`}`,
    instruction: "Examine the memory, the disk and the processor load of the computer. A longer block can stop the runtime.",
    parameters: { longest: [String(longest.size)], at: [String(longest.at)], count: [String(blocks.length)], ...measures },
  };
}

// The subject of a fact of this copy: the copy by its id, or this copy when the copy has no id.
function copySubject(copy: string | undefined): Subject {
  return { system: COPY_SUBJECT, id: copy ?? "this", label: copy === undefined ? "This copy" : `Copy ${copy}` };
}

// The start of the span of an open line of the low memory, from its facts, or `undefined`.
function openSince(line: SystemLine): Instant | undefined {
  const { since } = JSON.parse(line.facts) as { readonly since?: unknown };
  return typeof since === "number" ? since : undefined;
}

// The stop of an open line of the stops for lack of memory while it is in `MEMORY_KILL_WINDOW` before `at`, or `undefined`.
function openKill(line: SystemLine | undefined, at: Instant): MemoryKill | undefined {
  if (line === undefined) return undefined;
  const facts = JSON.parse(line.facts) as { readonly at?: unknown; readonly count?: unknown };
  if (typeof facts.at !== "number" || typeof facts.count !== "number") return undefined;
  return at - facts.at < MEMORY_KILL_WINDOW ? { at: facts.at, count: facts.count } : undefined;
}

// Low memory slows the runtime, and the kernel can stop it. Thus it gets `notice` (AL-285). Only the start of the span is a
// fact. Thus a change of the free memory in the span gives no update.
function memoryLowCondition(watch: MemoryWatch, copy: string | undefined, since: Instant): Condition {
  const code = `${COPY_KIND}.memory`;
  const mib = (bytes: number): string => `${String(Math.round(bytes / MIB))} MiB`;
  const free = watch.read === undefined ? "" : ` The last read was ${mib(watch.read.available)}.`;
  return {
    facts: { since },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    onset: since,
    areas: [],
    about: [copySubject(copy)],
    headline: `The free memory of the host of ${copy === undefined ? "this copy" : `the copy ${copy}`} is below ${mib(watch.floor)} since ${new Date(since).toISOString()}.`,
    description: `The free memory stayed below its floor for ${stepSizeText(watch.hold)} or more.${free} With too little memory, the runtime slows, and the kernel can stop it.`,
    instruction: "Examine the processes and the swap of the computer. Stop a large process, or give the computer more memory.",
    parameters: { floor: [String(watch.floor)], ...(watch.read === undefined ? {} : { available: [String(watch.read.available)] }) },
  };
}

// A stop for lack of memory can stop the runtime or a process that it needs. Thus it gets `notice` (AL-285). Each growth of the
// count is a new fact. Thus a second stop in the window gives an update.
function memoryKillCondition(kill: MemoryKill, copy: string | undefined): Condition {
  const code = `${COPY_KIND}.oom`;
  return {
    facts: { at: kill.at, count: kill.count },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    onset: kill.at,
    areas: [],
    about: [copySubject(copy)],
    headline: `The kernel of the host of ${copy === undefined ? "this copy" : `the copy ${copy}`} stopped a process for lack of memory.`,
    description: `The count of the out-of-memory stops of the host became ${String(kill.count)} at ${new Date(kill.at).toISOString()} or before. The stopped process can be the runtime.`,
    instruction: "Examine the kernel log of the computer for the stopped process. Then examine the memory of the computer.",
    parameters: { count: [String(kill.count)], at: [String(kill.at)] },
  };
}

// The count of the bytes in one mebibyte.
const MIB = 1024 * 1024;

// The text of each cause of a dark span (AL-236).
const DARK_CAUSE_TEXT: Readonly<Record<DarkCause, string>> = {
  fetch: "no fetch round started",
  step: "the wall clock stepped forward, as at the end of a sleep of a Linux host",
  block: "the event loop was blocked, as in a sleep of a Windows host",
};

// A dark copy sent no alert from its own sources in the span. The span ended, thus it gets `past`. The start of the latest
// span is the only fact. Thus a new span gives an update, and a change of the causes of the same span gives no update.
function darkCondition(spans: readonly DarkSpan[], copy: string | undefined): Condition {
  const code = `${COPY_KIND}.dark`;
  const latest = spans[spans.length - 1]!;
  const from = new Date(latest.at).toISOString();
  const to = new Date(latest.at + latest.size).toISOString();
  const causes = latest.causes.map((cause) => DARK_CAUSE_TEXT[cause]).join(", and ");
  const total = spans.reduce((sum, span) => sum + span.size, 0);
  return {
    facts: { at: latest.at },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "past",
    response: ["assess"],
    onset: latest.at,
    areas: [],
    about: [{ system: COPY_SUBJECT, id: copy ?? "this", label: copy === undefined ? "This copy" : `Copy ${copy}` }],
    headline: `This copy did not fetch from ${from} to ${to}.`,
    description: `In the span, ${causes}. This copy sent no alert from its sources in the span. The receipts can show no gap, because the imports of another copy fill them. In the last day, this copy was dark ${countOf(spans.length, "time")}.`,
    instruction: "Examine the power settings and the sleep settings of the computer. A host that sleeps sends no alert.",
    parameters: {
      at: [String(latest.at)],
      size: [String(latest.size)],
      causes: [...latest.causes],
      count: [String(spans.length)],
      total: [String(total)],
    },
  };
}

// A family with no entry stops a feature, not a send. Thus it gets `notice` at most.
function storeCondition(fill: StoreFill, titles: ReadonlyMap<SourceId, string>): Condition {
  const code = `${STORE_KIND}.empty`;
  const minutes = Math.round(fill.within / 60_000);
  return {
    // A new count or a new start is not a fact. Thus a restart gives no update and no new alert.
    facts: { store: fill.store, family: fill.family },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    areas: [],
    about: [
      { system: STORE_SUBJECT, id: `${fill.store}/${fill.family}`, label: `Store ${fill.store}, family ${fill.family}` },
      ...fill.sources.map((source) => ({ system: SOURCE_SUBJECT, id: source, label: titles.get(source) ?? source })),
    ],
    headline: `The store ${fill.store} has no entry of the family ${fill.family} ${String(minutes)} minutes after the start.`,
    description: "The store did not fill in the time. Its sources can be down, or the store gets no turn to fetch. Each feature that reads the family works without it.",
    instruction: "Examine the health of the sources of the store and the log of its refreshes.",
    parameters: { entries: [String(fill.entries)], within: [String(fill.within)] },
  };
}

const ROUTES_LINE = `${ROUTE_FAMILY}/${ROUTE_STORE}`;

// The routes keep each send: the line only tells of the risk to the start, thus it gets `notice` at most (AL-154). The counts
// are not facts. Thus a change of a count gives no update, and the line ends when the count falls below the limit.
function routesCondition(load: RouteLoad): Condition {
  const code = `${STORE_KIND}.routes`;
  return {
    facts: { store: ROUTE_STORE, family: ROUTE_FAMILY },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    areas: [],
    about: [{ system: STORE_SUBJECT, id: `${ROUTE_STORE}/${ROUTE_FAMILY}`, label: `Store ${ROUTE_STORE}, family ${ROUTE_FAMILY}` }],
    headline: `The delivery has ${countOf(load.routes, "route")}, at or over its limit of ${countOf(load.limit, "route")}.`,
    description: "A route is one live incident for one person. The heap of a start grows with the count of the routes. Over the limit, a start can fill its heap. Each send still goes.",
    instruction: "Remove the persons and the watched places that you do not use, or move the copies to hosts with more memory.",
    parameters: { routes: [String(load.routes)], limit: [String(load.limit)] },
  };
}

// A full store keeps out only the entries of low priority, thus it gets `notice` at most (AL-145). The counts are not facts.
// Thus a change of a count gives no update, and the line ends when the store has space and no entry waits.
function boundCondition(bound: StoreBound, titles: ReadonlyMap<SourceId, string>): Condition {
  const code = `${STORE_KIND}.full`;
  return {
    facts: { store: bound.store, family: bound.family },
    kind: { code, label: kindLabel(code) },
    severity: "moderate",
    urgency: "expected",
    response: ["assess"],
    areas: [],
    about: [
      { system: STORE_SUBJECT, id: `${bound.store}/${bound.family}`, label: `Store ${bound.store}, family ${bound.family}` },
      ...bound.sources.map((source) => ({ system: SOURCE_SUBJECT, id: source, label: titles.get(source) ?? source })),
    ],
    headline: `The store ${bound.store} is at its bound of ${countOf(bound.limit, "entry", "entries")} of the family ${bound.family}.`,
    description: `The store has ${countOf(bound.entries, "entry", "entries")}. The new entries of low priority wait outside it: ${bound.waiting.toLocaleString("en")} at this time. Each entry at a watched place and each update of a known entry still goes in.`,
    instruction: "Examine the sources of the new entries. A source with a flood of entries can be broken.",
    parameters: { entries: [String(bound.entries)], limit: [String(bound.limit)], waiting: [String(bound.waiting)] },
  };
}

// The cancel of a line: an all clear of the same kind, areas and subjects.
function cancelOf(line: SystemLine): Condition {
  return {
    facts: { cancel: line.key },
    kind: line.kind,
    severity: "minor",
    urgency: "past",
    response: ["allclear"],
    areas: line.areas,
    about: line.about,
    ...(line.addresses === undefined ? {} : { addresses: line.addresses }),
    headline: `${line.kind.label}: the condition ended.`,
    parameters: {},
  };
}

function observationOf(name: string, op: Operation, facts: Condition["facts"], at: Instant): Observation {
  const contentType = "application/json";
  const body = canonicalJson({ name, op, facts }, { form: "json" });
  return { id: observationId({ source: SYSTEM_SOURCE, contentType, body }), source: SYSTEM_SOURCE, fetched: at, contentType, body, transport: { latency: 0 } };
}

interface Envelope {
  readonly key: string;
  readonly op: Operation;
  readonly references: readonly string[];
  readonly at: Instant;
  readonly observation: Observation["id"];
}

function reportOf(draft: Condition, envelope: Envelope): Report {
  const { key, op, references, at, observation } = envelope;
  return {
    id: reportId({ source: SYSTEM_SOURCE, key, sent: at }),
    source: SYSTEM_SOURCE,
    origin: SYSTEM_SOURCE,
    key,
    references,
    correlation: [],
    status: "system",
    op,
    kind: draft.kind,
    categories: ["system"],
    severity: draft.severity,
    urgency: draft.urgency,
    certainty: "observed",
    response: draft.response,
    sent: at,
    received: at,
    ...(draft.onset === undefined ? {} : { onset: draft.onset }),
    ...(draft.expires === undefined ? {} : { expires: draft.expires }),
    areas: draft.areas,
    about: draft.about,
    ...(draft.addresses === undefined ? {} : { addresses: draft.addresses }),
    sender: "alerts",
    headline: draft.headline,
    ...(draft.description === undefined ? {} : { description: draft.description }),
    ...(draft.instruction === undefined ? {} : { instruction: draft.instruction }),
    observation,
    parameters: draft.parameters,
  };
}
