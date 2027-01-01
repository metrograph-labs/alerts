/**
 * This module holds the view of the system at one time: a pure function of the state, the
 * configuration and the time. It applies each fold of the core at the time that the runtime gives. It
 * reads no clock. The view tells the next time when a timer of a fold ends, and the runtime makes the
 * view again at that time.
 */
import {
  DEFAULT_COVERAGE_POLICY,
  DEFAULT_LINK_POLICY,
  DEFAULT_SYSTEM_HOLDS,
  advanceHealth,
  balanceUnreadAt,
  carriages,
  CLOCK_STEP_WINDOW,
  copyDarkAt,
  copyMemoryAt,
  copyUnreadAt,
  copyUnsteadyAt,
  darkEndAt,
  darkSpans,
  pollPeriod,
  drillMissesTold,
  drillWatchAt,
  jointUnreadAt,
  driftUnreadAt,
  sharedHandoverAt,
  sourceClearAt,
  LOG_RECOVERY_WINDOW,
  MEMORY_KILL_WINDOW,
  memoryLowAt,
  LOOP_BLOCK_WINDOW,
  coverage,
  coverageHoldAt,
  coverageLosses,
  coverageStops,
  downSince,
  incidents,
  latenessStep,
  lateSources,
  limitRule,
  linkRule,
  recentBlocks,
  recentKill,
  recentRecovery,
  recentStep,
  startHealth,
  statusStep,
  coverageCandidates,
  storeEmptyAt,
  systemReports,
  threats,
  useTokenNoticeAt,
  useUnreadAt,
  type AssessPolicy,
  type Coverage,
  type CoverageCandidates,
  type ChannelDownConfig,
  type ChannelQuota,
  type ChannelSnapshot,
  type CopyWatch,
  type DrillSnapshot,
  type DrillWatch,
  type JointDown,
  type LogIntegrity,
  type MemoryWatch,
  type DriftCheck,
  type Exhaustion,
  type HeldPerson,
  type StalePlace,
  type ProviderBalance,
  type CoveragePolicy,
  type DelayLimitOptions,
  type Expectation,
  type Incident,
  type Instant,
  type HealthStep,
  type Lateness,
  type LatenessFolds,
  type LimitRule,
  type LimitUse,
  type LinkPolicy,
  type ObserveCondition,
  type RouteLoad,
  type SourceDescriptor,
  type Duration,
  type SourceId,
  type SourceClearConfig,
  type SourceHealth,
  type StatusTracks,
  type StatusWatch,
  type StoreBound,
  type StoreFill,
  type SystemHold,
  type SystemStep,
  type WatchedPlace,
} from "@mark1russell7/alerts";
import { placeContaining } from "./containing.ts";
import { chainStates, type Chain } from "./chain.ts";
import { envelope, type SystemEvent } from "./events.ts";
import type { FoldContext, RuntimeState } from "./state.ts";

/**
 * The quantile and the level of the two limits of each expectation. In normal work, 1 copy in 100 or
 * fewer comes after the limit of the delay. A run of misses makes a source late by chance in 1 case
 * in 20 or fewer. The count of misses of a snapshot source uses the same tolerance (`missesDecision`).
 */
export const DELAY_LIMITS: DelayLimitOptions = { quantile: 0.99, level: 0.95 };

/** The configuration of the views. The private configuration gives the places. */
export interface ViewConfig extends FoldContext {
  /** The whole descriptors of the sources. The fold reads only their fields of `HealthSource`. */
  readonly sources: readonly SourceDescriptor[];
  readonly places: readonly WatchedPlace[];
  /** The taxonomy codes or prefixes of the coverage at each place. */
  readonly kinds: readonly string[];
  /** The sources that carry the reports of other sources. */
  readonly expectations: readonly Expectation[];
  /** The quantile and the level of the two limits of each expectation: the delay and the count of misses. They come from the log. */
  readonly delay: DelayLimitOptions;
  readonly coverage?: CoveragePolicy;
  /** The policy of the link rule of the merge. The default is `DEFAULT_LINK_POLICY`. The delivery uses the same policy. */
  readonly link?: LinkPolicy;
  /** The policy of a down channel (AL-65). Each absent field has its default of the core. */
  readonly channelDown?: ChannelDownConfig;
  /** The policy of the end of the line of a down source (AL-75). Each absent field has its default of the core. */
  readonly sourceClear?: SourceClearConfig;
  /** The hold time of a loss of the coverage with no active threat. The default is `DEFAULT_COVERAGE_HOLD` of the core. */
  readonly coverageHold?: Duration;
  /** The rules of the hold times of the notices of the system. They come before the default rules of the core (`DEFAULT_SYSTEM_HOLDS`). */
  readonly systemHolds?: readonly SystemHold[];
  /** The stack of the alert chain (AL-90). With it, each view gives the state of each function of the chain to the system reports. */
  readonly chain?: Chain;
  /** The persons with status messages. Without them, the copy makes no status, and each open line of a status stays open. */
  readonly statuses?: readonly StatusWatch[];
  /** The assessment policy of the status messages. It is the policy of the delivery. */
  readonly assess?: AssessPolicy;
}

