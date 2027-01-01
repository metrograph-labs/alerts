// The calibration of the default weights of an interest graph from the answers of the person
// (`docs/RELEVANCE.md`, the section "The measured weights").
//
// An answer tells if one incident touched the person. An acknowledgment does not tell it: a person also acknowledges an
// alert that did not touch them. Thus only an answer changes a weight.

import { clopperPearson, proportionMean } from "@mark1russell7/rigor-statistics";
import { assess } from "./assess.ts";
import type { PersonInterests } from "./config.ts";
import type { AssessPolicy, EdgeOrigin, Estimate, Incident, Instant, InterestEdge, InterestGraph, NodeKey, PersonId, PersonWatch, ReportId, WatchedPlace } from "./contracts.ts";
import { defaultEdgeId, type InterestRow } from "./interest-defaults.ts";
import { DEFAULT_RELEVANCE_POLICY, graphForSize, relevance } from "./relevance.ts";
import { kindOfNode } from "./why.ts";

/** One answer of a person: this incident touched the person, or it did not. */
export interface TouchAnswer {
  readonly person: PersonId;
  /**
   * The reports of the incident at the time of the answer. Two answers with a common report are answers on one incident. The
   * anchor of an incident can change with a new report, thus the anchor alone does not find the earlier answer.
   */
  readonly reports: readonly ReportId[];
  /** The node at the start of the interest edge that the answer measures, from `answerNode`. */
  readonly node: NodeKey;
  readonly touched: boolean;
  readonly at: Instant;
}

/** The origins whose unknown weights the answers measure. Each other origin has a weight from the person or from data. */
export const ANSWERED_ORIGINS: readonly EdgeOrigin[] = ["work", "services", "base"];

/** The start of the source of each measured edge. The text after it is `<touched>/<answers>`, for example `answers:3/10`. */
export const ANSWERS_SOURCE = "answers:";

/** The level of the interval of a measured weight. */
export const ANSWERS_LEVEL = 0.95;

/**
 * The reason why an incident gives no answer:
 *
 * - `unreached`: the incident does not reach the person through the interest graph.
 * - `shared`: the incident reaches the person on more than one path, or on a path with more than one edge. Then the answer does
 *   not tell which edge touched the person.
 * - `set`: the person or data gave the weight of the edge. An answer does not change it.
 */
export type AnswerRefusal = "unreached" | "shared" | "set";

/** The edge that an answer on an incident measures, by its start node, or the reason of the refusal. */
export type AnswerNode = { readonly node: NodeKey } | { readonly refusal: AnswerRefusal };

const isUnknown = ({ low, high }: Estimate): boolean => low === 0 && high === 1;

// An edge with an unknown weight of a default layer.
const isOpen = (edge: InterestEdge): boolean => edge.on && edge.to === "person" && ANSWERED_ORIGINS.includes(edge.origin) && isUnknown(edge.weight);

// An edge that the answers measured before. More answers make its interval narrower.
const isMeasured = (edge: InterestEdge): boolean => edge.on && edge.to === "person" && edge.origin === "measured" && edge.source?.startsWith(ANSWERS_SOURCE) === true;

/**
 * This function gives the edge that an answer of the person on the incident measures. The incident must reach the person
 * only through that one edge. An incident that ended also gives its edge, because a person often knows the answer only then.
 */
export function answerNode(incident: Incident, person: PersonWatch, places: readonly WatchedPlace[], policy?: AssessPolicy, at?: Instant): AnswerNode {
  const { interests } = person;
  if (interests === undefined) return { refusal: "unreached" };
  const { reasons } = assess({ ...incident, live: true }, person, places, policy, at);
  const reach = reasons.find((reason) => reason.kind === "reach");
  if (reach === undefined || reach.reached.length === 0) return { refusal: "unreached" };
  // A watched subject and a part of the software stack reach the person with no edge of the graph.
  if (reasons.some((reason) => reason.kind === "subject" || reason.kind === "software")) return { refusal: "shared" };
  const entries = reach.reached.flatMap((node) => {
    const kind = kindOfNode(node);
    return kind === undefined ? [] : [{ node, kind, hit: { value: 1, low: 1, high: 1 } }];
  });
  // Two paths are sufficient to find a second way to the person.
  const rules = { ...(policy?.relevance ?? DEFAULT_RELEVANCE_POLICY), topPaths: 2 };
  const found = relevance({ kind: incident.kind.code, entries, at: at ?? Number.POSITIVE_INFINITY, mandatory: false }, graphForSize(interests, incident.severity), rules);
  const [path, second] = found.paths;
  if (path === undefined) return { refusal: "unreached" };
  if (second !== undefined || path.edges.length !== 1 || found.bound !== undefined) return { refusal: "shared" };
  const edge = interests.edges.find(({ id }) => id === path.edges[0]);
  if (edge === undefined || !(isOpen(edge) || isMeasured(edge))) return { refusal: "set" };
  return { node: edge.from };
}

