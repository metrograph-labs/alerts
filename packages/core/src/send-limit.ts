/**
 * This module holds the send limit of each person (AL-72). It is pure. The limit keeps a burst of new incidents away
 * from the phone of a person. Each level below `life-safety` admits a count of new escalations in each window, over all
 * the copies of the system. The digest tells each incident that the limit held. The private incidents (AL-92) have their own
 * places, thus the messages of the operator and the alerts do not take places from each other. A person with a hold gets
 * one notice in each window (`heldPersons`, AL-81).
 */
import { compareCodeUnits } from "@mark1russell7/text/order";
import { isPrivate } from "./audience.ts";
import { LEVELS } from "./contracts.ts";
import type { CopyWatch, Delivery, Duration, Incident, Instant, Level, PersonId, Report, ReportId } from "./contracts.ts";
import { personsOfHold, type EscalationHold, type Route } from "./delivery.ts";
import { messageKey } from "./ids.ts";
import { copyStages } from "./system-reports.ts";
import type { HeldAlert, HeldPerson } from "./system-inputs.ts";

// These names are in a leaf module, so the other parts of the core use them with no import cycle (AL-265).
export type { HeldAlert, HeldPerson } from "./system-inputs.ts";

/** The levels with a send limit. A `life-safety` escalation has no limit, and the level `digest` has no escalation. */
export type LimitedLevel = "notice" | "urgent";

/** The levels with a send limit, from the lowest level up. */
export const LIMITED_LEVELS: readonly LimitedLevel[] = ["notice", "urgent"];

/** The send limit of each person: the most new escalations of each level in one window, over all the copies. */
export interface SendLimits {
  /** The length of the window. */
  readonly window: Duration;
  /** The most new escalations of the level `notice` of one person in one window. */
  readonly notice: number;
  /** The most new escalations of the level `urgent` of one person in one window. */
  readonly urgent: number;
}

/** The part of the configuration that changes the send limit. Each field that is absent keeps its default. */
export type SendLimitConfig = Partial<SendLimits>;

/**
 * The default send limit: 6 notices and 12 urgent escalations in one hour. From 2026-11-16 to 2026-11-18, before the
 * burst of AL-72, the busiest hour of one person had 4 notices and 8 urgent messages. The limit adds 50 percent.
 */
export const DEFAULT_SEND_LIMITS: SendLimits = { window: 3_600_000, notice: 6, urgent: 12 };

/** The shortest window of a send limit: one minute. */
export const SEND_LIMIT_MIN_WINDOW: Duration = 60_000;

/** The longest window of a send limit: one day. */
export const SEND_LIMIT_MAX_WINDOW: Duration = 86_400_000;

/** This function gives the send limit of a configuration. Each field that is absent has its default. */
export function sendLimitsOf(config: SendLimitConfig | undefined): SendLimits {
  return { ...DEFAULT_SEND_LIMITS, ...config };
}

/**
 * This function gives the problems of the send limit of a configuration. The window is one minute to one day. Each
 * count is an integer of 1 or more.
 */
export function sendLimitProblems(config: SendLimitConfig): string[] {
  const problems: string[] = [];
  const { window } = config;
  if (window !== undefined && !(Number.isInteger(window) && window >= SEND_LIMIT_MIN_WINDOW && window <= SEND_LIMIT_MAX_WINDOW)) {
    problems.push(`The window of the send limit is ${String(window)} ms. It must be an integer from ${SEND_LIMIT_MIN_WINDOW} to ${SEND_LIMIT_MAX_WINDOW} ms.`);
  }
  for (const level of LIMITED_LEVELS) {
    const count = config[level];
    if (count !== undefined && !(Number.isInteger(count) && count >= 1)) problems.push(`The send limit of the level ${level} is ${String(count)}. It must be an integer of 1 or more.`);
  }
  return problems;
}

/** This function tells if a level has a send limit. */
export function isLimitedLevel(level: Level): level is LimitedLevel {
  return (LIMITED_LEVELS as readonly Level[]).includes(level);
}

/**
 * This function gives the share of the send limit for this copy at `at`. This copy does not see the sends of a copy
 * that it cannot read. That copy does not see the sends of this copy. Thus each of them takes one share: 1 divided by
 * 1 plus the count of these copies. With each other copy read, the share is 1.
 *
 * - A copy in the stage `unread` counts.
 * - A copy with no read from the start of its watch also counts. Thus two copies that start in a split send one limit together.
 */
export function limitShare(watches: readonly CopyWatch[], at: Instant): number {
  return 1 / (1 + watches.filter((watch) => watch.read === undefined || copyStages(watch, at).includes("unread")).length);
}

