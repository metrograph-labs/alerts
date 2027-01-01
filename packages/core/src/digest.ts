/**
 * This module plans the digest: one message each day for each person with a policy of the level `digest`. It is
 * pure. The runtime gives the time, and the runtime does each call of a channel.
 *
 * The digest tells two kinds of incidents:
 *
 * - Each live incident of the level `digest` for the person that no earlier digest told, and that no louder message told.
 * - Each incident that a quiet message of the level `notice` or `urgent` told in the quiet window since the digest time before.
 *   Thus the morning digest tells again what came in the night.
 * - Each incident that the send limit held or the throttle stopped since the digest time before, with no message to the person (AL-72).
 * - Each system line of the level `digest` with a report after its last digest, for example a new held alert of the observe mode (AL-275).
 * - Each short fault of the system that ended in its hold time (`HOLD_PARAMETER`) and that no digest told, after the other incidents.
 *
 * The record of a digest is one delivery for each incident in it (`digestDeliveries`). The merge state keeps each delivery, thus
 * a restart and each other copy of the system know which incidents a digest told. A send that failed makes no record, thus
 * the digest stays due.
 */
import { compareCodeUnits } from "@mark1russell7/text/order";
import { assess, DEFAULT_ASSESS_POLICY, foreignIncidents, reachedAssessment } from "./assess.ts";
import { isPrivate } from "./audience.ts";
import {
  LEVELS,
  type AssessPolicy,
  type ChannelDescriptor,
  type ChannelId,
  type Delivery,
  type Duration,
  type Incident,
  type Instant,
  type Level,
  type MergeState,
  type Message,
  type PersonId,
  type Receipt,
  type Report,
  type WatchedPlace,
} from "./contracts.ts";
import { incidentTitle, personsOfHold, policyFor, type EscalationHold, type Recipient } from "./delivery.ts";
import { dailyInstant, digestTimeOf, inQuietWindow, rankDelayOf, rankFloors, type RankDelays } from "./escalation.ts";
import { digestEntryKey, digestKey } from "./ids.ts";
import { HOLD_PARAMETER } from "./system-holds.ts";

/** The input of `planDigests`. */
export interface DigestInput {
  readonly state: MergeState;
  /** The incidents of the merge state at `now`. */
  readonly incidents: readonly Incident[];
  readonly recipients: readonly Recipient[];
  readonly places: readonly WatchedPlace[];
  /** The policy of the assessment. The default is `DEFAULT_ASSESS_POLICY`. */
  readonly assess?: AssessPolicy | undefined;
  /** The ids of the sources of this copy, as `RouteInput.sources` tells (AL-76). Without the set, each source is a source of this copy. */
  readonly sources?: ReadonlySet<string> | undefined;
  /** The channels of the system. The rank floor applies to the exclusive channels. */
  readonly channels: readonly ChannelDescriptor[];
  /** The rank of this copy of the system, from 0. A copy waits `rank × max(rank delay, floor)` before each send. */
  readonly rank?: number | undefined;
  /** The default wait of one rank. */
  readonly rankDelay?: Duration | undefined;
  /** The wait of one rank for each level. The entry `digest` applies. */
  readonly rankDelays?: RankDelays | undefined;
  /** The least wait of one rank before a send on an exclusive channel. */
  readonly rankFloor?: Duration | undefined;
  /** The holds of the send limit (`limitRoutes`) and the suppressions of the throttle (`throttleRoutes`). The default is no hold. */
  readonly holds?: readonly EscalationHold[] | undefined;
  readonly now: Instant;
}

/** One incident in a digest. */
export interface DigestEntry {
  readonly incident: Incident;
  /** `digest`, or the highest level of a quiet message or a hold of the incident for the person since the digest before. */
  readonly level: Level;
}

/** One digest message of one person on one step of the digest policy. */
export interface DigestSend {
  readonly person: PersonId;
  readonly channel: ChannelId;
  /** The index of the step in the digest policy, from 0. */
  readonly step: number;
  /** The digest time: the last instant of the daily time at or before `now`. */
  readonly at: Instant;
  /** The time at which the send is due: the digest time, then the time of the step, then the wait of the rank. */
  readonly due: Instant;
  /** The key of the message, from `digestKey`. */
  readonly key: string;
  /** True when `now` is in the quiet window of the person. */
  readonly quiet: boolean;
  /** The incidents of the digest, from the highest level, then from the earliest receipt. */
  readonly entries: readonly DigestEntry[];
}