/** The view of the system at one time. */
export interface SystemView {
  readonly at: Instant;
  readonly health: readonly SourceHealth[];
  readonly incidents: readonly Incident[];
  readonly lateness: readonly Lateness[];
  readonly coverage: readonly Coverage[];
  /** The sources that cover each kind at each place, whatever their health, in the order of `coverage` (AL-196). */
  readonly candidates: readonly CoverageCandidates[];
  /** The step of the system reports. Its reports are new when the state of the system changed. */
  readonly step: SystemStep;
  /** The tracks of the calm times of the status messages. The next view reads them. */
  readonly statusTracks?: StatusTracks;
  /** The next time when a timer of the health, of the lateness or of an incident ends. */
  readonly wakeAt?: Instant;
  /** The folds of the lateness at `at`. The next view continues them. They change only the cost of the next view. The lateness stays the same. */
  readonly folds: LatenessFolds;
}

// The candidates depend only on the sources, the places and the kinds. Thus a view keeps them while these lists stay the same.
const CANDIDATES = new WeakMap<readonly WatchedPlace[], WeakMap<readonly SourceDescriptor[], { readonly kinds: readonly string[]; readonly list: readonly CoverageCandidates[] }>>();

function candidatesOf(config: Pick<ViewConfig, "sources" | "places" | "kinds">): readonly CoverageCandidates[] {
  const bySources = CANDIDATES.get(config.places) ?? new WeakMap();
  CANDIDATES.set(config.places, bySources);
  const known = bySources.get(config.sources);
  if (known !== undefined && known.kinds === config.kinds) return known.list;
  const list = coverageCandidates({ sources: config.sources, places: config.places, kinds: config.kinds, containing: placeContaining });
  bySources.set(config.sources, { kinds: config.kinds, list });
  return list;
}

// One rule for each policy of the limits. Thus the folds of one view continue in the next view, because their rule is the same function.
const RULES = new WeakMap<DelayLimitOptions, LimitRule>();

function ruleOf(options: DelayLimitOptions): LimitRule {
  const known = RULES.get(options);
  if (known !== undefined) return known;
  const rule = limitRule(options);
  RULES.set(options, rule);
  return rule;
}

