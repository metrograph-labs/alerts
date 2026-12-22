/**
 * The views of the atlas: the public incidents, the calculation of one priority, the setup as a graph and the risk of the present.
 *
 * The atlas shows no person and no place. The runtime gives the labels of the places to the loopback address. These
 * functions remove them, and they keep only the counts. The data functions are pure. The draw functions make the
 * elements from that data.
 */

import {
  CERTAINTY_CHANCE,
  DEFAULT_ASSESS_POLICY,
  kindLabel,
  regionCodeKey,
  tableLevel,
  type AssessedLevel,
  type Certainty,
  type FeedChange,
  type FeedIncident,
  type FeedReport,
  type Feeds,
  type HealthPayload,
  type InterestsPayload,
  type MapIncident,
  type MapPayload,
  type Severity,
  type Urgency,
} from "@mark1russell7/alerts";
import { h } from "@mark1russell7/site-pages/chrome";
import { countOf } from "@mark1russell7/text/english";
import { compareCodeUnits } from "@mark1russell7/text/order";
import { LEVEL_WORDS, levelChip, s, toneChip } from "./draw.ts";
import type { Tone } from "./health-look.ts";
import { needsAttention, type Verdict } from "./health-view.ts";
import { shadowText } from "./score-view.ts";

/**
 * This function gives the map of the atlas: each live incident of the feed, with no place and no region of a watched
 * state. The feed has no private report and no report of the system, so an incident that is not in it goes. The
 * incident keeps its level.
 */
export function publicMap(payload: MapPayload, feeds: Feeds): MapPayload {
  const known = new Set(feeds.incidents.map((incident) => incident.anchor));
  const incidents = payload.view.incidents.filter((incident) => known.has(incident.anchor)).map((incident): MapIncident => ({ ...incident, places: [] }));
  const codes = new Map(incidents.flatMap((incident) => incident.unshaped.map((code) => [regionCodeKey(code), code] as const)));
  return { format: payload.format, at: payload.at, basemap: [], view: { incidents, places: [], unshaped: [...codes.values()] } };
}

/** This function gives the words of an incident of the atlas: its severity and its end. The atlas names no place, thus the words tell none. */
export function atlasFacts(incident: Pick<MapIncident, "severity" | "expires">, time: (at: number) => string): string {
  return `Severity ${incident.severity}. ${incident.expires === undefined ? "No end time." : `Ends ${time(incident.expires)}.`}`;
}

/** One step of the calculation of a priority. */
export interface PriorityStep {
  readonly title: string;
  readonly text: string;
  /** The level that the step gives, when it gives one. */
  readonly level?: AssessedLevel;
}

const SEVERITIES: readonly Severity[] = ["unknown", "minor", "moderate", "severe", "extreme"];
const URGENCIES: readonly Urgency[] = ["unknown", "past", "future", "expected", "immediate"];

/** This function gives the highest value of a list in the order of `order`, or the first value of the order for an empty list. */
const highest = <T>(order: readonly T[], values: readonly T[]): T => values.reduce((best, value) => (order.indexOf(value) > order.indexOf(best) ? value : best), order[0]!);

/** This function gives the reports of an incident of the feed, from the oldest. */
function reportsOf(incident: FeedIncident, feeds: Feeds): FeedReport[] {
  const ids = new Set(incident.reports);
  return feeds.reports.filter((report) => ids.has(report.id)).sort((a, b) => a.sent - b.sent || compareCodeUnits(a.id, b.id));
}

/**
 * This function gives the calculation of the priority of one live incident, step by step. The steps are the reports, the
 * merge, the facts, the standard table, the level of this copy and the shadow score. The configuration of a copy can change the
 * table, and the rules of a person can lower a level. Thus the last level can be different from the level of the table.
 */