/**
 * This function gives the weight of an edge after `answers` answers, of which `touched` say that the incident touched the
 * person. The interval is the exact interval of Clopper and Pearson. The value is the posterior mean from a uniform prior.
 * With no answer, the weight is `UNKNOWN_WEIGHT`. The high end is more than 0 for each count, thus no count stops an alert.
 */
export function answeredWeight(touched: number, answers: number): Estimate {
  const { low, high } = clopperPearson(touched, answers, ANSWERS_LEVEL);
  return { value: proportionMean(touched, answers, "laplace"), low, high };
}

// The last answer of the person on each incident. An earlier answer with a report of a later answer is on the same incident.
function lastAnswers(person: PersonId, answers: readonly TouchAnswer[]): readonly TouchAnswer[] {
  const seen = new Set<ReportId>();
  return answers
    .filter((answer) => answer.person === person)
    .reverse()
    .filter(({ reports }) => {
      const first = !reports.some((report) => seen.has(report));
      for (const report of reports) seen.add(report);
      return first;
    });
}

/**
 * This function gives the measured edges, by the id of their default edge. A default edge with an unknown weight and an answer
 * has one. A measured edge keeps the pair, the kind and the size test of the default. Its source is the count of the
 * answers, and its date is the day of the last one. The order of two answers on different incidents has no effect.
 */
export function measuredEdges(graph: InterestGraph, answers: readonly TouchAnswer[]): ReadonlyMap<string, InterestEdge> {
  const byNode = Map.groupBy(lastAnswers(graph.person, answers), ({ node }) => node);
  const ids = new Set(graph.edges.map(({ id }) => id));
  const found = new Map<string, InterestEdge>();
  for (const edge of graph.edges) {
    const own = byNode.get(edge.from);
    const id = defaultEdgeId("measured", edge.from, "person");
    if (own === undefined || !isOpen(edge) || ids.has(id)) continue;
    // Two default edges at one pair are two routes, and one answer does not tell which one. The first edge gets the count.
    ids.add(id);
    const touched = own.filter((answer) => answer.touched).length;
    const date = new Date(Math.max(...own.map(({ at }) => at))).toISOString().slice(0, 10);
    found.set(edge.id, { ...edge, id, weight: answeredWeight(touched, own.length), origin: "measured", source: `${ANSWERS_SOURCE}${String(touched)}/${String(own.length)}`, date });
  }
  return found;
}

/** This function gives the watch of a person with the measured weights of the answers. With no answer of the person, it gives the same watch. */
export function answeredWatch(watch: PersonWatch, answers: readonly TouchAnswer[]): PersonWatch {
  const graph = watch.interests;
  if (graph === undefined) return watch;
  const measured = measuredEdges(graph, answers);
  if (measured.size === 0) return watch;
  return { ...watch, interests: { ...graph, edges: graph.edges.map((edge) => measured.get(edge.id) ?? edge) } };
}

/**
 * This function gives the interests of a person with the measured weights of the answers. Each measured edge is a row. The row of
 * its default stays, with the id of the measured edge as its replacement.
 */
export function answeredInterests(joined: PersonInterests, answers: readonly TouchAnswer[]): PersonInterests {
  const graph = joined.watch.interests;
  const measured = graph === undefined ? undefined : measuredEdges(graph, answers);
  if (measured === undefined || measured.size === 0) return joined;
  const rows = joined.rows.flatMap((row): InterestRow[] => {
    const by = measured.get(row.edge.id);
    if (by !== undefined) return [{ edge: by }, { edge: row.edge, replacedBy: by.id }];
    const next = row.replacedBy === undefined ? undefined : measured.get(row.replacedBy);
    return [next === undefined ? row : { edge: row.edge, replacedBy: next.id }];
  });
  return { ...joined, watch: answeredWatch(joined.watch, answers), rows };
}