/** The parts of the view that do not come from the log: the counts and the watches at the time of the view. */
export interface SystemParts {
  /** The counts of the channels at the time of the view. With no quotas, each open line of a quota stays open. */
  readonly quotas?: readonly ChannelQuota[];
  /** The watches of the provider accounts. With no balances, each open line of a balance stays open. */
  readonly balances?: readonly ProviderBalance[];
  /** The watches of the use of the hard limits (AL-111). With no uses, each open line of a use stays open. */
  readonly uses?: readonly LimitUse[];
  /**
   * The watch of the joint down time of the copies (AL-148). The value `null` tells that the copy has no watch: each open line
   * of the joint down time ends. With no field, each open line stays open.
   */
  readonly joint?: JointDown | null;
  /**
   * The drift checks of the copy hosts (AL-139). The value `null` tells that the copy has no drift watch: each open line of a
   * drift ends. With no field, each open line stays open.
   */
  readonly drift?: readonly DriftCheck[] | null;
  /** The watches of the other copies of the system. With no copies, each open line of a copy stays open. */
  readonly copies?: readonly CopyWatch[];
  /** The id of this copy. With the watches of the other copies, it chooses the copy that reports a low balance (`reportsShared`). */
  readonly copy?: string;
  /** The folds of the last view (`latenessStep`). With no folds, each fold starts again. The view is the same. */
  readonly folds?: LatenessFolds;
  /** The drills of this copy (`drillStep`). With no drills, each open line of a drill stays open. */
  readonly drills?: readonly DrillSnapshot[];
  /** The drills of other copies in the watch of this copy (`watchedDrills`). With no list, each open line of a watch stays open. */
  readonly drillWatches?: readonly DrillWatch[];
  /**
   * The exhausted escalations of the last delivery step (`DeliveryStep.exhausted`, AL-21). With no list, each open line
   * of an exhaustion stays open. Thus a restart does not cancel an alert before its first delivery step.
   */
  readonly exhausted?: readonly Exhaustion[];
  /**
   * The persons with a hold of the send limit in its window (`heldPersons`, AL-81). With no list, each open line of a
   * hold stays open.
   */
  readonly held?: readonly HeldPerson[];
  /**
   * The channels of this copy, with their runs of failed calls (`ChannelWatch.snapshots`, AL-65). With no list, each open
   * line of a down channel stays open.
   */
  readonly channels?: readonly ChannelSnapshot[];
  /**
   * The conditions of the observe mode of the last pass (`observeConditions`, AL-73). With no list, each open line of
   * the observe mode stays open.
   */
  readonly observing?: readonly ObserveCondition[];
  /** The fills of the families of the stores (AL-86). With no list, each open line of a store stays open. */
  readonly stores?: readonly StoreFill[];
  /** The stores with a bound (AL-145), as the merge state with `REPORT_LIMIT`. With no list, each open line of a bound stays open. */
  readonly bounds?: readonly StoreBound[];
  /** The routes of the last delivery step, with their limit (AL-154). With no field, an open line of the routes stays open. */
  readonly routes?: RouteLoad;
  /** The tracks of the last view (`SystemView.statusTracks`). With no tracks, each calm time starts again. */
  readonly statusTracks?: StatusTracks;
  /** The stale moving places of this copy (AL-40). With no list, each open line of a moving place stays open. */
  readonly stale?: readonly StalePlace[];
  /**
   * The last integrity check of the log of this copy when it failed, or `null` (AL-223). With no field, the open line of
   * a failed check stays open.
   */
  readonly integrity?: LogIntegrity | null;
  /**
   * The memory watch of the host of this copy (AL-285), or `null` when the copy has no watch. With no field, each open line
   * of the memory stays open.
   */
  readonly memory?: MemoryWatch | null;
}

/**
 * This function gives the view of the system at the time `at`.
 *
 * - The quotas are the counts of the channels at `at`. With no quotas, each open line of a quota stays open.
 * - The balances are the watches of the provider accounts. The time when a balance reaches `unread` is a timer too.
 * - The uses are the watches of the hard limits (AL-111). The time when a use reaches `unread` is a timer too.
 * - The joint down time is the watch of the shared check of the copies (AL-148). The time when it reaches `unread` is a timer too.
 * - The drift checks are the daily checks of the copy hosts (AL-139). The time when a check reaches `unread` is a timer too.
 * - The copies are the watches of the other copies. The time when a copy reaches `unread` is a timer too.
 * - The drill watches read the starts of the drills of the other copies. The time of a miss of a start is a timer too.
 * - The latest step of the wall clock in its window is a line. The end of the window is a timer too.
 * - The latest recovery of the log in its window is a line. The end of the window is a timer too.
 * - The memory watch of the host is a line for the low memory and a line for a stop (AL-285). The end of each hold or window is a timer too.
 * - The stack of the alert chain gives the state of each function from the live incidents (AL-90).
 * - The stores are the fills of their families. The end of the window of a family with no entry is a timer too.
 * - The held persons are the holds of the send limit. The time when the last hold of a person leaves the window is a timer too.
 * - The status messages read the incidents, the health and the copies of the view (`statusStep`). Their next time is a timer too.
 * - The folds are the folds of the last view (`latenessStep`). With no folds, each fold starts again. The view is the same.
 */
