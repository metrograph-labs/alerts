/**
 * This module makes the status messages of a person. One short status comes each day, at a time that the person picks.
 * One message comes at each change of the threat level of a place. The module is pure: the runtime gives the time and the state.
 *
 * Each message is a private system report of the kind `STATUS_KIND`. Thus the escalation, the quiet window and the
 * channels of the person carry it, as they carry the notice of the send limit. Such a report reaches `notice` at most.
 *
 * - The threat level of a place is the highest level of the live real incidents at the place for the person.
 * - A rise gives its message at once. A fall gives its message only after the calm time below the level. Thus an incident
 *   that ends and starts again gives no message.
 * - Only one copy starts a message (`reportsShared`). The copies share these reports (`sharedSystemReport`). Thus the
 *   reports of the merge state tell what each copy told, and a handover or a restart sends no message again.
 */
import { compareCodeUnits } from "@mark1russell7/text/order";
import { countOf } from "@mark1russell7/text/english";
import { assess, DEFAULT_ASSESS_POLICY, foreignIncidents, higherLevel, matchPlaces, reachedAssessment, STATUS_KIND } from "./assess.ts";
import { isPrivate } from "./audience.ts";
import { SYSTEM_SOURCE, type AssessedLevel, type Assessment, type AssessPolicy, type CopyWatch, type DailyTime, type Duration, type Incident, type Instant, type PersonWatch, type PlaceId, type Report, type SourceDescriptor, type SourceHealth, type WatchedPlace } from "./contracts.ts";
import { incidentTitle, policyFor, type Recipient } from "./delivery.ts";
import { dailyInstant, dailyTimeProblems } from "./escalation.ts";
import type { StatusNotice } from "./system-inputs.ts";
import { copyStages, DOWN_STATES, reportsShared, statusName, type SystemLines } from "./system-reports.ts";

// The record of a message is in a leaf module, because the system reports read it.
export type { StatusNotice } from "./system-inputs.ts";

/** The status messages of one person. An absent field turns its message off. */
export interface StatusConfig {
  /** The local time of the status of each day. With no time, the person gets no daily status. */
  readonly daily?: DailyTime;
  /** This value tells if each change of the threat level of a place gives a message. The default is `false`. */
  readonly changes?: boolean;
  /** The time that a place stays below its level before the fall gives a message. The default is `DEFAULT_STATUS_CALM`. */
  readonly calm?: Duration;
}

/** The default calm time of a place: 30 minutes. */
export const DEFAULT_STATUS_CALM: Duration = 30 * 60_000;

/** The time that the message of a place with no alert stays open. */
export const STATUS_CLEAR_HOLD: Duration = 24 * 60 * 60_000;

/** The most open alerts that one daily status names. The status counts the others. */
export const STATUS_ALERTS = 5;

/** The most sources that one daily status names. The status counts the others. */
export const STATUS_SOURCES = 5;

/** A person with status messages. */
export interface StatusWatch {
  readonly watch: PersonWatch;
  readonly status: StatusConfig;
  /** The names of the places for the person. A place with no name has its id. */
  readonly labels?: ReadonlyMap<PlaceId, string>;
}

/** The level of one place of one person after the calm time. */
export interface StatusTrack {
  /** The level that counts. A fall does not change it before the end of the calm time. */
  readonly level: AssessedLevel;
  /** The start of the time below `level`, with the highest level since then. A place at its level has none. */
  readonly below?: { readonly since: Instant; readonly level: AssessedLevel };
}

/** The tracks of the last step, by the person and the place. A restart starts with no track, and each calm time starts again. */
export type StatusTracks = ReadonlyMap<string, StatusTrack>;

