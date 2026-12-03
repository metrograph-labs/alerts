/**
 * The retention of the merge state (AL-47). An incident that ended long ago leaves the merge state as a whole. The
 * event log keeps each of its reports. Thus the cost of a pass follows the recent incidents, not the age of the instance.
 *
 * - `retirements` gives the reports of each whole incident that is not live and has no change in the horizon.
 *   With a quiet rule, an incident that sent nothing to a person retires after the shorter quiet horizon (AL-109).
 *   With the field `told` of the rule, an incident that a person knows retires after that time (AL-172).
 * - `retire` gives them tombstones. A tombstone keeps a late copy of a report out of the state.
 *   An example is a copy from the log of another copy of the system.
 * - `pruneTombstones` drops each tombstone after its time `until`, thus the tombstones also have a bound.
 *
 * - With the field `dormant` of the quiet rule, a live incident that no person knows can retire too (AL-304). An example
 *   is a record of a catalog with a set life and no place.
 * - `lateRetirements` gives the old reports of a live incident that can leave it (AL-177). A stream of updates of one
 *   live event thus has a bound in the merge state.
 *
 * A retirement removes whole incidents, or reports that leave one group with the same values. The groups of reports are
 * the connected components of the links, thus the removal of a whole group changes no other group. The test of this
 * module holds it.
 */
import { compareCodeUnits } from "@mark1russell7/text/order";
import type { Duration, Incident, Instant, MergeState, ReportId } from "./contracts.ts";
import { add, endedReports, leavingReports, type LinkRule } from "./merge.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The default horizon: an incident leaves the merge state 7 days after its last change. */
export const RETENTION_HORIZON: Duration = 7 * DAY;

/**
 * The default horizon of a quiet incident (AL-109): 6 hours. Most incidents send nothing to a person, for example an
 * alert of a far area. They are most of the merge state, thus this horizon sets the memory of the state.
 */
export const QUIET_HORIZON: Duration = 6 * HOUR;

/**
 * The early retirement of a quiet incident (AL-109). A quiet incident has no delivery and no acknowledgment of a
 * report. Thus no person knows it, and no escalation, end message or repeat applies to it.
 */
export interface QuietRule {
  /** The time after the last change of a quiet incident before it retires. A value above the horizon gives the horizon. */
  readonly horizon: Duration;
  /**
   * This function tells if a reader keeps a quiet incident for the full horizon. An example is a check that counts the
   * incidents of a source over a longer window. The default keeps no incident.
   */
  readonly keeps?: ((incident: Incident) => boolean) | undefined;
  /**
   * The time after the last change of an incident that a person knows before it retires (AL-172). The default is the
   * horizon. A value above the horizon gives the horizon. The rule `keeps` also keeps such an incident for the horizon,
   * for example while a cancel of one of its alerts is not done. A tombstone keeps a late copy of each report out.
   */
  readonly told?: Duration | undefined;
  /**
   * The early retirement of a live incident that no person knows (AL-304). The default retires no live incident. The rule
   * `keeps` keeps such an incident, and a report that a person knows keeps it too.
   */
  readonly dormant?: DormantRule | undefined;
}

/**
 * The retirement of a dormant incident (AL-304). A dormant incident is live, but no person knows it and no reader needs it.
 * An example is a record of a catalog: a malicious package or a claim of a ransomware group. Such a record has no end of
 * its own, thus its source gives it a set life of 7 or 30 days. Without this rule, the live incidents grow as the rate of
 * the records times their life.
 */
export interface DormantRule {
  /** The time after the last change of a dormant incident before it retires. A value above the horizon gives the horizon. */
  readonly horizon: Duration;
  /** This function tells if a live incident is dormant when no person knows it and the rule `keeps` does not keep it. */
  readonly is: (incident: Incident) => boolean;
}

/**
 * The default life of a tombstone: 30 days. A feed lists a report for approximately 30 days at most, for example the
 * feed of the earthquakes of the last 30 days. A new copy of the system that fetches the report gives it while the
 * tombstone is there, thus the report stays out.
 */
export const TOMBSTONE_LIFE: Duration = 30 * DAY;

/**
 * This function gives the reports to retire at a time, in the order of their ids. `found` is the incidents of `state`
 * at `at`. An incident retires as a whole when it is not live and its last change is at or before `at - horizon`.
 * With the rule `quiet`, a quiet incident that the rule does not keep retires at `at - quiet.horizon`. An incident that a
 * person knows and that the rule does not keep retires at `at - quiet.told`.
 *
 * The last change of an incident is the latest time of its parts. These are the sent, received and expiry times of its
 * reports, and the times of their end marks, deliveries and acknowledgments. Thus an expiry in the future keeps a
 * cancelled report. Each error is on the safe side: an incident stays longer, not shorter.
 *
 * With the field `dormant` of the rule `quiet`, a dormant live incident retires at `at - quiet.dormant.horizon`. Its last
 * change reads no expiry, because the expiry of a dormant report is a set life, not an end.
 */