/** The digests at `now`. */
export interface DigestPlan {
  /** The digest messages that are due at `now`. */
  readonly sends: readonly DigestSend[];
  /** The earliest time after `now` at which a digest can come due. */
  readonly wakeAt?: Instant;
}

/**
 * This function gives the digests at `now`. A person gets a digest when the person has a policy of the level `digest`
 * with no subject, and a daily time (`digestTimeOf`). Each step of the policy sends one message on its channel.
 *
 * - The digest time is the last instant of the daily time at or before `now`. A digest tells only the incidents that
 *   the system got at or before the digest time. Thus a later incident waits for the next digest, also when the digest
 *   of today had nothing to tell.
 * - An incident of the level `digest` goes in one digest of each step. A delivery of a louder level to the person
 *   keeps it out, because the person already has its message.
 * - A quiet message of `notice` or `urgent` in the quiet window puts its incident in the digest again. The message is after
 *   the digest time before, and at or before the digest time. The entry has the highest such level. A digest of this
 *   digest time that told the incident keeps it out.
 * - A hold of the send limit or a suppression of the throttle puts its incident in the digest. This applies only when
 *   the person has no message of the incident. The hold is after the digest time before, and at or before the digest
 *   time. The entry has the highest level of such holds. A digest of this digest time that told the incident keeps it
 *   out.
 * - An incident of the status `system` with a report after its last digest entry goes in again (AL-275). A system line gives
 *   a report only when a fact changes. Thus the digest tells each new fact of a line, for example each alert that the observe
 *   mode held.
 * - A fault of the system that ended in its hold time is in one digest, after the other incidents of its level. It can start up
 *   to two digest times before, because a fault that only this copy knows waits while another copy sends the digest.
 * - A digest with no incident sends nothing.
 * - Each step of a person sends one digest for each digest time, across the copies. A digest delivery of the step at or
 *   after the digest time keeps the step quiet. Thus the entries that only this copy knows wait for the next digest.
 * - A runtime that was down at the digest time sends the digest when it comes back, until the next digest time.
 */
