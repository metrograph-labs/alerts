/**
 * The view of the page of the public feed: the live incidents of the feed, with the color of the severity that the source gives.
 * The feed has no level of a person. Thus the page tells the severity, and it does not tell a level.
 *
 * The functions `publicIncidents` and `publicPayload` are pure calculations, so the tests examine them with no browser. The
 * map and the globe of the local page draw the payload.
 */

import {
  compareMapIncidents,
  compareRegionCodes,
  distinctShapes,
  MAP_FORMAT,
  regionCodeKey,
  type AssessedLevel,
  type Category,
  type FeedChange,
  type FeedIncident,
  type FeedReport,
  type Feeds,
  type MapIncident,
  type MapPayload,
  type MapShape,
  type RegionCode,
  type Severity,
} from "@mark1russell7/alerts";
import { h } from "@mark1russell7/site-pages/chrome";
import { statusChip } from "./draw.ts";
import { statusLook } from "./status.ts";

/** The look of one severity: its word, and the level whose color the maps give to it. */
export interface SeverityLook {
  readonly word: string;
  readonly color: AssessedLevel;
}

/** The look of each severity, from the highest. The color of a severity is a color of the maps, not a level of a person. */
export const SEVERITY_LOOKS: Readonly<Record<Severity, SeverityLook>> = {
  extreme: { word: "Extreme", color: "life-safety" },
  severe: { word: "Severe", color: "urgent" },
  moderate: { word: "Moderate", color: "notice" },
  minor: { word: "Minor", color: "digest" },
  unknown: { word: "No severity", color: "none" },
};

/** The word of each category of the reports. The type keeps the list complete. */
export const CATEGORY_WORDS: Readonly<Record<Category, string>> = {
  geo: "Earth",
  met: "Weather",
  safety: "Safety",
  security: "Security",
  rescue: "Rescue",
  fire: "Fire",
  health: "Health",
  env: "Environment",
  transport: "Transport",
  infra: "Infrastructure",
  cbrne: "Hazardous material",
  other: "Other",
  cyber: "Cyber",
  market: "Market",
  civic: "Civic",
  personal: "Personal",
  system: "System",
};

/** The largest number of incidents in the list. The map shows each incident with a shape. */
export const LIST_LIMIT = 100;

/** One live incident of the feed: its part of the map, and the facts of its newest report. */
export interface PublicIncident {
  readonly map: MapIncident;
  /** The newest report of the incident. An incident with no facts of a report has none. */
  readonly report?: FeedReport;
  /** The categories of each report of the incident, in the order of their words. */
  readonly categories: readonly Category[];
  /** The time of the first change of the incident. */
  readonly from: number;
  /** The count of the changes of the incident. */
  readonly changes: number;
}

const CATEGORY_ORDER = Object.keys(CATEGORY_WORDS) as readonly Category[];

/** This function gives the shapes of a change: its own shapes, and the shapes of its region codes. */
function shapesOf(change: FeedChange, regions: ReadonlyMap<string, readonly MapShape[]>): { readonly shapes: readonly MapShape[]; readonly missing: readonly RegionCode[] } {
  const found = change.codes.map((code) => ({ code, shapes: regions.get(regionCodeKey(code)) }));
  return {
    shapes: distinctShapes([...change.shapes, ...found.flatMap((one) => one.shapes ?? [])]),
    missing: [...change.unshaped, ...found.filter((one) => one.shapes === undefined).map((one) => one.code)],
  };
}

/** This function gives the newest report of an incident. Two reports of one time give the report of the last id. */
function newestReport(incident: FeedIncident, reports: ReadonlyMap<string, FeedReport>): FeedReport | undefined {
  let newest: FeedReport | undefined;
  for (const id of incident.reports) {
    const report = reports.get(id);
    if (report !== undefined && (newest === undefined || report.sent >= newest.sent)) newest = report;
  }
  return newest;
}

/** This function gives the live incidents of a feed, from the highest severity. An incident is live when its last change is live. */
export function publicIncidents(feeds: Feeds): PublicIncident[] {
  const regions = new Map(feeds.regions.map((region) => [regionCodeKey(region.code), region.shapes]));
  const reports = new Map<string, FeedReport>(feeds.reports.map((report) => [report.id, report]));
  const live = feeds.incidents.flatMap((incident): PublicIncident[] => {
    const change = incident.changes.at(-1);
    if (change?.live !== true) return [];
    const { shapes, missing } = shapesOf(change, regions);
    const report = newestReport(incident, reports);
    const own = new Set(incident.reports.flatMap((id) => reports.get(id)?.categories ?? []));
    return [
      {
        map: {
          anchor: incident.anchor,
          status: incident.status,
          kind: incident.kind,
          level: SEVERITY_LOOKS[change.severity].color,
          severity: change.severity,
          ...(change.onset === undefined ? {} : { onset: change.onset }),
          ...(change.expires === undefined ? {} : { expires: change.expires }),
          shapes,
          unshaped: missing,
          places: [],
        },
        ...(report === undefined ? {} : { report }),
        categories: CATEGORY_ORDER.filter((category) => own.has(category)),
        from: incident.changes[0]?.at ?? change.at,
        changes: incident.changes.length,
      },
    ];
  });
  return live.sort((a, b) => compareMapIncidents(a.map, b.map));
}