/** The input of `statusStep`. */
export interface StatusInput {
  readonly watches: readonly StatusWatch[];
  /** The incidents of the merge state at `at`. */
  readonly incidents: readonly Incident[];
  /** The reports of the merge state, also from the other copies. */
  readonly reports: readonly Report[];
  readonly places: readonly WatchedPlace[];
  /** The policy of the assessment. The default is `DEFAULT_ASSESS_POLICY`. */
  readonly assess?: AssessPolicy | undefined;
  readonly sources: readonly SourceDescriptor[];
  readonly health: readonly SourceHealth[];
  /** The open lines of this copy. An open message stays open until its end. */
  readonly lines: SystemLines;
  /** The id of this copy, and its watches of the other copies. They choose the copy that starts a message. */
  readonly copy?: string | undefined;
  readonly copies?: readonly CopyWatch[] | undefined;
  /** The tracks of the last step. */
  readonly tracks?: StatusTracks | undefined;
}

/** The result of `statusStep`. */
export interface StatusStep {
  /** The open messages: the messages that start at `at`, and each earlier message of this copy that did not end. */
  readonly notices: readonly StatusNotice[];
  readonly tracks: StatusTracks;
  /** The earliest time after `at` at which a message can start or end with no new report. */
  readonly wakeAt?: Instant;
}

/** This function gives the problems of the status messages of a person. */
export function statusProblems(status: StatusConfig, recipient: Pick<Recipient, "policies" | "watch">): string[] {
  const problems = status.daily === undefined ? [] : dailyTimeProblems(status.daily).map((problem) => `The daily status: ${problem}`);
  if (status.calm !== undefined && !(Number.isFinite(status.calm) && status.calm >= 0)) problems.push("The calm time of the status is not a time of 0 or more.");
  if (status.changes === true && recipient.watch.places.length === 0) problems.push("The status tells the changes of the places, and the person watches no place.");
  const sends = status.daily !== undefined || status.changes === true;
  if (sends && policyFor(recipient.policies, "notice", { status: "system", about: [] }) === undefined) problems.push("The person has status messages and no policy of the level notice. No status reaches the person.");
  return problems;
}

/**
 * This function gives the open status messages at `at`.
 *
 * - The daily status starts at the last instant of its daily time, one time across the copies. A runtime that was down at
 *   that time sends it when it comes back. Its text keeps the facts of its start until the next daily time.
 * - A change starts when the level after the calm time is not the last told level. A place with no told level has the
 *   level `none`. The levels `none` and `digest` are one level here, because an alert of the digest does not wait for a person.
 * - The message of a level stays open until the next message of the place. The message of the level `none` ends after
 *   `STATUS_CLEAR_HOLD`.
 */