export function planDigests(input: DigestInput): DigestPlan {
  const { state, now } = input;
  const policy = input.assess ?? DEFAULT_ASSESS_POLICY;
  const floors = rankFloors(input.channels, input.rankFloor);
  const rank = nonNegative(input.rank);
  const delay = nonNegative(rankDelayOf("digest", input.rankDelays, input.rankDelay));
  const isForeign = foreignIncidents(state.reports, input.sources);
  const received = new Map<string, Instant>();
  for (const report of state.reports) {
    const known = received.get(report.id);
    if (Number.isFinite(report.received) && (known === undefined || report.received < known)) received.set(report.id, report.received);
  }
  // The earliest receipt of a report of the incident. An incident with no time of receipt is not in a digest.
  const receiptOf = (incident: Incident): Instant => Math.min(...[incident.anchor, ...incident.reports].map((id) => received.get(id) ?? Number.POSITIVE_INFINITY));
  // The latest receipt of a report of the incident, for the updates of a system line.
  const latestOf = (incident: Incident): Instant => Math.max(...[incident.anchor, ...incident.reports].map((id) => received.get(id) ?? Number.NEGATIVE_INFINITY));
  // The reports of the system in their hold time. A fault that ended before the digest time is then still in the digest.
  const heldReports = new Set<string>(state.reports.flatMap((report) => (report.status === "system" && report.parameters[HOLD_PARAMETER] !== undefined ? [report.id] : [])));
  const endedFault = (incident: Incident): boolean => !incident.live && incident.status === "system" && heldReports.size > 0 && [incident.anchor, ...incident.reports].some((id) => heldReports.has(id));
  // The holds of each person, read one time for all the persons. A scan for each person costs persons × holds.
  let holdsBy: Map<PersonId, EscalationHold[]> | undefined;
  const holdsFor = (person: PersonId): readonly EscalationHold[] => {
    if (holdsBy === undefined) {
      holdsBy = new Map();
      for (const hold of input.holds ?? [])
        for (const id of personsOfHold(hold)) {
          const list = holdsBy.get(id);
          if (list === undefined) holdsBy.set(id, [hold]);
          else list.push(hold);
        }
    }
    return holdsBy.get(person) ?? [];
  };
  // The deliveries of each person, read one time for all the persons.
  const deliveriesBy = Map.groupBy(state.deliveries, (delivery) => delivery.person);
  // The incidents that a person can have in a digest: each public incident, and the private incidents of the person. A private
  // incident is of the persons of its addresses, and of each person with a delivery or a hold of it. A burst can give one
  // private message to each person. Then a scan of each incident for each person costs the square of the persons.
  const open = input.incidents.filter((incident) => !isPrivate(incident));
  let privateBy: Map<PersonId, Set<Incident>> | undefined;
  const incidentsFor = (person: PersonId): readonly Incident[] => {
    if (open.length === input.incidents.length) return open;
    if (privateBy === undefined) {
      const by = new Map<PersonId, Set<Incident>>();
      const note = (id: PersonId, incident: Incident): void => {
        const found = by.get(id);
        if (found === undefined) by.set(id, new Set([incident]));
        else found.add(incident);
      };
      const byReport = new Map<string, Incident>();
      for (const incident of input.incidents) {
        if (incident.addresses === undefined) continue;
        for (const id of incident.addresses) note(id, incident);
        for (const id of [incident.anchor, ...incident.reports]) byReport.set(id, incident);
      }
      const noteItem = (id: PersonId, report: string): void => {
        const incident = byReport.get(report);
        if (incident !== undefined) note(id, incident);
      };
      for (const delivery of state.deliveries) noteItem(delivery.person, delivery.incident);
      for (const hold of input.holds ?? []) for (const id of personsOfHold(hold)) noteItem(id, hold.incident);
      privateBy = by;
    }
    return [...open, ...(privateBy.get(person) ?? [])];
  };
  const sends: DigestSend[] = [];
  const wakes: Instant[] = [];
  for (const recipient of input.recipients) {
    const { watch } = recipient;
    const person = watch.person;
    const digest = policyFor(recipient.policies, "digest", { status: "actual", about: [] });
    const daily = digest === undefined ? undefined : digestTimeOf(digest, watch.quiet);
    if (digest === undefined || daily === undefined) continue;
    const waitOf = (channel: ChannelId): Duration => rank * Math.max(delay, floors.get(channel) ?? 0);
    const upcoming = dailyInstant(daily, now, true);
    if (upcoming !== undefined) for (const step of digest.steps) wakes.push(upcoming + nonNegative(step.at) + waitOf(step.channel));
    const at = dailyInstant(daily, now);
    if (at === undefined) continue;
    const before = dailyInstant(daily, at - 1);
    const oldest = before === undefined ? undefined : dailyInstant(daily, before - 1);
    const mine = deliveriesBy.get(person) ?? [];
    const holds = holdsFor(person).filter((hold) => hold.at <= at && (before === undefined || hold.at > before));
    // The deliveries and the holds of the person for each report id (AL-222). Thus each incident reads only its own
    // items, not each delivery of the person. A scan of the deliveries for each incident costs incidents × deliveries for each step.
    const mineOf = itemsByReport(mine);
    const holdsOf = itemsByReport(holds);
    digest.steps.forEach((step, index) => {
      // Another copy, or this copy before a restart, sent the digest of this time and step. Its record is in the shared ledger.
      if (mine.some((delivery) => delivery.level === "digest" && delivery.step === index && delivery.at >= at)) return;
      const entries: DigestEntry[] = [];
      const faults = new Set<Incident>();
      for (const incident of incidentsFor(person)) {
        const reports = new Set<string>([incident.anchor, ...incident.reports]);
        const own = mineOf(reports);
        const told = own.filter((delivery) => delivery.level === "digest" && delivery.step === index);
        const louder = own.filter((delivery) => delivery.level !== "digest");
        const night = louder.filter(
          (delivery) => delivery.level !== "life-safety" && delivery.at <= at && (before === undefined || delivery.at > before) && inQuietWindow(watch.quiet, delivery.at),
        );
        if (night.length > 0) {
          if (!told.some((delivery) => delivery.at >= at)) entries.push({ incident, level: highest(night.map((delivery) => delivery.level)) });
          continue;
        }
        const held = louder.length === 0 ? holdsOf(reports) : [];
        if (held.length > 0) {
          if (!told.some((delivery) => delivery.at >= at)) entries.push({ incident, level: highest(held.map((hold) => hold.level)) });
          continue;
        }
        // A system line with a report after its last digest entry, at or before the digest time, goes in again (AL-275).
        const latest = told.length > 0 && incident.status === "system" ? latestOf(incident) : Number.NEGATIVE_INFINITY;
        const updated = latest <= at && latest > Math.max(...told.map((delivery) => delivery.at));
        if (louder.length > 0 || (told.length > 0 && !updated) || !(receiptOf(incident) <= at)) continue;
        // A short fault of the system that ended goes in the next digest one time. The assessment reads it as a live incident.
        const ended = told.length === 0 && receiptOf(incident) > (oldest ?? Number.NEGATIVE_INFINITY) && endedFault(incident);
        if (!incident.live && !ended) continue;
        if (ended) faults.add(incident);
        if (reachedAssessment(assess(ended ? { ...incident, live: true } : incident, watch, input.places, policy, now, isForeign(incident))).level === "digest") entries.push({ incident, level: "digest" });
      }
      if (entries.length === 0) return;
      const due = at + nonNegative(step.at) + waitOf(step.channel);
      if (now < due) {
        wakes.push(due);
        return;
      }
      entries.sort(
        (a, b) => LEVELS.indexOf(b.level) - LEVELS.indexOf(a.level) || Number(faults.has(a.incident)) - Number(faults.has(b.incident)) || receiptOf(a.incident) - receiptOf(b.incident) || compareCodeUnits(a.incident.anchor, b.incident.anchor),
      );
      sends.push({ person, channel: step.channel, step: index, at, due, key: digestKey({ person, at, step: index }), quiet: inQuietWindow(watch.quiet, now), entries });
    });
  }
  const later = wakes.filter((time) => Number.isFinite(time) && time > now);
  return later.length === 0 ? { sends } : { sends, wakeAt: Math.min(...later) };
}

