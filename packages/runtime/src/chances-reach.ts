/**
 * The measured chances that a message reaches a person: the parts `phone:<person>` and `person:<person>` of the joined
 * stack. The counts come from the deliveries and the acknowledgments in the log of one copy of the system.
 *
 * One trial is one episode: the life-safety sends of one incident to one person. The drills give most of the episodes.
 *
 * - The phone (`phone:<person>`) has a success when the person acknowledged through a message in `REACH_WAIT`. The
 *   acknowledgment shows that a message came to the phone.
 * - The person (`person:<person>`) has a trial only when the phone has a success. The success is an acknowledgment in
 *   `REACH_LIMIT`. Thus the product of the two chances is the share of the episodes with an acknowledgment in time.
 *
 * These episodes give no trial:
 *
 * - An episode with no `REACH_WAIT` between its first send and the end of the log.
 * - An episode with an acknowledgment from the page of the runtime (`ui`), because it does not test the phone.
 * - An episode that ended before `REACH_LIMIT` with no acknowledgment, because the person had too little time.
 * - An episode with no acknowledgment while the person acknowledged another incident of the level. The merge can join the
 *   two incidents, and then one acknowledgment is the answer to the two.
 * - A reminder of a check-in or a message to its contacts. The answer to it is a check-in, not an acknowledgment.
 */

import { checkInAnchor } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";
import { openDatabase } from "@mark1russell7/sqlite";
import type { TimeWindow } from "./placement-chances.ts";

/** The time in which a person acknowledges for a success of the part of the person: 10 minutes. It is shorter than the wait of a drill. */
export const REACH_LIMIT: number = 10 * 60_000;

/** The time in which an acknowledgment shows that the phone got a message: one day. */
export const REACH_WAIT: number = 86_400_000;

/** The fewest episodes of a person that give a record. */
export const MIN_REACH_TRIALS = 5;

/** The prefix of the persons that are the contacts of a check-in. */
const CONTACT_PREFIX = "checkin:";

/** One send, one acknowledgment or one end of an episode in the log. */
export interface ReachFact {
  readonly kind: "send" | "ack" | "end";
  readonly incident: string;
  readonly person: string;
  readonly at: number;
  /** The way of an acknowledgment: a channel, `link` or `ui`. */
  readonly via?: string;
}

/** The facts of the log for the reach of the persons. */
export interface ReachFacts {
  readonly facts: readonly ReachFact[];
  /** The incidents of the check-ins. Their sends give no trial. */
  readonly checkIns: ReadonlySet<string>;
}

/** The counts of one person. */
export interface ReachCount {
  readonly person: string;
  readonly phone: { readonly successes: number; readonly trials: number };
  readonly answer: { readonly successes: number; readonly trials: number };
}

const episodeKey = (fact: Pick<ReachFact, "incident" | "person">): string => JSON.stringify([fact.person, fact.incident]);

/**
 * This function gives the counts of each person in a window, in the order of the person ids. An episode is in the window
 * when its first send is in the window. A fact that is in the log two times counts one time.
 */
export function reachCounts(input: ReachFacts, window: TimeWindow): readonly ReachCount[] {
  const sends = new Map<string, ReachFact>();
  const ends = new Map<string, number[]>();
  const acks = new Map<string, ReachFact[]>();
  for (const fact of input.facts) {
    if (fact.kind === "send") {
      if (input.checkIns.has(fact.incident) || fact.person.startsWith(CONTACT_PREFIX)) continue;
      const first = sends.get(episodeKey(fact));
      if (first === undefined || fact.at < first.at) sends.set(episodeKey(fact), fact);
    } else if (fact.kind === "end") ends.set(episodeKey(fact), [...(ends.get(episodeKey(fact)) ?? []), fact.at]);
    else acks.set(fact.person, [...(acks.get(fact.person) ?? []), fact]);
  }
  const counts = new Map<string, { phone: { successes: number; trials: number }; answer: { successes: number; trials: number } }>();
  for (const [key, first] of sends) {
    if (first.at < window.from || first.at > window.to || first.at + REACH_WAIT > window.to) continue;
    const near = (acks.get(first.person) ?? []).filter((ack) => ack.at >= first.at && ack.at <= first.at + REACH_WAIT);
    const own = near.filter((ack) => ack.incident === first.incident);
    if (own.some((ack) => ack.via === "ui")) continue;
    if (own.length === 0 && (near.length > 0 || (ends.get(key) ?? []).some((at) => at >= first.at && at < first.at + REACH_LIMIT))) continue;
    const count = counts.get(first.person) ?? { phone: { successes: 0, trials: 0 }, answer: { successes: 0, trials: 0 } };
    counts.set(first.person, count);
    count.phone.trials += 1;
    if (own.length === 0) continue;
    count.phone.successes += 1;
    count.answer.trials += 1;
    if (own.some((ack) => ack.at <= first.at + REACH_LIMIT)) count.answer.successes += 1;
  }
  return [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([person, count]) => ({ person, ...count }));
}

const LIFE_SAFETY = "life-safety";

/**
 * This function gives the fact of one event of the log, or `undefined` for an event that is not a life-safety fact. The
 * input is the parsed body. For an event of another copy, it is the inner event.
 */
export function reachFactOf(event: unknown): ReachFact | undefined {
  if (!isRecord(event)) return undefined;
  const [kind, value] =
    event["type"] === "delivery" ? (["send", event["delivery"]] as const) : event["type"] === "acknowledgment" ? (["ack", event["acknowledgment"]] as const) : event["type"] === "escalation-end" ? (["end", event["end"]] as const) : ([undefined, undefined] as const);
  if (kind === undefined || !isRecord(value)) return undefined;
  const { incident, person, at, level, via } = value;
  if (typeof incident !== "string" || typeof person !== "string" || typeof at !== "number" || !Number.isFinite(at)) return undefined;
  // The end of an episode has no level: it ends each level of the person.
  if (kind !== "end" && level !== LIFE_SAFETY) return undefined;
  return { kind, incident, person, at, ...(typeof via === "string" ? { via } : {}) };
}

/** This statement reads the events of the reach. For an event of another copy, it gives the inner event. */
const REACH_EVENTS = `
SELECT body FROM events WHERE type IN ('delivery', 'acknowledgment', 'escalation-end', 'checkin')
UNION ALL
SELECT json_extract(body, '$.event') AS body FROM events
WHERE type = 'import' AND json_extract(body, '$.event.type') IN ('delivery', 'acknowledgment', 'escalation-end', 'checkin')`;

/** This function reads the facts of the reach from a copy of a log. It opens the file to read only, and it reads one row at a time. */
export function readReachFacts(path: string): ReachFacts {
  const facts: ReachFact[] = [];
  const checkIns = new Set<string>();
  const db = openDatabase(path, { readOnly: true });
  try {
    for (const row of db.prepare(REACH_EVENTS).iterate()) {
      const event: unknown = JSON.parse(String(row["body"]));
      if (isRecord(event) && event["type"] === "checkin") {
        const { checkIn, time } = event;
        if (typeof checkIn === "string" && typeof time === "number") checkIns.add(checkInAnchor({ checkIn, at: time, kind: "cycle" }));
        continue;
      }
      const fact = reachFactOf(event);
      if (fact !== undefined) facts.push(fact);
    }
  } finally {
    db.close();
  }
  return { facts, checkIns };
}