/**
 * This function gives each person with a hold in the window before `at`, in the order of the person ids (AL-81).
 *
 * - A hold counts from its time until one window after it. A hold after `at` does not count.
 * - A hold of a private report (`reports`, AL-92) does not count. Thus a held message of the operator, or a held notice
 *   of the send limit, opens no notice of the send limit.
 * - The headline of each held alert comes from the report of the hold (AL-98). Thus the notice tells which alerts wait.
 */
export function heldPersons(holds: readonly EscalationHold[], reports: readonly Pick<Report, "id" | "addresses" | "headline">[], window: Duration, at: Instant): HeldPerson[] {
  // A hold names the report of the start of its escalation, thus the ids of the private reports find each private hold.
  const secret = new Set(reports.filter(isPrivate).map((report) => report.id));
  const headlines = new Map(reports.map((report) => [report.id, report.headline]));
  const persons = new Map<PersonId, EscalationHold[]>();
  for (const hold of holds) {
    if (hold.at > at || hold.at + window <= at || secret.has(hold.incident)) continue;
    for (const person of personsOfHold(hold)) {
      const list = persons.get(person);
      if (list === undefined) persons.set(person, [hold]);
      else list.push(hold);
    }
  }
  return [...persons.entries()].sort(([a], [b]) => compareCodeUnits(a, b)).map(([person, list]) => {
    // A loop, not a spread: a long burst gives one argument for each hold, and the stack has a limit.
    let [first, last] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const hold of list) [first, last] = [Math.min(first, hold.at), Math.max(last, hold.at)];
    return { person, first, last, until: last + window, count: list.length, alerts: heldAlerts(list, headlines) };
  });
}

/** This function gives the held alerts of the holds of one person: one for each incident with a known report (AL-98). */
function heldAlerts(list: readonly EscalationHold[], headlines: ReadonlyMap<ReportId, string>): HeldAlert[] {
  const rank = (level: Level): number => LEVELS.indexOf(level);
  const top = new Map<ReportId, EscalationHold>();
  for (const hold of list) {
    const known = top.get(hold.incident);
    if (known === undefined || rank(hold.level) > rank(known.level) || (hold.level === known.level && hold.at < known.at)) top.set(hold.incident, hold);
  }
  return [...top.values()]
    .flatMap((hold) => {
      const headline = headlines.get(hold.incident);
      return headline === undefined ? [] : [{ hold, headline }];
    })
    .sort((a, b) => rank(b.hold.level) - rank(a.hold.level) || a.hold.at - b.hold.at || compareCodeUnits(a.hold.incident, b.hold.incident))
    .map(({ hold, headline }) => ({ incident: hold.incident, level: hold.level, headline }));
}

/**
 * This function gives the age of the event of an incident at `now`, for the order of the send limit (AL-14). An incident of
 * the urgency `past` with an onset has the age `now` less the onset, at least 0. Each other incident has the age 0.
 */
export function eventAge(incident: Pick<Incident, "urgency" | "onset">, now: Instant): Duration {
  if (incident.urgency !== "past" || incident.onset === undefined || !Number.isFinite(incident.onset) || !Number.isFinite(now)) return 0;
  return Math.max(0, now - incident.onset);
}

/** The most persons of one record of a hold. Thus a record stays under approximately 32 KB in the log, and a hold of more persons has more records. */
export const HOLD_PERSONS = 1_000;

/** This function gives the key of the incident, the level and the episode of a hold. The persons with one key can be in one record. */
const groupKey = (hold: Pick<EscalationHold, "incident" | "level" | "episode">): string => `${hold.incident}:${hold.level}:${String(hold.episode)}`;

/**
 * This function puts the holds of one time into one record for each incident, level and episode, with at most `HOLD_PERSONS`
 * persons. The records are in the order of the first hold of each one, and the persons of a record are sorted. Thus the holds of a
 * burst that reaches 1,000 persons are one record for each incident, not 1,000.
 */
export function groupHolds(holds: readonly EscalationHold[]): readonly EscalationHold[] {
  const groups = Map.groupBy(holds, (hold) => `${groupKey(hold)}:${String(hold.at)}`);
  if (groups.size === holds.length) return holds;
  return [...groups.values()].flatMap((group) => {
    const persons = [...new Set(group.flatMap(personsOfHold))].sort(compareCodeUnits);
    const { incident, level, episode, at } = group[0]!;
    return Array.from({ length: Math.ceil(persons.length / HOLD_PERSONS) }, (_, index): EscalationHold => {
      const [person, ...others] = persons.slice(index * HOLD_PERSONS, (index + 1) * HOLD_PERSONS);
      return { incident, level, person: person!, episode, at, ...(others.length === 0 ? {} : { others }) };
    });
  });
}