export function systemView(state: RuntimeState, config: ViewConfig, at: Instant, parts: SystemParts = {}): SystemView {
  const { quotas, balances, uses, joint, drift, copies, copy, folds, drills, drillWatches, exhausted, held, channels, observing, stores, bounds, routes, stale, statusTracks, integrity, memory } = parts;
  const steps = config.sources.map((source) => advanceHealth(state.health[source.id] ?? startHealth(source.id, state.start ?? at), at, source, config.health));
  const health = steps.map((step) => step.health);
  const found = incidents(state.merge, at, { link: linkRule(config.link ?? DEFAULT_LINK_POLICY) });
  const checks = carriages(state.merge, found, config.expectations);
  const { lateness: late, folds: next } = latenessStep(checks, config.expectations, at, ruleOf(config.delay), folds);
  const covered = coverage({ sources: config.sources, health, late: lateSources(late), places: config.places, kinds: config.kinds, containing: placeContaining }, config.coverage);
  const candidates = candidatesOf(config);
  const down = downTimes(config, steps, late);
  const losses = coverageLosses({ sources: config.sources, coverage: covered, candidates, down }, config.coverage);
  const stops = coverageStops({ coverage: covered, candidates, down });
  const holds = config.systemHolds === undefined ? DEFAULT_SYSTEM_HOLDS : [...config.systemHolds, ...DEFAULT_SYSTEM_HOLDS];
  const hold = { holds, stops, ...(config.coverageHold === undefined ? {} : { coverageHold: config.coverageHold }) };
  const status = config.statuses === undefined ? undefined : statusStep({ watches: config.statuses, incidents: found, reports: state.merge.reports, places: config.places, assess: config.assess, sources: config.sources, health, lines: state.lines, copy, copies, tracks: statusTracks }, at);
  // The gaps of a place that are not life-safety and have one grade are one line (AL-241). Thus a new source adds no line for each person.
  const step = systemReports(state.lines, { sources: config.sources, health, coverage: covered, coverageGroups: true, losses, down, candidates, ...hold, threats: threats(found, config.places), lateness: late, ...(quotas === undefined ? {} : { quotas }), ...(balances === undefined ? {} : { balances }), ...(uses === undefined ? {} : { uses }), ...(joint === undefined ? {} : { joint }), ...(drift === undefined ? {} : { drift }), ...(copies === undefined ? {} : { copies }), ...(copy === undefined ? {} : { copy }), ...(drills === undefined ? {} : { drills }), ...(drillWatches === undefined ? {} : { drillWatches }), drillsTold: drillMissesTold(state.merge.reports), ...(exhausted === undefined ? {} : { exhausted }), ...(held === undefined ? {} : { held }), ...(channels === undefined ? {} : { channels }), ...(observing === undefined ? {} : { observing }), ...(stores === undefined ? {} : { stores }), ...(bounds === undefined ? {} : { bounds }), ...(routes === undefined ? {} : { routes }), ...(stale === undefined ? {} : { stale }), ...(status === undefined ? {} : { statuses: status.notices }), ...(integrity === undefined ? {} : { integrity }), ...(memory === undefined ? {} : { memory }), ...(config.chain === undefined ? {} : { redundancy: chainStates(config.chain, found) }), ...(config.channelDown === undefined ? {} : { channelDown: config.channelDown }), ...(config.sourceClear === undefined ? {} : { sourceClear: config.sourceClear }), steps: state.steps, recoveries: state.recoveries, blocks: state.blocks, gaps: state.gaps ?? [], ...periodPart(config.sources) }, at);
  // An incident that expires changes the threats, thus its end is a timer too.
  const ends = found.flatMap((incident) => (incident.live && incident.expires !== undefined && incident.expires > at ? [incident.expires] : []));
  // The handover of the facts of a shared account is a timer too, because this copy then reports a low balance.
  const handover = sharedHandoverAt(copy, copies);
  const unread = [...(balances ?? []).map(balanceUnreadAt), ...(uses ?? []).map(useUnreadAt), ...(uses ?? []).flatMap((use) => useTokenNoticeAt(use) ?? []), ...(joint === undefined || joint === null ? [] : [jointUnreadAt(joint)]), ...(drift ?? []).map(driftUnreadAt), ...(copies ?? []).map(copyUnreadAt), ...(copies ?? []).flatMap((watch) => copyUnsteadyAt(watch) ?? []), ...(copies ?? []).flatMap((watch) => copyDarkAt(watch) ?? []), ...(copies ?? []).flatMap((watch) => copyMemoryAt(watch) ?? []), ...(stores ?? []).filter((fill) => fill.entries === 0).map(storeEmptyAt), ...(held ?? []).map((entry) => entry.until), ...(drillWatches ?? []).flatMap((watch) => drillWatchAt(step.lines, watch, copies ?? []) ?? []), ...(handover === undefined ? [] : [handover]), ...memoryTimes(memory, at)].filter((time) => time > at);
  const stepped = recentStep(state.steps, at);
  const recovered = recentRecovery(state.recoveries, at);
  // Each block leaves the window at its end. The line of the blocks ends at the end of the window of the last block.
  const blocked = recentBlocks(state.blocks, at).map((block) => block.at + LOOP_BLOCK_WINDOW);
  // The line of the dark spans ends when the last span leaves its window (AL-236).
  const darkEnd = darkEndAt(darkSpans({ gaps: state.gaps ?? [], steps: state.steps, blocks: state.blocks, period: pollPeriod(config.sources) }, at));
  // The end of the clear time of each source that is up with an open line is a timer too (AL-75).
  const cleared = sourceClearAt(step.lines, { sources: config.sources, health, ...(config.sourceClear === undefined ? {} : { sourceClear: config.sourceClear }) }, at);
  // The end of the hold time of each loss of the coverage and of each other notice of the system is a timer too.
  const lossEnds = coverageHoldAt(step.lines, hold, at);
  const wakeAt = earliest([status?.wakeAt, ...steps.map((entry) => entry.wakeAt), ...late.map((entry) => entry.wakeAt), ...ends, ...unread, ...cleared, ...lossEnds, step.holdAt, ...blocked, stepped === undefined ? undefined : stepped.at + CLOCK_STEP_WINDOW, darkEnd, recovered === undefined ? undefined : recovered.at + LOG_RECOVERY_WINDOW]);
  return { at, health, incidents: found, lateness: late, coverage: covered, candidates, step, ...(status === undefined ? {} : { statusTracks: status.tracks }), ...(wakeAt === undefined ? {} : { wakeAt }), folds: next };
}

