/**
 * This module holds the answers of a person to the question if an incident touched them. It has the decision on one answer, and
 * the read of the answers from the log. The decision reads the state only, and it has no clock.
 *
 * - The log keeps an answer only when it measures one default weight of the person (`answerNode`).
 * - The answers stay in the log of their copy. The exchange does not share them.
 * - The configuration does not change in a process. Thus an answer counts from the next start of the instance.
 */
import { answerNode, DEFAULT_LINK_POLICY, incidents, linkRule, type AnswerRefusal, type AssessPolicy, type Instant, type LinkPolicy, type PersonId, type PersonWatch, type ReportId, type TouchAnswer, type WatchedPlace } from "@mark1russell7/alerts";
import { envelope, frameTag, type RuntimeEvent, type TouchedEvent } from "./events.ts";
import type { RuntimeState } from "./state.ts";

/** One answer: the person, a report of the incident, and the answer. */
export interface TouchInput {
  readonly person: string;
  readonly incident: string;
  readonly touched: boolean;
}

/**
 * The result of one answer.
 *
 * - `counted`: the log has the answer.
 * - `unknown`: the copy has no such person or no such incident.
 * - Each other result is an `AnswerRefusal`: the answer measures no default weight.
 */
export type TouchOutcome = "counted" | "unknown" | AnswerRefusal;

/** The decision on one answer. Only the outcome `counted` has an event to write. */
export type TouchDecision = { readonly outcome: "counted"; readonly event: TouchedEvent } | { readonly outcome: Exclude<TouchOutcome, "counted"> };

/** The parts of the configuration that the decision reads. */
export interface TouchContext {
  readonly watches: readonly PersonWatch[];
  readonly places: readonly WatchedPlace[];
  readonly assess?: AssessPolicy;
  readonly link?: LinkPolicy;
}

/** This function gives the decision on one answer at the time `at`. An incident that ended also takes an answer, until the state drops it. */
export function touchAnswerOf(state: Pick<RuntimeState, "merge" | "steps">, input: TouchInput, context: TouchContext, at: Instant): TouchDecision {
  const watch = context.watches.find(({ person }) => person === input.person);
  const incident = watch === undefined ? undefined : incidents(state.merge, at, { link: linkRule(context.link ?? DEFAULT_LINK_POLICY) }).find(({ reports }) => reports.includes(input.incident as ReportId));
  if (watch === undefined || incident === undefined) return { outcome: "unknown" };
  const measured = answerNode(incident, watch, context.places, context.assess, at);
  if ("refusal" in measured) return { outcome: measured.refusal };
  // The anchor is the same for each report of the incident. Thus a second answer on an other report replaces the first one.
  const answer: TouchAnswer = { person: input.person as PersonId, incident: incident.anchor, node: measured.node, touched: input.touched, at };
  const id = `touched:${answer.person}:${answer.incident}:${answer.touched ? "yes" : "no"}:${String(at)}${frameTag(state.steps.length)}`;
  return { outcome: "counted", event: { ...envelope("touched", id, at), answer } };
}

/** This function gives the answers of a log in the order of the log. A log with no answer costs no read of its events. */
export function touchAnswers(log: { counts(): ReadonlyMap<string, number>; read(types: readonly RuntimeEvent["type"][]): Iterable<RuntimeEvent> }): readonly TouchAnswer[] {
  if ((log.counts().get("touched") ?? 0) === 0) return [];
  return Array.from(log.read(["touched"])).flatMap((event) => (event.type === "touched" ? [event.answer] : []));
}