/** This function tells if a record of a hold has a person. Its other persons are sorted, thus the search halves the list at each step. */
function holdHas(hold: EscalationHold, person: PersonId): boolean {
  if (hold.person === person) return true;
  const others = hold.others ?? [];
  let [low, high] = [0, others.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compareCodeUnits(others[middle]!, person) < 0) low = middle + 1;
    else high = middle;
  }
  return others[low] === person;
}

/**
 * This function gives the reader of the holds of the log: the last hold of one person, or undefined. The index has one entry for
 * each record, not one for each person. Thus it stays small when a burst holds many incidents for many persons.
 */
function holdReader(holds: readonly EscalationHold[]): (key: Pick<EscalationHold, "incident" | "level" | "person" | "episode">) => EscalationHold | undefined {
  // An old log has one record for each person. Then the exact key of the person finds the record with no search of the list.
  const alone = new Map<string, EscalationHold>();
  const shared = new Map<string, EscalationHold[]>();
  for (const hold of holds) {
    if (hold.others === undefined) {
      alone.set(holdKey(hold), hold);
      continue;
    }
    const list = shared.get(groupKey(hold));
    if (list === undefined) shared.set(groupKey(hold), [hold]);
    else list.push(hold);
  }
  return ({ incident, level, person, episode }) => {
    const single = alone.get(holdKey({ incident, level, person, episode }));
    if (single !== undefined) return single;
    const hold = shared.get(groupKey({ incident, level, episode }))?.findLast((item) => holdHas(item, person));
    // A route has the hold of its own person only.
    return hold === undefined ? undefined : { incident, level, person, episode, at: hold.at };
  };
}

/** This function gives the key of a hold: one hold for each escalation and episode. A record of many persons has the key of its first person. */
export function holdKey(hold: Pick<EscalationHold, "incident" | "level" | "person" | "episode">): string {
  return `${hold.incident}:${hold.level}:${hold.person}:${String(hold.episode)}`;
}

/** The input of `limitRoutes`. */
export interface LimitInput {
  /** The routes at `now` (`route`). */
  readonly routes: readonly Route[];
  /** The deliveries of the ledger: the deliveries of this copy and the deliveries of the other copies. */
  readonly deliveries: readonly Delivery[];
  /** The holds of the log. */
  readonly holds: readonly EscalationHold[];
  /** The send limit. The default is `DEFAULT_SEND_LIMITS`. */
  readonly limits?: SendLimits | undefined;
  /** The share of the limit for this copy (`limitShare`), above 0 and at most 1. The default is 1. */
  readonly share?: number | undefined;
  /**
   * The delivery keys of the sends that this copy started and that have no end yet: a send in flight, or an open copy.
   * A route with one of these sends keeps its place. The default is no key.
   */
  readonly started?: ReadonlySet<string> | undefined;
  /**
   * The reports of the merge state (`MergeState.reports`). A delivery of a private report counts only in the private
   * places of its person and level. The default is no report: then only the routes tell the private incidents.
   */
  readonly reports?: readonly Pick<Report, "id" | "addresses">[] | undefined;
  readonly now: Instant;
}

/** The result of `limitRoutes`. */
export interface LimitResult {
  /** The routes in the same order. A held route has no send in its plan, and it has the hold (`Route.held`). */
  readonly routes: readonly Route[];
  /** The new holds at `now`, one record for each incident, level and episode (`groupHolds`), in the order of the routes. The runtime writes them to its log. */
  readonly holds: readonly EscalationHold[];
}

/**
 * This function applies the send limit of each person to the routes.
 *
 * - A route of `life-safety` has no limit. It does not change.
 * - A route with a hold in the log is held. The hold does not end in its episode.
 * - A route with a delivery in its episode is admitted. Its later steps go with no limit, thus the repeats of an
 *   alert are not cut.
 * - A route with a send and no delivery is new. Each person and each level has a count of places. The count is the
 *   limit times the share, less the incidents with a delivery of the level in the window. The deliveries of the
 *   other copies count, thus the limit applies over all the copies. The places of the share are at least 1, thus each
 *   copy that runs alone still sends.
 * - Each delivery in the window counts, not only the first delivery of the incident. Thus a new episode of an old
 *   incident counts after its send, and the window cannot hold more than the limit.
 * - The new routes get places in the order of the age of their event (AL-14). Then the first due time, the anchor and
 *   the episode decide. The age is `now` less the onset of an incident of the urgency `past`, for example an
 *   earthquake. Each other incident, and a past one with no onset, has the age 0. Thus a late report of an old event does
 *   not take the place of a current one. Of two late events, the fresher one goes first. A new route with no place
 *   gets a hold at `now`.
 * - A send in flight or a refused send has no delivery yet. Its route stays new, and it keeps its place, because its
 *   first due time is early. Thus the count of the admitted escalations does not pass the limit over many passes.
 * - A route with a started send (`started`) gets a place before each other new route, and it does not get a hold. The
 *   phone can already have its message. Thus a new route with an earlier due time cannot take its place.
 * - A held route has no send in its plan. Its cancels stay.
 * - A private incident (`addresses`, AL-92) has its own places for each person and level, with the same counts. Only the
 *   deliveries of the private reports count in them. Thus a burst of messages of the operator does not hold an alert.
 *   Also, a busy hour of alerts does not hold a message of the operator.
 */