export function prioritySteps(shown: MapIncident, feeds: Feeds, at: number): PriorityStep[] {
  const incident = feeds.incidents.find((one) => one.anchor === shown.anchor);
  if (incident === undefined) return [];
  const reports = reportsOf(incident, feeds);
  const sources = [...new Set(reports.map((report) => report.source))].sort(compareCodeUnits);
  // A cancel and an old message do not tell the urgency of the present. The newest message of each source does.
  const newest = sources.map((source) => reports.findLast((report) => report.source === source)!);
  const severity = highest(SEVERITIES, [shown.severity]);
  const urgency = highest(URGENCIES, newest.map((report) => report.urgency));
  const certainty = incident.changes.at(-1)?.certainty ?? "unknown";
  const table = tableLevel(DEFAULT_ASSESS_POLICY, { kind: shown.kind, severity, urgency, ...(shown.onset === undefined ? {} : { onset: shown.onset }) }, at);
  const same = table.level === shown.level;
  return [
    { title: "The reports", text: `${countOf(reports.length, "report")} from ${countOf(sources.length, "source")}: ${sources.join(", ")}.` },
    { title: "The merge", text: reports.length === 1 ? "The incident has one report." : "The reports have the same keys or name one another. Thus they are one incident, and it gives one alert." },
    { title: "The facts", text: `Severity ${severity}, urgency ${urgency}, certainty ${certainty}.` },
    { title: "The standard table", text: `The severity gives ${LEVEL_WORDS[table.bySeverity]}, and the urgency gives ${LEVEL_WORDS[table.byUrgency]}. The lower level counts.`, level: table.level },
    {
      title: "The level of this copy",
      text:
        shown.level === "none"
          ? "The incident reaches no person of this copy, so it sends no message."
          : same
            ? "The rules of the copy keep the level of the table."
            : "The table of the copy, or a rule of a person, gives a different level.",
      level: shown.level,
    },
    ...(shown.shadow === undefined ? [] : [{ title: "The shadow score", text: shadowText(shown.shadow) }]),
  ];
}

/** The part of the setup that a node of the graph is. */
export type SetupPart = "sources" | "kinds" | "copies" | "places" | "channels" | "people";

/** One node of the graph of the setup: the count of one kind of part. */
export interface SetupNode {
  readonly part: SetupPart;
  /** The count, or `undefined` when the runtime does not give it. */
  readonly count: number | undefined;
  readonly name: string;
  /** The words below the name, for example `2 need attention`. */
  readonly note: string;
}

/** The graph of the setup. It has counts and kinds only: no name of a person, a place, a channel or a copy. */
export interface SetupGraph {
  readonly nodes: readonly SetupNode[];
  /** The edges, as pairs of parts, with the words of the edge. */
  readonly edges: readonly { readonly from: SetupPart; readonly to: SetupPart; readonly text: string }[];
}

/** This function gives the graph of the setup from the reads of the page. A part with no read has no count. */
export function setupGraph(map: MapPayload | undefined, health: HealthPayload | undefined, interests: InterestsPayload | undefined): SetupGraph {
  const down = health?.sources.filter((source) => needsAttention({ state: source.state, late: false })).length ?? 0;
  const kinds = health === undefined ? undefined : new Set(health.coverage.map((entry) => entry.kind)).size;
  const short = health === undefined ? 0 : new Set(health.coverage.filter((entry) => entry.independent < entry.required).map((entry) => entry.kind)).size;
  const channels = health === undefined ? undefined : [...new Map(health.channels.map((channel) => [channel.channel, channel])).values()];
  const stopped = channels?.filter((channel) => channel.down).length ?? 0;
  const routes = interests?.people.reduce((sum, person) => sum + person.rows.filter((row) => row.replacedBy === undefined).length, 0);
  const graphs = interests?.people.filter((person) => person.routing === "graph").length ?? 0;
  const noteOf = (count: number, words: string): string => (count === 0 ? "" : `${String(count)} ${words}`);
  return {
    nodes: [
      { part: "sources", count: health?.sources.length, name: "Sources", note: noteOf(down, "down") },
      { part: "kinds", count: kinds, name: "Watched kinds", note: noteOf(short, "with a gap") },
      // The copy that answers is not in its own list of the other copies.
      { part: "copies", count: health === undefined ? undefined : health.copies.length + 1, name: "Copies", note: "" },
      { part: "places", count: map?.view.places.length, name: "Places", note: "" },
      { part: "channels", count: channels?.length, name: "Channels", note: noteOf(stopped, "down") },
      { part: "people", count: interests?.people.length, name: "People", note: noteOf(graphs, "with a graph") },
    ],
    edges: [
      { from: "sources", to: "kinds", text: "cover" },
      { from: "sources", to: "copies", text: "report to" },
      { from: "kinds", to: "places", text: "at" },
      { from: "copies", to: "channels", text: "send by" },
      { from: "places", to: "people", text: routes === undefined ? "reach" : countOf(routes, "route") },
      { from: "channels", to: "people", text: "reach" },
    ],
  };
}