/** This function keeps the incidents of a category. The value `undefined` keeps each incident. */
export const ofCategory = (incidents: readonly PublicIncident[], category: Category | undefined): readonly PublicIncident[] =>
  category === undefined ? incidents : incidents.filter((incident) => incident.categories.includes(category));

/** This function gives the count of the incidents of each category that has an incident, in the order of the words. */
export function categoryCounts(incidents: readonly PublicIncident[]): readonly (readonly [Category, number])[] {
  return CATEGORY_ORDER.flatMap((category) => {
    const count = ofCategory(incidents, category).length;
    return count === 0 ? [] : [[category, count] as const];
  });
}

/** This function gives the payload of the maps for the incidents of the feed. The feed has no watched place and no basemap. */
export function publicPayload(at: number | null, incidents: readonly PublicIncident[]): MapPayload {
  const unshaped = new Map(incidents.flatMap((incident) => incident.map.unshaped).map((code) => [regionCodeKey(code), code]));
  return {
    format: MAP_FORMAT,
    at,
    view: { incidents: incidents.map((incident) => incident.map), places: [], unshaped: [...unshaped.values()].sort(compareRegionCodes) },
    basemap: [],
  };
}

/** This function gives the words of an incident of the feed: its kind and its severity, for example `Flood warning: Severe`. */
export function severityTitle(incident: Pick<MapIncident, "status" | "kind" | "severity">): string {
  const words = `${incident.kind.label}: ${SEVERITY_LOOKS[incident.severity].word}`;
  const look = statusLook(incident.status);
  return look === undefined ? words : `${look.word}. ${words}`;
}

/** This function gives the sentence of the page: the count of the live incidents, and how many of them the map cannot show. */
export function publicSentence(incidents: readonly PublicIncident[]): string {
  if (incidents.length === 0) return "The feed has no live incident.";
  const hidden = incidents.filter((incident) => incident.map.shapes.length === 0).length;
  const count = incidents.length === 1 ? "The feed has 1 live incident." : `The feed has ${String(incidents.length)} live incidents.`;
  return hidden === 0 ? count : `${count} Incidents with no shape for the map: ${String(hidden)}.`;
}

/** This function gives the facts of an incident for its card: the sender, the start, the end and the count of the changes. */
export function publicFacts(incident: PublicIncident, time: (at: number) => string): string {
  const { report, map, from, changes } = incident;
  const end = map.expires === undefined ? "No end time." : `Ends ${time(map.expires)}.`;
  return [report === undefined ? "" : `${report.sender}.`, `In the feed since ${time(from)}.`, end, changes === 1 ? "" : `${String(changes)} changes.`].filter((part) => part !== "").join(" ");
}

/**
 * This function gives the web address of a report for a link, or `undefined`. A source writes the address, so the page
 * makes a link only for `https:` and `http:`.
 */
export function webLink(web: string | undefined): string | undefined {
  if (web === undefined || !URL.canParse(web)) return undefined;
  const address = new URL(web);
  return address.protocol === "https:" || address.protocol === "http:" ? address.href : undefined;
}

/** This function draws the texts of the newest report of the selected incident. */
function drawReport(report: FeedReport): HTMLElement[] {
  const link = webLink(report.web);
  return [
    ...(report.areaText === undefined ? [] : [h("p", { class: "facts" }, report.areaText)]),
    ...(report.description === undefined ? [] : [h("p", { class: "report-text" }, report.description)]),
    ...(report.instruction === undefined ? [] : [h("p", { class: "report-text" }, report.instruction)]),
    ...(link === undefined ? [] : [h("p", {}, h("a", { href: link, target: "_blank", rel: "noopener noreferrer" }, "Open the page of the source"))]),
  ];
}

/**
 * This function draws the list of the incidents, from the highest severity. Its button selects an incident, and the
 * selected incident shows the texts of its newest report. The list has `LIST_LIMIT` incidents at most, and it tells how
 * many it leaves out. The selected incident is always in the list.
 */
export function drawPublicList(incidents: readonly PublicIncident[], selected: string | undefined, select: (anchor: string) => void, time: (at: number) => string): HTMLElement {
  const list = h("div", { class: "incidents" });
  if (incidents.length === 0) list.append(h("p", { class: "empty" }, "No live incident."));
  const shown = incidents.filter((incident, index) => index < LIST_LIMIT || incident.map.anchor === selected);
  for (const incident of shown) {
    const { map, report } = incident;
    const chosen = map.anchor === selected;
    const look = SEVERITY_LOOKS[map.severity];
    const pick = h("button", { type: "button", class: "pick", "aria-expanded": chosen ? "true" : "false", "data-anchor": map.anchor }, map.kind.label);
    pick.addEventListener("click", () => select(map.anchor));
    list.append(
      h(
        "article",
        { class: `incident-card feed-card${chosen ? " selected" : ""}` },
        h("header", {}, h("h4", {}, pick), statusChip(map.status), h("span", { class: `chip level-${look.color}` }, look.word)),
        report === undefined ? null : h("p", {}, report.headline),
        h("p", { class: "facts" }, publicFacts(incident, time)),
        ...(chosen && report !== undefined ? drawReport(report) : []),
      ),
    );
  }
  const left = incidents.length - shown.length;
  if (left > 0) list.append(h("p", { class: "hint" }, `The list shows ${String(shown.length)} incidents, and it leaves out ${String(left)}. Select a topic to get a shorter list.`));
  return list;
}