export function statusStep(input: StatusInput, at: Instant): StatusStep {
  const { lines, places } = input;
  const policy = input.assess ?? DEFAULT_ASSESS_POLICY;
  const shared = reportsShared(input.copy, input.copies, at);
  const isForeign = foreignIncidents(input.reports, new Set(input.sources.map((source) => source.id)));
  const real = input.incidents.filter((incident) => incident.live && incident.status === "actual" && !isPrivate(incident));
  const levelOf = (incident: Incident, watch: PersonWatch): Assessment => reachedAssessment(assess(incident, watch, places, policy, at, isForeign(incident)));
  const told = toldOf(input.reports);
  const notices: StatusNotice[] = [];
  const tracks = new Map<string, StatusTrack>();
  const wakes: Instant[] = [];
  const isOpen = (notice: StatusNotice): boolean => lines.open[statusName(notice)] !== undefined;
  for (const { watch, status, labels } of input.watches) {
    const { person } = watch;
    const labelOf = (place: PlaceId): string => labels?.get(place) ?? place;
    const own = places.filter((place) => watch.places.includes(place.id));
    // Most incidents are at no place of the person. Thus only the others get an assessment at each step.
    const levels = new Map<PlaceId, AssessedLevel>(own.map((place) => [place.id, "none"]));
    if (own.length > 0) {
      for (const incident of real) {
        if (matchPlaces(incident, own).length === 0) continue;
        const found = levelOf(incident, watch);
        for (const place of found.places) levels.set(place, higherLevel(levels.get(place) ?? "none", found.level));
      }
    }
    if (status.changes === true) {
      for (const place of own) {
        const key = `${person}\u0000${place.id}`;
        const last = told.levels.get(key);
        const track = calmed(input.tracks?.get(key) ?? { level: last?.level ?? "none" }, loudOf(levels.get(place.id) ?? "none"), at, status.calm ?? DEFAULT_STATUS_CALM);
        tracks.set(key, track);
        if (track.below !== undefined) wakes.push(track.below.since + (status.calm ?? DEFAULT_STATUS_CALM));
        const from = last?.level ?? "none";
        if (track.level !== from) {
          if (shared) notices.push({ type: "level", person, place: place.id, label: labelOf(place.id), level: track.level, from, at });
          continue;
        }
        if (last === undefined) continue;
        // The last message of the place stays open in the copy that sent it, until the next message or the end of its hold.
        const held: StatusNotice = { type: "level", person, place: place.id, label: labelOf(place.id), level: last.level, from: last.from, at: last.at };
        const end = last.level === "none" ? last.at + STATUS_CLEAR_HOLD : Number.POSITIVE_INFINITY;
        if (at >= end || !isOpen(held)) continue;
        notices.push(held);
        wakes.push(end);
      }
    }
    if (status.daily !== undefined) {
      const next = dailyInstant(status.daily, at, true);
      if (next !== undefined) wakes.push(next);
      const due = dailyInstant(status.daily, at);
      if (due === undefined) continue;
      const base = { type: "daily", person, at: due } as const;
      if (isOpen({ ...base, headline: "", description: "" })) notices.push({ ...base, headline: "", description: "" });
      else if (shared && !told.daily.has(`${person}\u0000${String(due)}`)) notices.push({ ...base, ...dailyText(input, watch, own.map((place) => ({ label: labelOf(place.id), level: levels.get(place.id) ?? "none" })), real, levelOf, at) });
    }
  }
  const later = wakes.filter((time) => Number.isFinite(time) && time > at);
  return { notices, tracks, ...(later.length === 0 ? {} : { wakeAt: Math.min(...later) }) };
}

/** This function gives the text of a level in a status message. */
export function statusLevelText(level: AssessedLevel): string {
  return level === "none" ? "no alert" : level;
}

// The levels that a change tells. An alert of the digest does not wait for a person, thus it is no threat level here.
const loudOf = (level: AssessedLevel): AssessedLevel => (level === "digest" ? "none" : level);

// One step of the calm time of a place. A rise counts at once. A fall counts when the place stayed below its level for the calm time.
function calmed(track: StatusTrack, now: AssessedLevel, at: Instant, calm: Duration): StatusTrack {
  if (higherLevel(now, track.level) === now) return { level: now };
  const below = track.below === undefined ? { since: at, level: now } : { since: track.below.since, level: higherLevel(track.below.level, now) };
  if (at - below.since < calm) return { level: track.level, below };
  // The place falls to the highest level of the calm time. A lower level at this time starts a new calm time.
  return below.level === now ? { level: now } : { level: below.level, below: { since: at, level: now } };
}

interface ToldLevel {
  readonly level: AssessedLevel;
  readonly from: AssessedLevel;
  readonly at: Instant;
}

// The messages that each copy told: the daily status of each instant, and the last level of each place of each person.
function toldOf(reports: readonly Report[]): { readonly daily: ReadonlySet<string>; readonly levels: ReadonlyMap<string, ToldLevel> } {
  const daily = new Set<string>();
  const levels = new Map<string, ToldLevel>();
  for (const report of reports) {
    if (report.source !== SYSTEM_SOURCE || report.op !== "alert" || report.onset === undefined) continue;
    const person = report.addresses?.[0];
    if (person === undefined) continue;
    if (report.kind.code === `${STATUS_KIND}.daily`) daily.add(`${person}\u0000${String(report.onset)}`);
    if (report.kind.code !== `${STATUS_KIND}.level`) continue;
    const [place] = report.parameters["place"] ?? [];
    const [level] = report.parameters["level"] ?? [];
    const [from] = report.parameters["from"] ?? [];
    if (place === undefined || !isLevel(level) || !isLevel(from)) continue;
    const key = `${person}\u0000${place}`;
    const known = levels.get(key);
    if (known === undefined || report.onset > known.at || (report.onset === known.at && compareCodeUnits(level, known.level) > 0)) levels.set(key, { level, from, at: report.onset });
  }
  return { daily, levels };
}