export function retirements(state: MergeState, found: readonly Incident[], at: Instant, horizon: Duration = RETENTION_HORIZON, quiet?: QuietRule): ReportId[] {
  return wholeOf(found, limitsOf(state, at, horizon, quiet));
}

/** The options of `lateRetirements`. */
export interface LateOptions {
  /** The link rule of the groups, the same rule that gave `found`. */
  readonly link?: LinkRule | undefined;
  /** This function tells if a reader keeps a report. A report that a reader keeps does not leave. The default keeps no report. */
  readonly keeps?: ((report: ReportId) => boolean) | undefined;
}

/**
 * This function gives the reports that leave the live incidents at a time, in the order of their ids (AL-177). `found`
 * is the incidents of `state` at `at`. A candidate is a report of a live incident with 2 or more reports, with these
 * properties:
 *
 * - No delivery and no acknowledgment names it. When a person knows the incident, the candidate is not its anchor.
 * - The rule `keeps` does not keep it.
 * - Its last change is at or before the limit of `retirements` for its incident.
 *
 * The function `leavingReports` tests the candidates from the oldest change. A report leaves only when the reports
 * that stay keep one group and the same values. Thus the incident keeps its heads, its deliveries and its corroboration. A stream of updates of one event keeps the reports in the horizon and the last reports of each origin.
 */
export function lateRetirements(
  state: MergeState,
  found: readonly Incident[],
  at: Instant,
  horizon: Duration = RETENTION_HORIZON,
  quiet?: QuietRule,
  options: LateOptions = {},
): ReportId[] {
  return lateOf(state, found, at, limitsOf(state, at, horizon, quiet), options);
}

/** The two lists of `allRetirements`. */
export interface AllRetirements {
  /** The reports of the incidents that retire as a whole, from `retirements`. */
  readonly whole: ReportId[];
  /** The reports that leave the live incidents, from `lateRetirements`. */
  readonly late: ReportId[];
}

/**
 * This function gives the results of `retirements` and `lateRetirements` with one pass over the state. A step that
 * needs both lists uses it. The limits of the pass do not stay after the call.
 */
export function allRetirements(
  state: MergeState,
  found: readonly Incident[],
  at: Instant,
  horizon: Duration = RETENTION_HORIZON,
  quiet?: QuietRule,
  options: LateOptions = {},
): AllRetirements {
  const limits = limitsOf(state, at, horizon, quiet);
  return { whole: wholeOf(found, limits), late: lateOf(state, found, at, limits, options) };
}

function wholeOf(found: readonly Incident[], limits: Limits): ReportId[] {
  return found
    .filter((incident) => takesWhole(incident, limits))
    .flatMap((incident) => incident.reports)
    .sort(compareCodeUnits);
}

// The incident retires as a whole: it is not live and it has no change after its limit, or it is dormant and it has no
// change after its dormant limit (AL-304).
function takesWhole(incident: Incident, { changed, seenOf, limitOf, dormantOf }: Limits): boolean {
  if (!incident.live) {
    const until = limitOf(incident);
    return incident.reports.every((report) => (changed.get(report) ?? Infinity) <= until);
  }
  const until = dormantOf?.(incident);
  if (until === undefined) return false;
  const seen = seenOf();
  return incident.reports.every((report) => (seen.get(report) ?? Infinity) <= until);
}

function lateOf(state: MergeState, found: readonly Incident[], at: Instant, limits: Limits, options: LateOptions): ReportId[] {
  const { changed, told, limitOf, widest } = limits;
  const old = (report: ReportId): boolean => (changed.get(report) ?? Infinity) <= widest;
  // The latest limit of all incidents comes first. It reads no rule, thus a live incident with no old report costs one pass of its reports.
  // A dormant incident that retires as a whole gives no late retirement, thus no report is in the two lists (AL-304).
  const live = found.filter(
    (incident) => incident.live && incident.reports.length > 1 && incident.reports.some(old) && (limits.dormantOf === undefined || !takesWhole(incident, limits)),
  );
  if (live.length === 0) return [];
  const ended = endedReports(state, at);
  const out: ReportId[] = [];
  for (const incident of live) {
    const until = limitOf(incident);
    const known = incident.reports.some((report) => told.has(report));
    const candidates = incident.reports.filter(
      (report) => (changed.get(report) ?? Infinity) <= until && !told.has(report) && !(known && report === incident.anchor) && !(options.keeps?.(report) ?? false),
    );
    if (candidates.length === 0) continue;
    const order = candidates.sort((a, b) => changed.get(a)! - changed.get(b)! || compareCodeUnits(a, b));
    // An incident object of `incidents` stays the same while its reports and its live reports stay. The last change of a
    // candidate is at or before the time, thus its life does not change. Then the same candidates give the same result.
    const held = lateCache.get(incident);
    if (held !== undefined && held.link === options.link && sameList(held.order, order)) {
      out.push(...held.leaving);
      continue;
    }
    const leaving = leavingReports({ state, group: incident.reports, order, at, ended, link: options.link });
    lateCache.set(incident, { order, link: options.link, leaving });
    out.push(...leaving);
  }
  return out.sort(compareCodeUnits);
}

