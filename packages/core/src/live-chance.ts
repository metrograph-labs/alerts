import { err, ok, type Result } from "@mark1russell7/optional";
import { isRecord } from "@mark1russell7/optional/read";
import { linesAt, matchPlaces } from "./assess.ts";
import type { Area, Certainty, Incident, Instant, PlaceId, ReportId, WatchedPlace } from "./contracts.ts";
import { isShape, shapeAreaKm2, shapeDistanceKm } from "./shapes.ts";

/**
 * The band of the chance of each CAP certainty: the chance that the event occurs in the area of the alert.
 * The source is the `certainty` element of OASIS Common Alerting Protocol 1.2 (2010):
 *
 * - `observed`: "determined to have occurred or to be ongoing", thus 1.
 * - `likely`: "p > ~50%", thus 0.5 to 1.
 * - `possible`: "p <= ~50%", thus 0 to 0.5.
 * - `unlikely`: "not expected to occur (p ~ 0)". The high end 0.05 is an assumption for "~ 0".
 * - `unknown`: no band. The query gives no chance for it.
 */
export const CERTAINTY_CHANCE: Readonly<Record<Certainty, readonly [low: number, high: number] | undefined>> = {
  observed: [1, 1],
  likely: [0.5, 1],
  possible: [0, 0.5],
  unlikely: [0, 0.05],
  unknown: undefined,
};

/** The milliseconds of one day. */
const DAY_MS = 86_400_000;

/**
 * The live chance of one case at one place from one open incident. The case is the kind code of the incident, with
 * the taxonomy of `@mark1russell7/stack-hazards`. A query of the risk in a window takes it as a live chance.
 */
export interface IncidentChance {
  /** The kind code of the incident, for example `met.winter.storm`. */
  readonly case: string;
  readonly place: PlaceId;
  /** The low end of the chance, from `CERTAINTY_CHANCE`. */
  readonly low: number;
  /** The high end of the chance, from `CERTAINTY_CHANCE`. */
  readonly high: number;
  /** The anchor of the incident. */
  readonly source: ReportId;
  readonly certainty: Certainty;
  /**
   * The area in square kilometres of the smallest shape of the incident that reaches the place (in its buffer). The band
   * is the chance of the event in the area of the incident. A query of the risk scales it by the share of this area that
   * one event reaches (`riskNow` of stack-endurance 0.8.41). It is absent for a place with no position, or a match by
   * codes only. Since 0.9.1.
   */
  readonly areaKm2?: number;
}

/** An open incident at a place with the certainty `unknown`. It gives no chance, and a view shows it as no read. */
export interface UnreadChance {
  readonly case: string;
  readonly place: PlaceId;
  readonly source: ReportId;
}

/** The live chances of the cases at the places, and the incidents with no band. */
export interface LiveChances {
  readonly chances: readonly IncidentChance[];
  readonly unread: readonly UnreadChance[];
}

/** The options of `liveChances`: the start of the window and its length in days. */
export interface LiveChanceOptions {
  readonly at: Instant;
  /** The length of the window in days, more than 0. */
  readonly days: number;
}

/**
 * This function gives the live chance of each case at each place from the open incidents. A query of the risk in a
 * window from `at` takes these chances (for example `riskNow` of `@mark1russell7/stack-endurance`).
 *
 * - An incident counts when its status is `actual` and it is live.
 * - Its onset is in the window or before it, and it does not expire before `at`.
 * - The places of an incident come from `matchPlaces`. With lines, the lines that hold the place give the kind and the certainty (`linesAt`).
 * - The band of the chance comes from the certainty (`CERTAINTY_CHANCE`).
 * - The band is the chance that the event occurs in the area of the incident. It does not scale the band by the share of the area that the event reaches.
 * - `areaKm2` is the area of the smallest shape that reaches the place. A query of the risk scales the band with it. The smallest shape gives the largest share, so the scale is on the high side.
 * - For one incident, one case and one place, the result keeps the line with the highest band.
 * - The certainty `unknown` gives no chance: the incident is in `unread`.
 *
 * @param incidents - The incidents
 * @param places - The watched places
 * @param options - The start and the length of the window
 * @throws RangeError when the window is not a finite number of days more than 0
 */
export function liveChances(incidents: readonly Incident[], places: readonly WatchedPlace[], options: LiveChanceOptions): LiveChances {
  if (!(Number.isFinite(options.days) && options.days > 0)) throw new RangeError(`The window ${String(options.days)} is not a finite number of days more than 0.`);
  const end = options.at + options.days * DAY_MS;
  const chances: IncidentChance[] = [];
  const unread: UnreadChance[] = [];
  for (const incident of incidents) {
    if (incident.status !== "actual" || !incident.live) continue;
    if (incident.onset !== undefined && incident.onset > end) continue;
    if (incident.expires !== undefined && incident.expires < options.at) continue;
    for (const match of matchPlaces(incident, places)) {
      const place = places.find((item) => item.id === match.place);
      if (place === undefined) continue;
      const holding = linesAt(incident, place);
      const values = holding.length === 0 ? [{ kind: incident.kind, certainty: incident.certainty }] : holding;
      const areaKm2 = smallestAreaAt(holding.length === 0 ? incident.areas : holding.flatMap((item) => item.areas), place);
      const best = new Map<string, IncidentChance>();
      for (const value of values) {
        const band = CERTAINTY_CHANCE[value.certainty];
        if (band === undefined) {
          if (!unread.some((item) => item.case === value.kind.code && item.place === place.id && item.source === incident.anchor)) {
            unread.push({ case: value.kind.code, place: place.id, source: incident.anchor });
          }
          continue;
        }
        const found = best.get(value.kind.code);
        if (found === undefined || band[1] > found.high || (band[1] === found.high && band[0] > found.low)) {
          best.set(value.kind.code, { case: value.kind.code, place: place.id, low: band[0], high: band[1], source: incident.anchor, certainty: value.certainty, ...(areaKm2 === undefined ? {} : { areaKm2 }) });
        }
      }
      chances.push(...best.values());
    }
  }
  // A case with a band at one place is read, so an unknown line of the same incident there is not a separate no read.
  const read = (item: UnreadChance): boolean => chances.some((chance) => chance.case === item.case && chance.place === item.place && chance.source === item.source);
  return { chances, unread: unread.filter((item) => !read(item)) };
}

