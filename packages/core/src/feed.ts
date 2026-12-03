/**
 * This module gives the read feed of the alert data for other products (AL-293). The feed has the incidents of the public
 * reports, each with its changes, and the public facts of each report. It holds no person, no place and no level of a
 * person. Thus a reader outside the copy gets no choice of a person.
 *
 * The feed is a projection of the history (`history.ts`). The history reads no private report. The feed also drops the
 * reports of the system (`SYSTEM_SOURCE`), because they tell the state of the copies, the channels and the accounts.
 */
import { compareCodeUnits } from "@mark1russell7/text/order";
import { SYSTEM_SOURCE, type AssessPolicy, type Category, type Certainty, type Instant, type Kind, type MergeState, type Operation, type RegionCode, type Report, type ReportId, type Severity, type SourceId, type Status, type Subject, type Urgency } from "./contracts.ts";
import { historySteps, type EntryTimes, type HistoryChange, type HistoryRegion } from "./history.ts";
import { regionCodeKey, type MapShape, type ShapeLookup } from "./map.ts";
import { reportLookup, type LinkRule } from "./merge.ts";
import { addIncidentRead } from "./incident-reads.ts";

/** The name of the format of the feed. A change that breaks a reader gets a new name. */
export const FEED_FORMAT = "alerts-feed/1";

/**
 * The public facts of one report of the feed. They are the facts that the source published. The feed has no address,
 * no parameter and no key of the merge.
 */
export interface FeedReport {
  readonly id: ReportId;
  readonly source: SourceId;
  readonly status: Status;
  readonly op: Operation;
  readonly kind: Kind;
  readonly categories: readonly Category[];
  readonly severity: Severity;
  readonly urgency: Urgency;
  readonly certainty: Certainty;
  readonly sent: Instant;
  readonly onset?: Instant;
  readonly expires?: Instant;
  readonly areaText?: string;
  readonly about: readonly Subject[];
  readonly sender: string;
  readonly headline: string;
  readonly description?: string;
  readonly instruction?: string;
  readonly web?: string;
}

/** One change of an incident of the feed: a change of the history with no level and no place. */
export interface FeedChange {
  /** The time of the change on this copy. */
  readonly at: Instant;
  /** The reports of the incident that came in at this time, from the smallest. */
  readonly reports: readonly ReportId[];
  /** The highest severity of the parts at the time of the change. */
  readonly severity: Severity;
  /** The highest certainty of the parts at the time of the change. */
  readonly certainty?: Certainty;
  /** False when each part ended at the time of the change. */
  readonly live: boolean;
  readonly onset?: Instant;
  readonly expires?: Instant;
  /** The region codes of the areas with a shape. The field `regions` of the feed has their shapes. */
  readonly codes: readonly RegionCode[];
  readonly shapes: readonly MapShape[];
  /** The region codes of the areas with no shape in the store. */
  readonly unshaped: readonly RegionCode[];
}

/** The feed of one incident. */
export interface FeedIncident {
  readonly anchor: ReportId;
  /** The report ids of the incident at the time of the feed. The field `reports` of the feed has their facts. */
  readonly reports: readonly ReportId[];
  readonly status: Status;
  readonly kind: Kind;
  /** The changes, from the oldest. */
  readonly changes: readonly FeedChange[];
}

/**
 * One read of the feed. A reader keeps the incidents by anchor, and it replaces each incident of a read. It also drops
 * each kept incident whose anchor is a report of an incident of the read. These incidents merged.
 */
export interface FeedPayload {
  readonly format: typeof FEED_FORMAT;
  /** The time of the feed: the time of the last pass, or `null` before the first pass. */
  readonly at: Instant | null;
  /** The read has each incident with a change at this time or later. The value `null` gives each incident. */
  readonly since: Instant | null;
  /**
   * The value of `since` for the next read, or `null` with no change. It is the newest time of a change of the merge state,
   * also of a report that the feed drops. Thus the feed and the history read with the same times, and a read uses the
   * groups of the merge state of the copy. A value below the `since` of the read tells that a step of the clock moved the
   * times back. Then the reader reads each incident again with no `since`.
   */
  readonly next: Instant | null;
  /** The incidents with a change at `since` or later, in the order of their anchors. */
  readonly incidents: readonly FeedIncident[];
  /** The public facts of each report of the incidents, in the order of their ids. */
  readonly reports: readonly FeedReport[];
  /** The shapes of each code of the changes, one time each, in the order of the system and the code. */
  readonly regions: readonly HistoryRegion[];
}

/** These are the inputs of the feed. The feed has no person and no place, thus it takes none. */
export interface FeedInput {
  /** The time of the feed: the time of the last pass, or `null` before the first pass. */
  readonly at: Instant | null;
  /** The read gives only the incidents with a change at this time or later. The default `null` gives each incident. */
  readonly since?: Instant | null;
  readonly merge: MergeState;
  /** The times of entry on this copy. The default reads the times of the copy that wrote each part. */
  readonly entered?: EntryTimes;
  /** The policy of the assessment. Its windows `pastWithin` give time edges of the changes. */
  readonly policy?: AssessPolicy;
  readonly shape: ShapeLookup;
  readonly link?: LinkRule;
}