export function limitRoutes(input: LimitInput): LimitResult {
  const limits = input.limits ?? DEFAULT_SEND_LIMITS;
  const share = input.share !== undefined && input.share > 0 && input.share <= 1 ? input.share : 1;
  const logged = holdReader(input.holds);
  // The ids of the private reports: of the reports of the merge state, and of the incidents of the routes. A delivery holds
  // the anchor of its incident at the time of its send. The anchor is one of the reports, thus the set finds it also after
  // a change of the anchor.
  const secret = new Set<string>();
  for (const report of input.reports ?? []) if (isPrivate(report)) secret.add(report.id);
  for (const entry of input.routes) if (isPrivate(entry.incident)) for (const id of [entry.incident.anchor, ...entry.incident.reports]) secret.add(id);
  const groupOf = (person: PersonId, level: Level, only: boolean): string => `${level} ${person}${only ? " private" : ""}`;
  // The incidents of each person at each level with a limit that have a delivery in the window. An incident counts one
  // time, also with many steps or episodes. A time that is not a number is in no window. Two reports of one merged
  // incident can count two times, thus the limit can hold an escalation early, never late.
  const counted = new Set<string>();
  const used = new Map<string, number>();
  for (const delivery of input.deliveries) {
    if (!isLimitedLevel(delivery.level) || !(delivery.at > input.now - limits.window && delivery.at <= input.now)) continue;
    const group = groupOf(delivery.person, delivery.level, secret.has(delivery.incident));
    const key = `${group} ${delivery.incident}`;
    if (counted.has(key)) continue;
    counted.add(key);
    used.set(group, (used.get(group) ?? 0) + 1);
  }

  // The new routes of each person and level.
  const fresh = new Map<string, { readonly index: number; readonly due: Instant; readonly started: boolean }[]>();
  const held = new Map<number, EscalationHold>();
  input.routes.forEach((entry, index) => {
    const level = entry.policy.level;
    if (!isLimitedLevel(level)) return;
    const hold = logged({ incident: entry.start.incident, level, person: entry.person, episode: entry.episode });
    if (hold !== undefined) {
      held.set(index, hold);
      return;
    }
    if (entry.deliveries.length > 0 || entry.plan.sends.length === 0) return;
    const group = groupOf(entry.person, level, isPrivate(entry.incident));
    const due = Math.min(...entry.plan.sends.map((send) => send.due));
    const started = input.started !== undefined && entry.plan.sends.some((send) => input.started?.has(messageKey(send)) === true);
    const list = fresh.get(group);
    if (list === undefined) fresh.set(group, [{ index, due, started }]);
    else list.push({ index, due, started });
  });
  const added: { readonly index: number; readonly hold: EscalationHold }[] = [];
  for (const [group, entries] of fresh) {
    const level = group.slice(0, group.indexOf(" ")) as LimitedLevel;
    const places = Math.max(0, Math.max(1, Math.floor(limits[level] * share)) - (used.get(group) ?? 0));
    // The routes with a started send take their places first. They do not get a hold, also past the limit.
    const begun = entries.filter((item) => item.started).length;
    const ordered = entries
      .filter((item) => !item.started)
      .sort((a, b) => {
        const left = input.routes[a.index]!;
        const right = input.routes[b.index]!;
        return eventAge(left.incident, input.now) - eventAge(right.incident, input.now) || a.due - b.due || compareCodeUnits(left.start.incident, right.start.incident) || left.episode - right.episode;
      });
    for (const { index } of ordered.slice(Math.max(0, places - begun))) {
      const entry = input.routes[index]!;
      const hold: EscalationHold = { incident: entry.start.incident, level, person: entry.person, episode: entry.episode, at: input.now };
      held.set(index, hold);
      added.push({ index, hold });
    }
  }
  if (held.size === 0) return { routes: input.routes, holds: [] };
  return {
    routes: input.routes.map((entry, index) => {
      const hold = held.get(index);
      return hold === undefined ? entry : { ...entry, plan: { ...entry.plan, sends: [] }, held: hold };
    }),
    holds: groupHolds(added.sort((a, b) => a.index - b.index).map(({ hold }) => hold)),
  };
}