// The last result of `leavingReports` for each incident object, with its candidates and its link rule.
const lateCache = new WeakMap<Incident, { readonly order: readonly ReportId[]; readonly link: LinkRule | undefined; readonly leaving: readonly ReportId[] }>();

const sameList = (a: readonly ReportId[], b: readonly ReportId[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

/**
 * The limits of one pass. They give the last change of each report and the reports that a person knows. They also give
 * the limit of each incident and the latest limit.
 */
interface Limits {
  readonly changed: ReadonlyMap<ReportId, Instant>;
  readonly told: ReadonlySet<ReportId>;
  readonly limitOf: (incident: Incident) => Instant;
  readonly widest: Instant;
  /** This function gives the last change of each report with no expiry, for the dormant rule. It reads the state at its first call. */
  readonly seenOf: () => ReadonlyMap<ReportId, Instant>;
  /** The dormant limit of a live incident, or `undefined` when the incident is not dormant. It is absent with no dormant rule. */
  readonly dormantOf?: ((incident: Incident) => Instant | undefined) | undefined;
}

/** This function gives the limits of `retirements` and `lateRetirements` at a time. */
function limitsOf(state: MergeState, at: Instant, horizon: Duration, quiet: QuietRule | undefined): Limits {
  const changed = new Map<ReportId, Instant>();
  const touch = (report: ReportId, time: Instant): void => {
    const held = changed.get(report);
    if (held === undefined || time > held) changed.set(report, time);
  };
  for (const report of state.reports) touch(report.id, Math.max(report.sent, report.received, report.expires ?? -Infinity));
  for (const mark of state.ends) touch(mark.report, mark.at);
  for (const delivery of state.deliveries) touch(delivery.incident, delivery.at);
  for (const ack of state.acks) touch(ack.incident, ack.at);
  const long = Math.max(0, horizon);
  const limit = at - long;
  // The reports that a person knows: each delivery and each acknowledgment names a report of its incident.
  const told = new Set<ReportId>();
  for (const delivery of state.deliveries) told.add(delivery.incident);
  for (const ack of state.acks) told.add(ack.incident);
  const shorter = (time: Duration | undefined): Instant => (time === undefined ? limit : at - Math.min(long, Math.max(0, time)));
  const quietLimit = quiet === undefined ? limit : shorter(quiet.horizon);
  const toldLimit = quiet === undefined ? limit : shorter(quiet.told);
  const limitOf = (incident: Incident): Instant => {
    if (quiet === undefined || (quiet.keeps?.(incident) ?? false)) return limit;
    return incident.reports.some((report) => told.has(report)) ? toldLimit : quietLimit;
  };
  // The last change with no expiry: the expiry of a dormant report is a set life, not an end (AL-304). The map comes at the
  // first dormant incident, thus a pass with no dormant incident reads no report for it.
  let seen: Map<ReportId, Instant> | undefined;
  const seenOf = (): ReadonlyMap<ReportId, Instant> => {
    if (seen !== undefined) return seen;
    const map = new Map<ReportId, Instant>();
    const see = (report: ReportId, time: Instant): void => {
      const held = map.get(report);
      if (held === undefined || time > held) map.set(report, time);
    };
    for (const report of state.reports) see(report.id, Math.max(report.sent, report.received));
    for (const mark of state.ends) see(mark.report, mark.at);
    seen = map;
    return map;
  };
  const dormant = quiet?.dormant;
  if (dormant === undefined) return { changed, told, limitOf, widest: Math.max(limit, quietLimit, toldLimit), seenOf };
  const dormantLimit = shorter(dormant.horizon);
  // The test of the rule comes first: it is the cheap test, and most live incidents fail it.
  const dormantOf = (incident: Incident): Instant | undefined => {
    if (!dormant.is(incident)) return undefined;
    if (incident.reports.some((report) => told.has(report))) return undefined;
    return (quiet?.keeps?.(incident) ?? false) ? undefined : dormantLimit;
  };
  return { changed, told, limitOf, widest: Math.max(limit, quietLimit, toldLimit), seenOf, dormantOf };
}

/** This function gives the state with a tombstone for each report, until the time `until`. It removes the parts of the reports. */
export function retire(state: MergeState, reports: readonly ReportId[], until: Instant): MergeState {
  return add(state, { retired: reports.map((report) => ({ report, until })) });
}

/** This function drops each tombstone with its time `until` at or before `at`. It brings back no part. */
export function pruneTombstones(state: MergeState, at: Instant): MergeState {
  const retired = state.retired.filter((tombstone) => tombstone.until > at);
  return retired.length === state.retired.length ? state : { ...state, retired };
}