/**
 * This function gives the start of the down time of each source that does not count for the coverage at this time. A source
 * that is late counts from the first start of its lateness. A source with no known start is not in the map.
 */
export function downTimes(config: Pick<ViewConfig, "sources" | "coverage">, steps: readonly HealthStep[], late: readonly Lateness[]): ReadonlyMap<SourceId, Instant> {
  const { up } = config.coverage ?? DEFAULT_COVERAGE_POLICY;
  const isLate = late.filter((entry) => entry.state === "late");
  return new Map(
    config.sources.flatMap((source, index) => {
      const { track, health } = steps[index]!;
      const since = earliest([...isLate.filter((entry) => entry.to === source.id).map((entry) => entry.since), up.includes(health.state) ? undefined : downSince(track, source)]);
      return since === undefined ? [] : [[source.id, since] as const];
    }),
  );
}

// The timers of the memory watch (AL-285): the end of the hold of the low memory, and the end of the window of the latest stop.
function memoryTimes(memory: MemoryWatch | null | undefined, at: Instant): readonly Instant[] {
  if (memory === undefined || memory === null) return [];
  const low = memoryLowAt(memory);
  const kill = recentKill(memory, at);
  return [...(low === undefined ? [] : [low]), ...(kill === undefined ? [] : [kill.at + MEMORY_KILL_WINDOW])];
}

/** This function gives the event of the step of a view, or `undefined` when the step has no report. */
export function systemEvent(view: SystemView): SystemEvent | undefined {
  const { reports, observations } = view.step;
  const first = reports[0];
  if (first === undefined) return undefined;
  return { ...envelope("system", `system:${first.key}`, view.at), reports, observations };
}

/** This function gives the time of the next fetch of a source: one interval after the start of its last fetch. A source with no fetch is due at once. */
export function nextFetch(state: RuntimeState, source: SourceDescriptor): Instant {
  const last = state.fetched[source.id];
  return last === undefined ? Number.NEGATIVE_INFINITY : last + source.interval;
}

/** This function gives the earliest time of a list, or `undefined` for a list with no time. */
export function earliest(times: readonly (Instant | undefined)[]): Instant | undefined {
  let found: Instant | undefined;
  for (const time of times) if (time !== undefined && (found === undefined || time < found)) found = time;
  return found;
}

// The poll period of the sources for the system reports (AL-236). With no source, the snapshot has no period.
function periodPart(sources: readonly SourceDescriptor[]): { readonly period?: Duration } {
  const period = pollPeriod(sources);
  return period === undefined ? {} : { period };
}