/**
 * This function makes the message of a digest. The title has the count of the incidents. The body has one line for
 * each incident: its title (`incidentTitle`), after its level when the level is not `digest`. The channel cuts the text
 * to its limits. The incident of the message is the first incident of the digest.
 */
export function digestMessageOf(send: DigestSend, reports: readonly Report[]): Message {
  const count = send.entries.length;
  const lines = send.entries.map((entry) => `- ${entry.level === "digest" ? "" : `${entry.level}: `}${entryTitle(entry.incident, reports)}`);
  return {
    key: send.key,
    person: send.person,
    level: "digest",
    title: count === 1 ? "The digest: 1 alert" : `The digest: ${String(count)} alerts`,
    body: lines.join("\n"),
    // A send of `planDigests` has one incident or more.
    incident: send.entries[0]!.incident.anchor,
    quiet: send.quiet,
  };
}

// The title of an incident in a digest. The cancel of a system line does not name the fault. Thus an ended fault keeps the title
// of its last report before the cancel.
function entryTitle(incident: Incident, reports: readonly Report[]): string {
  if (incident.live || incident.status !== "system") return incidentTitle(incident, reports);
  const members = new Set<string>(incident.reports);
  const before = reports.filter((report) => members.has(report.id) && report.op !== "cancel").map((report) => report.id);
  return `${incidentTitle({ ...incident, reports: before }, reports)} It ended.`;
}

/**
 * This function gives the record of a digest that a channel accepted. The record is one delivery of the level `digest`
 * for each incident of the digest. Each delivery has the time of the accept and the receipt of the channel.
 */
export function digestDeliveries(send: DigestSend, accepted: Instant, receipt?: Receipt): Delivery[] {
  return send.entries.map((entry) => ({
    key: digestEntryKey(send.key, entry.incident.anchor),
    incident: entry.incident.anchor,
    level: "digest",
    person: send.person,
    channel: send.channel,
    step: send.step,
    at: accepted,
    ...(receipt === undefined ? {} : { receipt }),
  }));
}

/**
 * This function gives a reader of the items of a set of report ids. The reader gives the items in the order of the list.
 * Thus its value is equal to a filter of the list by the set.
 */
function itemsByReport<T extends { readonly incident: string }>(items: readonly T[]): (reports: ReadonlySet<string>) => T[] {
  const index = new Map<string, number[]>();
  items.forEach((item, at) => {
    const held = index.get(item.incident);
    if (held === undefined) index.set(item.incident, [at]);
    else held.push(at);
  });
  return (reports) => {
    const found: number[] = [];
    for (const report of reports) for (const at of index.get(report) ?? []) found.push(at);
    return found.sort((a, b) => a - b).map((at) => items[at]!);
  };
}

const nonNegative = (value: number | undefined): number => (value !== undefined && Number.isFinite(value) && value > 0 ? value : 0);

// The highest of some levels. An empty list gives `digest`.
const highest = (levels: readonly Level[]): Level => LEVELS[Math.max(0, ...levels.map((level) => LEVELS.indexOf(level)))]!;