/**
 * This function gives the work of one read of the feed as short steps, as `historySteps` does (AL-266). The steps of the
 * history run with no person and no place. Then this function drops the incidents with a report of the system, and it
 * removes the level and the places of each change.
 */
export function* feedSteps(input: FeedInput): Generator<void, FeedPayload, undefined> {
  const history = yield* historySteps({
    at: input.at,
    since: input.since ?? null,
    merge: input.merge,
    ...(input.entered === undefined ? {} : { entered: input.entered }),
    ...(input.policy === undefined ? {} : { policy: input.policy }),
    ...(input.link === undefined ? {} : { link: input.link }),
    shape: input.shape,
    people: [],
    places: [],
  });
  const byId = reportLookup(input.merge);
  const reports = new Map<ReportId, Report>();
  const incidents: FeedIncident[] = [];
  for (const incident of history.incidents) {
    const own = incident.reports.flatMap((id) => byId(id) ?? []);
    if (own.some((report) => report.source === SYSTEM_SOURCE)) continue;
    for (const report of own) reports.set(report.id, report);
    incidents.push({ anchor: incident.anchor, reports: incident.reports, status: incident.status, kind: incident.kind, changes: incident.changes.map(feedChange) });
  }
  const codes = new Set(incidents.flatMap((incident) => incident.changes.flatMap((change) => change.codes.map(regionCodeKey))));
  return {
    format: FEED_FORMAT,
    at: history.at,
    since: history.since,
    next: history.next,
    incidents,
    reports: [...reports.values()].sort((a, b) => compareCodeUnits(a.id, b.id)).map(feedReport),
    regions: history.regions.filter((region) => codes.has(regionCodeKey(region.code))),
  };
}

/** This function gives one read of the feed: the steps of `feedSteps` in one run. */
export function feedPayload(input: FeedInput): FeedPayload {
  const steps = feedSteps(input);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

// A change of the history with no level and no place: the level and the places come from the people.
function feedChange(change: HistoryChange): FeedChange {
  const { level: _level, places: _places, ...rest } = change;
  return rest;
}

// The public facts of a report: each field of the source, with no address, no parameter and no key of the merge.
function feedReport(report: Report): FeedReport {
  return {
    id: report.id,
    source: report.source,
    status: report.status,
    op: report.op,
    kind: report.kind,
    categories: report.categories,
    severity: report.severity,
    urgency: report.urgency,
    certainty: report.certainty,
    sent: report.sent,
    ...(report.onset === undefined ? {} : { onset: report.onset }),
    ...(report.expires === undefined ? {} : { expires: report.expires }),
    ...(report.areaText === undefined ? {} : { areaText: report.areaText }),
    about: report.about,
    sender: report.sender,
    headline: report.headline,
    ...(report.description === undefined ? {} : { description: report.description }),
    ...(report.instruction === undefined ? {} : { instruction: report.instruction }),
    ...(report.web === undefined ? {} : { web: report.web }),
  };
}

/** The feed that a reader keeps: the incidents by anchor, the facts of their reports and the query `since` of its next read. */
export interface Feeds {
  /** The time of the newest read: the time of the last pass of the runtime, or `null` before the first pass. */
  readonly at: Instant | null;
  /** The query `since` of the next read. The value `null` asks for each incident. */
  readonly since: Instant | null;
  /** The feed of each incident, in the order of the anchors. */
  readonly incidents: readonly FeedIncident[];
  /** The facts of each report of the incidents, in the order of their ids. */
  readonly reports: readonly FeedReport[];
  /** The shapes of each region code of the changes, one time each, in the order of the system and the code. */
  readonly regions: readonly HistoryRegion[];
}

/** The feed of a reader before its first read. */
export const NO_FEEDS: Feeds = { at: null, since: null, incidents: [], reports: [], regions: [] };

/**
 * This function adds one read of the feed to the feed of a reader, with the rule of the history reader (`addIncidentRead`).
 * The facts of a report come from the newest read that has the report. The result keeps only the reports of its incidents.
 * A reader that keeps its feed offline uses this function after each read, and it keeps the result.
 */
export function addFeed(kept: Feeds, payload: FeedPayload): Feeds {
  const { at, since, incidents, regions } = addIncidentRead(kept, payload);
  const known = new Map<ReportId, FeedReport>();
  for (const report of [...kept.reports, ...payload.reports]) known.set(report.id, report);
  const reports = [...new Set(incidents.flatMap((incident) => incident.reports))].sort(compareCodeUnits).flatMap((id) => known.get(id) ?? []);
  return { at, since, incidents, reports, regions };
}