const CHANGE_LEVELS: readonly AssessedLevel[] = ["none", "notice", "urgent", "life-safety"];
const isLevel = (value: string | undefined): value is AssessedLevel => CHANGE_LEVELS.some((level) => level === value);

// The relevance of an incident for the person, from 0 to 1. With no interest graph, a place or a subject matches or it does
// not, thus each match counts as 1.
function reachValue(reasons: Assessment["reasons"]): number {
  return reasons.find((reason) => reason.kind === "reach")?.reach.value ?? 1;
}

// The text of the daily status: the level of each place, the sources, the copies and the open alerts of the person. The
// alerts are in the order of the level, then of the relevance for the person, then of the anchor.
function dailyText(
  input: StatusInput,
  watch: PersonWatch,
  places: readonly { readonly label: string; readonly level: AssessedLevel }[],
  real: readonly Incident[],
  levelOf: (incident: Incident, watch: PersonWatch) => Pick<Assessment, "level" | "reasons">,
  at: Instant,
): { readonly headline: string; readonly description: string } {
  const open = real
    .map((incident) => {
      const { level, reasons } = levelOf(incident, watch);
      return { incident, level, reach: reachValue(reasons) };
    })
    .filter((entry) => entry.level !== "none")
    .sort((a, b) => (a.level === b.level ? b.reach - a.reach || compareCodeUnits(a.incident.anchor, b.incident.anchor) : higherLevel(a.level, b.level) === a.level ? -1 : 1));
  const top = places.map((place) => place.level).reduce<AssessedLevel>(higherLevel, "none");
  const titles = new Map(input.sources.map((source) => [source.id, source.title]));
  const down = input.health.filter((health) => DOWN_STATES.includes(health.state)).map((health) => titles.get(health.source) ?? health.source).sort(compareCodeUnits);
  const copies = (input.copies ?? []).map((copy) => ({ copy: copy.copy, stages: copyStages(copy, at) }));
  const bad = copies.filter((copy) => copy.stages.length > 0);
  const lines = [
    ...places.map((place) => `${place.label}: ${statusLevelText(place.level)}.`),
    down.length === 0 ? `Each of the ${countOf(input.health.length, "source")} works.` : `Sources down: ${String(down.length)} of ${String(input.health.length)} (${named(down, STATUS_SOURCES)}).`,
    ...(copies.length === 0 ? [] : [bad.length === 0 ? "Each other copy works." : `Copies with a problem: ${bad.map((copy) => `${copy.copy} (${copy.stages.join(", ")})`).join(", ")}.`]),
    open.length === 0 ? "No alert is open." : `Open alerts: ${String(open.length)}.`,
    ...open.slice(0, STATUS_ALERTS).map((entry) => `- ${entry.level}: ${incidentTitle(entry.incident, input.reports)}`),
    ...(open.length > STATUS_ALERTS ? [`- and ${String(open.length - STATUS_ALERTS)} more`] : []),
  ];
  const system = down.length + bad.length === 0 ? "the system works" : `${countOf(down.length + bad.length, "part")} of the system with a problem`;
  return { headline: `Status of the day: ${statusLevelText(top)} at your places, ${system}`, description: lines.join("\n") };
}

const named = (names: readonly string[], most: number): string => `${names.slice(0, most).join(", ")}${names.length > most ? `, and ${String(names.length - most)} more` : ""}`;