/** This function gives the area of the smallest shape of the areas that reaches the place in its buffer, or `undefined`. */
function smallestAreaAt(areas: readonly Area[], place: WatchedPlace): number | undefined {
  const at = place.at;
  if (at === undefined) return undefined;
  let smallest: number | undefined;
  for (const area of areas) {
    if (!isShape(area)) continue;
    const distance = shapeDistanceKm(area, at);
    if (distance === undefined || distance > place.bufferKm) continue;
    const size = shapeAreaKm2(area);
    if (size !== undefined) smallest = Math.min(smallest ?? size, size);
  }
  return smallest;
}

/** The schema of the file of the live chances (`live-chances/1`). */
export const LIVE_CHANCES_SCHEMA = "live-chances/1";

/**
 * The file of the live chances: the result of `liveChances` with the window. The runtime writes it from a copy of its log,
 * and a query of the risk in a window reads it. It holds the ids of the places and the anchors of the incidents.
 * It holds the size of an area in square kilometres, but no shape and no text of a report.
 */
export interface LiveChancesFile extends LiveChances {
  readonly schema: typeof LIVE_CHANCES_SCHEMA;
  /** The start of the window, as an ISO time. */
  readonly at: string;
  /** The length of the window in days. */
  readonly days: number;
}

/**
 * This function gives the file of the live chances of the open incidents at the places (`liveChances`).
 *
 * @param incidents - The incidents
 * @param places - The watched places
 * @param options - The start and the length of the window
 * @throws RangeError when the window is not a finite number of days more than 0
 */
export function liveChancesFile(incidents: readonly Incident[], places: readonly WatchedPlace[], options: LiveChanceOptions): LiveChancesFile {
  return { schema: LIVE_CHANCES_SCHEMA, at: new Date(options.at).toISOString(), days: options.days, ...liveChances(incidents, places, options) };
}

/** The certainties of a band, in the order of `CERTAINTY_CHANCE`. */
const BANDED = new Set<string>(Object.entries(CERTAINTY_CHANCE).flatMap(([certainty, band]) => (band === undefined ? [] : [certainty])));

/**
 * This function reads the file of the live chances. It checks the schema, the window, and the band and the certainty of
 * each chance. A problem names the field. It quotes no value of the file.
 *
 * @param value - The parsed JSON of the file
 */
export function parseLiveChances(value: unknown): Result<LiveChancesFile, readonly string[]> {
  if (!isRecord(value)) return err(["The file of the live chances is not an object."]);
  const problems: string[] = [];
  if (value["schema"] !== LIVE_CHANCES_SCHEMA) problems.push(`The field schema is not ${LIVE_CHANCES_SCHEMA}.`);
  const at = value["at"];
  if (typeof at !== "string" || Number.isNaN(Date.parse(at))) problems.push("The field at is not an ISO time.");
  const days = value["days"];
  if (typeof days !== "number" || !(Number.isFinite(days) && days > 0)) problems.push("The field days is not a finite number of days more than 0.");
  const text = (record: Readonly<Record<string, unknown>>, key: string): boolean => typeof record[key] === "string" && record[key] !== "";
  const list = (key: string, check: (record: Readonly<Record<string, unknown>>) => boolean): unknown[] => {
    const items = value[key];
    if (!Array.isArray(items)) {
      problems.push(`The field ${key} is not a list.`);
      return [];
    }
    items.forEach((item: unknown, index) => {
      if (!isRecord(item) || !text(item, "case") || !text(item, "place") || !text(item, "source") || !check(item)) problems.push(`The item ${String(index)} of ${key} is not valid.`);
    });
    return items;
  };
  const chances = list("chances", (item) => {
    const band = typeof item["certainty"] === "string" && BANDED.has(item["certainty"]) ? CERTAINTY_CHANCE[item["certainty"] as Certainty] : undefined;
    const area = item["areaKm2"];
    const areaGood = area === undefined || (typeof area === "number" && Number.isFinite(area) && area > 0);
    return band !== undefined && item["low"] === band[0] && item["high"] === band[1] && areaGood;
  });
  const unread = list("unread", () => true);
  if (problems.length > 0) return err(problems);
  return ok({ schema: LIVE_CHANCES_SCHEMA, at: at as string, days: days as number, chances: chances as IncidentChance[], unread: unread as UnreadChance[] });
}
