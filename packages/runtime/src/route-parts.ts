/**
 * This module holds the routes of a delivery step in parts of the persons (AL-155). A step has one route for each pair of an
 * incident and a person. On 2026-11-24, 1,000 incidents and 1,500 persons took 4 GB. Almost all of those routes have no work: the
 * send limit holds them. Thus a step with many pairs makes the routes of some persons, and then of the next persons.
 * It keeps only the routes with work and the sums of the others. Each rule of the send limit and of the throttle reads one
 * person, thus the parts give the same work as one list.
 */
import { compareRoutes, groupHolds, groupStarts, type EscalationHold, type EscalationStart, type Incident, type Instant, type PersonId, type Recipient, type Route, type Suppression } from "@mark1russell7/alerts";
import { compareCodeUnits } from "@mark1russell7/text/order";
import { earliest } from "./view.ts";

/** The most pairs of a live incident and a person in one part. A step with no more pairs has one part, and it keeps each route. */
export const PART_ROUTES = 20_000;

/** The new starts of one incident and one episode, one record for many persons (`groupStarts`). */
export interface NewStarts {
  readonly incident: Incident;
  readonly episode: number;
  readonly starts: readonly EscalationStart[];
}

/** The routes of a step at one state of the log, after the send limit and the throttle. */
export interface StepRoutes {
  /** The routes in the order of `route`. With more than one part, they are only the routes with work (`hasWork`) and the routes of the kept persons. */
  readonly routes: readonly Route[];
  /** The count of all the routes, also of the routes that no list keeps. */
  readonly count: number;
  /** The incident of each route, one time for each anchor. */
  readonly incidents: ReadonlyMap<string, Incident>;
  readonly starts: readonly NewStarts[];
  /** The new holds of the send limit. */
  readonly holds: readonly EscalationHold[];
  /** The new suppressions of the throttle. */
  readonly suppressions: readonly Suppression[];
  /** The earliest wake time of all the routes. */
  readonly wakeAt?: Instant;
}

/** The routes of one part, after the send limit and the throttle. */
export type LimitedRoutes = Pick<StepRoutes, "routes" | "holds" | "suppressions">;

/** This function gives the parts of the recipients. The persons of more than one part are in the order of their ids. */
export function recipientParts(recipients: readonly Recipient[], incidents: number, most: number = PART_ROUTES): readonly (readonly Recipient[])[] {
  const size = Math.max(1, Math.floor(most / Math.max(1, incidents)));
  if (recipients.length <= size) return [recipients];
  const sorted = recipients.toSorted((a, b) => compareCodeUnits(a.watch.person, b.watch.person));
  return Array.from({ length: Math.ceil(sorted.length / size) }, (_, index) => sorted.slice(index * size, (index + 1) * size));
}

/**
 * This function gives a reader of the items of the persons of one part, for example their deliveries. The first part groups the
 * items by person, thus each item is read one time, not one time for each part. A part with all the persons gets the list as it
 * is, also with the items of a person that the configuration no longer has. The items of one person stay in their order.
 */
export function itemsOfPersons<T extends { readonly person: PersonId }>(items: readonly T[], persons: number): (part: readonly Recipient[]) => readonly T[] {
  let byPerson: Map<PersonId, T[]> | undefined;
  return (part) => {
    if (part.length >= persons) return items;
    byPerson ??= Map.groupBy(items, (item) => item.person);
    return [...new Set(part.map((recipient) => recipient.watch.person))].flatMap((person) => byPerson?.get(person) ?? []);
  };
}

/**
 * This function tells if a step or its next step does something with a route. The work is a send, a cancel, a poll, the end
 * of an episode, or an exhaustion of a sent escalation. `StepRoutes.starts` has the start of a route.
 */
export function hasWork(route: Route): boolean {
  const { plan } = route;
  return plan.sends.length > 0 || plan.cancels.length > 0 || route.polls.length > 0 || route.freshEnd || (plan.state === "exhausted" && route.held === undefined && route.suppressed === undefined);
}

// The new starts of some routes. The episode is not in a start, thus each episode has its own records.
function newStarts(routes: readonly Route[]): readonly NewStarts[] {
  const byEpisode = Map.groupBy(routes.filter((entry) => entry.fresh), (entry) => `${entry.incident.anchor}:${String(entry.episode)}`);
  return [...byEpisode.values()].map((entries) => ({ incident: entries[0]!.incident, episode: entries[0]!.episode, starts: groupStarts(entries.map((entry) => entry.start)) }));
}

/** This function gives the step routes of one part. It drops each route that `keep` refuses. */
export function stepRoutes(part: LimitedRoutes, keep?: (route: Route) => boolean): StepRoutes {
  const { routes, holds, suppressions } = part;
  const wakeAt = earliest(routes.map((entry) => entry.plan.wakeAt));
  return {
    routes: keep === undefined ? routes : routes.filter(keep),
    count: routes.length,
    incidents: new Map(routes.map((entry) => [entry.incident.anchor, entry.incident])),
    starts: newStarts(routes),
    holds,
    suppressions,
    ...(wakeAt === undefined ? {} : { wakeAt }),
  };
}

/** This function joins the step routes of the parts. The records of the starts and of the holds join too, thus their count does not grow with the parts. */
export function joinRoutes(parts: readonly StepRoutes[]): StepRoutes {
  if (parts.length === 1) return parts[0]!;
  const byEpisode = Map.groupBy(parts.flatMap((part) => part.starts), (entry) => `${entry.incident.anchor}:${String(entry.episode)}`);
  const wakeAt = earliest(parts.map((part) => part.wakeAt));
  return {
    routes: parts.flatMap((part) => part.routes).sort(compareRoutes),
    count: parts.reduce((sum, part) => sum + part.count, 0),
    incidents: new Map(parts.flatMap((part) => [...part.incidents])),
    starts: [...byEpisode.values()].map((entries) => ({ ...entries[0]!, starts: groupStarts(entries.flatMap((entry) => entry.starts)) })),
    holds: groupHolds(parts.flatMap((part) => part.holds)),
    suppressions: parts.flatMap((part) => part.suppressions),
    ...(wakeAt === undefined ? {} : { wakeAt }),
  };
}

/** The input of `routesInParts`. */
export interface PartsInput {
  readonly recipients: readonly Recipient[];
  /** The count of the live incidents. */
  readonly incidents: number;
  /** The persons whose routes a later step of the pass reads, for example the persons with a check-in. */
  readonly persons?: ReadonlySet<PersonId> | undefined;
  /** The most pairs of one part. The default is `PART_ROUTES`. */
  readonly most?: number | undefined;
  /** This function gives a turn of the event loop between two parts. */
  readonly turn?: (() => Promise<void>) | undefined;
  /** This function gives the routes of the recipients of one part, after the send limit and the throttle. */
  part(recipients: readonly Recipient[]): LimitedRoutes;
}

/** This function makes the routes of a step in parts. It keeps no more than the work of the earlier parts and the routes of one part. */
export async function routesInParts(input: PartsInput): Promise<StepRoutes> {
  const parts = recipientParts(input.recipients, input.incidents, input.most);
  if (parts.length === 1) return stepRoutes(input.part(parts[0]!));
  const keep = (route: Route): boolean => hasWork(route) || input.persons?.has(route.person) === true;
  const done: StepRoutes[] = [];
  for (const recipients of parts) {
    if (done.length > 0) await input.turn?.();
    done.push(stepRoutes(input.part(recipients), keep));
  }
  return joinRoutes(done);
}