/** The words of a node for a reader of the screen and for the list of the graph. */
export function setupText(node: SetupNode): string {
  return `${node.name}: ${node.count === undefined ? "no read" : String(node.count)}${node.note === "" ? "" : `, ${node.note}`}`;
}

/** The state of a row of the risk: a band, a band that the page holds back, or a kind with no band. */
export type RiskState = "band" | "held" | "unread";

/** One row of the risk: one kind of event with a live incident at a watched place. */
export interface RiskRow {
  readonly kind: string;
  readonly label: string;
  readonly state: RiskState;
  /** The band of the chance, for the state `band`. */
  readonly band?: readonly [low: number, high: number];
  readonly certainty: Certainty;
  readonly incidents: number;
}

/** The panel of the risk: one sentence, and the rows from the highest chance. */
export interface RiskPanel {
  readonly verdict: Verdict;
  readonly rows: readonly RiskRow[];
}

/** The first part of each kind whose alert area is much larger than the reach of one event. */
export const HELD_KINDS = "security.";

/** The words of a row that the page holds back. */
export const HELD_TEXT = "Held: the area of the alert is much larger than the reach of one event. Its chance is not the chance at a place.";

/**
 * This function gives the risk of the present. It is the chance of each kind of event in the areas of the live
 * incidents at a watched place. The chance is the band of the CAP certainty (`CERTAINTY_CHANCE`). For each kind, the highest band counts.
 *
 * A security report has a large circle around a point. Its band is not a chance at a place, thus the page holds it. A
 * certainty `unknown` gives no band. The rows tell no place.
 */
export function riskPanel(map: MapPayload, feeds: Feeds): RiskPanel {
  const changes = new Map<string, FeedChange | undefined>(feeds.incidents.map((incident) => [incident.anchor, incident.changes.at(-1)]));
  const rows = new Map<string, RiskRow>();
  for (const incident of map.view.incidents) {
    if (incident.status !== "actual" || incident.places.length === 0 || !changes.has(incident.anchor)) continue;
    const certainty = changes.get(incident.anchor)?.certainty ?? "unknown";
    const band = CERTAINTY_CHANCE[certainty];
    const kind = incident.kind.code;
    const old = rows.get(kind);
    const state: RiskState = kind.startsWith(HELD_KINDS) ? "held" : band === undefined ? "unread" : "band";
    const incidents = (old?.incidents ?? 0) + 1;
    const higher = old?.band === undefined || (band !== undefined && (band[1] > old.band[1] || (band[1] === old.band[1] && band[0] > old.band[0])));
    if (old !== undefined && !(higher && state === "band")) rows.set(kind, { ...old, incidents });
    else rows.set(kind, { kind, label: kindLabel(kind), state, certainty, incidents, ...(state === "band" && band !== undefined ? { band } : {}) });
  }
  const order = (row: RiskRow): number => (row.band === undefined ? (row.state === "held" ? -1 : -2) : row.band[0] + row.band[1]);
  const sorted = [...rows.values()].sort((a, b) => order(b) - order(a) || compareCodeUnits(a.kind, b.kind));
  const read = sorted.filter((row) => row.state === "band").length;
  const tone: Tone = read === 0 ? (sorted.length === 0 ? "good" : "quiet") : "warn";
  const text = sorted.length === 0 ? "No live incident is at a watched place." : `${countOf(sorted.length, "kind")} of event ${sorted.length === 1 ? "has" : "have"} a live incident at a watched place. ${String(read)} ${read === 1 ? "has" : "have"} a chance.`;
  return { verdict: { tone, text }, rows: sorted };
}

const percent = (value: number): string => `${String(Math.round(value * 100))} %`;

/** This function gives the words of the chance of a row. */
export function riskText(row: RiskRow): string {
  if (row.state === "held") return HELD_TEXT;
  if (row.band === undefined) return "The sources do not tell the certainty, so the row has no chance.";
  const [low, high] = row.band;
  return low === high ? `Certainty ${row.certainty}: ${percent(low)} in the area of the alert.` : `Certainty ${row.certainty}: ${percent(low)} to ${percent(high)} in the area of the alert.`;
}

/** This function draws the steps of the calculation as a numbered list. */
export function drawPriority(steps: readonly PriorityStep[]): HTMLElement {
  return h("ol", { class: "steps" }, ...steps.map((step) => h("li", {}, h("h3", {}, step.title), step.level === undefined ? null : levelChip(step.level), h("p", {}, step.text))));
}

/** The position of each node in the picture of the graph: the column and the row. */
const PLACES_OF: Readonly<Record<SetupPart, readonly [x: number, y: number]>> = { sources: [180, 40], kinds: [90, 140], copies: [270, 140], places: [90, 240], channels: [270, 240], people: [180, 340] };
/** Half of the width and of the height of a node of the picture. */
const NODE = { x: 72, y: 30 } as const;

/** This function draws the graph of the setup from the sources at the top to the people at the bottom. The reader of the screen gets one text with each count. */
export function drawSetup(graph: SetupGraph): SVGElement {
  const edges = graph.edges.map((edge) => {
    const [x1, y1] = PLACES_OF[edge.from];
    const [x2, y2] = PLACES_OF[edge.to];
    return s(
      "g",
      { class: "setup-edge" },
      s("line", { x1, y1: y1 + NODE.y, x2, y2: y2 - NODE.y }),
      s("text", { x: (x1 + x2) / 2, y: (y1 + y2) / 2 + 4 }, edge.text),
    );
  });
  const nodes = graph.nodes.map((node) => {
    const [x, y] = PLACES_OF[node.part];
    return s(
      "g",
      { class: `setup-node${node.count === undefined ? " unread" : ""}`, "data-part": node.part },
      s("rect", { x: x - NODE.x, y: y - NODE.y, width: 2 * NODE.x, height: 2 * NODE.y, rx: 8 }),
      s("text", { class: "setup-count", x, y: y - 4 }, node.count === undefined ? "?" : String(node.count)),
      s("text", { class: "setup-name", x, y: y + 12 }, node.name),
      s("text", { class: "setup-note", x, y: y + 24 }, node.note),
    );
  });
  return s("svg", { class: "setup", viewBox: "0 0 360 380", role: "img", "aria-label": `The setup. ${graph.nodes.map(setupText).join(". ")}.` }, ...edges, ...nodes);
}

/** This function draws the rows of the risk. A bar has the band from its low end to its high end. */
export function drawRisk(panel: RiskPanel): HTMLElement[] {
  if (panel.rows.length === 0) return [];
  const look: Readonly<Record<RiskState, readonly [Tone, string]>> = { band: ["warn", "Chance"], held: ["quiet", "Held"], unread: ["quiet", "No read"] };
  return [
    h(
      "ul",
      { class: "source-list", "aria-label": "The risk now by kind" },
      ...panel.rows.map((row) =>
        h(
          "li",
          { class: "source-row", "data-kind": row.kind },
          h("strong", { class: "source-name" }, row.label),
          h("span", { class: "source-state" }, toneChip(...look[row.state])),
          h("span", { class: "source-read" }, countOf(row.incidents, "live incident")),
          h("div", { class: "source-more" }, row.band === undefined ? null : drawBand(row.band), h("p", {}, riskText(row))),
        ),
      ),
    ),
  ];
}

function drawBand([low, high]: readonly [number, number]): SVGElement {
  // A band of one value is a thin mark, so it stays visible.
  const width = Math.max(2, 100 * (high - low));
  return s("svg", { class: "risk-bar", viewBox: "0 0 100 4", preserveAspectRatio: "none", "aria-hidden": "true" }, s("rect", { class: "risk-base", x: 0, y: 0, width: 100, height: 4 }), s("rect", { class: "risk-band", x: Math.min(98, 100 * low), y: 0, width, height: 4 }));
}
