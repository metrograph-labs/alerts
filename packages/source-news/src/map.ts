/**
 * The map function of the news source. The fetch already used the ladder of the news reader, so each observation holds
 * a news item and its reading. The map reads the body and sends no request to a model. It is pure and sync.
 *
 * Each reading with a point gives one report in a circle at the point. The kind is the kind of the reading. A reading
 * with a probability below `LIKELY_FROM` gives the certainty `possible`, and a higher reading gives `likely`. A news
 * report is not `observed` at any time. A reading with no point gives no report and the problem "no place".
 *
 * A point from the geocoder of the fetch adds the credit and the license of OpenStreetMap to the parameters of the report.
 *
 * The news reports an event after it happens, so the urgency of each report is `past`. In an incident with an official
 * warning, the merge keeps the higher urgency of the warning.
 */

import { categoryOf, hasKind, kindLabel, knownKind, reportId, type Area, type Certainty, type MapProblem, type MapResult, type Observation, type Position, type Report, type SourceId } from "@mark1russell7/alerts";
import { DEFAULT_TERMS } from "@mark1russell7/alerts-news-reader";
import { err, ok, type Result } from "@mark1russell7/optional";
import { decodeArray, decodeFields, decodeNumber, decodeOptional, decodeText, isRecord, pathText, type Decoded } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";
import { compareCodeUnits } from "@mark1russell7/text/order";

/** The id of this source. */
export const SOURCE_ID = "news" as SourceId;

/** The id of the origin of the reports: the news media. */
export const NEWS_ORIGIN = "news-media";

/** The kind codes of this source: the kinds of the default term table of the news reader, in code unit order. */
export const NEWS_KINDS: readonly string[] = Object.keys(DEFAULT_TERMS).sort(compareCodeUnits);

/** The sender of each report. */
export const NEWS_SENDER = "News articles from the GDELT Project, read by machine";

/** The citation that the terms of GDELT ask for, with the link to the site. */
export const NEWS_CREDIT = "The GDELT Project, https://www.gdeltproject.org/";

/** The terms of use of GDELT: free use and redistribution, with a citation and a link. */
export const NEWS_TERMS_URL = "https://www.gdeltproject.org/about.html#termsofuse";

/** The credit that the license of the data of OpenStreetMap asks for, with the link to its copyright page. The geocoder gives this data. */
export const OSM_CREDIT = "© OpenStreetMap contributors, https://www.openstreetmap.org/copyright";

/** The license of the data of OpenStreetMap: the Open Database License (ODbL). */
export const OSM_LICENSE_URL = "https://opendatacommons.org/licenses/odbl/";

/**
 * The radius of the circle of a report, in kilometers. The reader gives the point of a named place, for example a
 * city, not the point of the event. A circle of 25 km holds the core of most cities.
 */
export const NEWS_RADIUS_KM = 25;

/** The smallest probability of the certainty `likely`. A lower probability gives `possible`. */
export const LIKELY_FROM = 0.5;

/** The time from the publication of an article to the end of its report: one day. */
export const REPORT_LIFE_MS = 86_400_000;

/** This function gives the certainty of a probability: `possible` below `LIKELY_FROM`, else `likely`. */
export function certaintyOf(probability: number): Certainty {
  return probability < LIKELY_FROM ? "possible" : "likely";
}

/** This function gives the area of a report at a point: a circle of `NEWS_RADIUS_KM` around the point. */
export function newsAreas(point: Position): Area[] {
  return [{ type: "circle", center: [point[0], point[1]], radiusKm: NEWS_RADIUS_KM }];
}

const decodeItem = decodeFields({ id: decodeText, title: decodeText, url: decodeText, published: decodeNumber, feed: decodeText });

const decodeReading = decodeFields({
  kind: decodeText,
  place: decodeOptional(decodeText),
  point: decodeOptional(decodeArray(decodeNumber)),
  probability: decodeNumber,
  decider: decodeText,
  reason: decodeOptional(decodeText),
});

const decodeLocated = decodeFields({ by: decodeText, name: decodeOptional(decodeText) });

const decodeBody = decodeFields({ item: decodeItem, reading: decodeReading, located: decodeOptional(decodeLocated) });

/** The fields of a body that the map reads. */
type Body = Decoded<typeof decodeBody>;

/** This function reads the body of an observation, or gives the problem of the first bad field. */
function readBody(text: string): Result<Body | "head", MapProblem> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return err({ path: "", message: "the body is not JSON", fatal: true });
  }
  // The head of a fetch tells the count of the articles for the canary. It gives no report.
  if (isRecord(value) && typeof value["head"] === "string") return ok("head");
  const decoded = decodeBody(value);
  if (decoded.tag === "err") return err({ path: pathText(decoded.error.path), message: `the body is not one read news article: expected ${decoded.error.expected}, found ${decoded.error.found}`, fatal: true });
  return ok(decoded.value);
}

/** This function maps one observation. It does not throw. A body that it does not understand gives a fatal problem. */
export function mapObservation(observation: Observation): MapResult {
  try {
    return mapOrThrow(observation);
  } catch (error) {
    return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
  }
}

/** This function maps one observation, and can throw. `mapObservation` catches each error. */
function mapOrThrow(observation: Observation): MapResult {
  const read = readBody(observation.body);
  if (read.tag === "err") return { reports: [], problems: [read.error] };
  if (read.value === "head") return { reports: [], problems: [] };
  const { item, reading, located } = read.value;
  const problems: MapProblem[] = [];
  if (!knownKind(reading.kind) || !hasKind(NEWS_KINDS, reading.kind)) problems.push({ path: "reading.kind", message: `the kind ${JSON.stringify(reading.kind)} is not a kind of this source`, fatal: true });
  if (reading.probability < 0 || reading.probability > 1) problems.push({ path: "reading.probability", message: "the probability is not from 0 to 1", fatal: true });
  if (!Number.isFinite(item.published) || item.published <= 0) problems.push({ path: "item.published", message: "the item has no time of publication", fatal: true });
  if (problems.length > 0) return { reports: [], problems };
  const point = reading.point;
  if (point === undefined) return { reports: [], problems: [{ path: "reading.point", message: "no place: the reading has no point", fatal: false }] };
  const [lon, lat] = point;
  if (point.length !== 2 || lon === undefined || lat === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return { reports: [], problems: [{ path: "reading.point", message: "the point is not a valid longitude and latitude", fatal: true }] };
  }

  const sent = item.published;
  const label = kindLabel(reading.kind);
  const percent = Math.round(reading.probability * 100);
  const description = [
    `A machine read this news article. It gave the probability ${percent} percent that the article reports a real event of this kind now.`,
    "It is not a confirmed report.",
    `Title: ${item.title}`,
    reading.reason === undefined ? "" : `Reason: ${reading.reason}`,
  ]
    .filter((part) => part !== "")
    .join(" ");
  const geocoded = located?.by === "geocoder";
  const report: Report = {
    id: reportId({ source: SOURCE_ID, key: item.id, sent }),
    source: SOURCE_ID,
    origin: NEWS_ORIGIN,
    key: item.id,
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: reading.kind, label },
    categories: [categoryOf(reading.kind)],
    severity: "unknown",
    urgency: "past",
    certainty: certaintyOf(reading.probability),
    response: ["monitor"],
    sent,
    received: observation.fetched,
    effective: sent,
    expires: sent + REPORT_LIFE_MS,
    areas: newsAreas([lon, lat]),
    about: [],
    sender: NEWS_SENDER,
    headline: reading.place === undefined ? label : `${label} in ${reading.place}`,
    description,
    ...(/^https?:\/\//.test(item.url) ? { web: item.url } : {}),
    observation: observation.id,
    parameters: {
      probability: [String(reading.probability)],
      decider: [reading.decider],
      feed: [item.feed],
      credit: geocoded ? [NEWS_CREDIT, OSM_CREDIT] : [NEWS_CREDIT],
      terms: geocoded ? [NEWS_TERMS_URL, OSM_LICENSE_URL] : [NEWS_TERMS_URL],
      ...(located === undefined ? {} : { located: [located.by] }),
      ...(geocoded && located.name !== undefined ? { "place-found": [located.name] } : {}),
    },
  };
  return { reports: [report], problems: [] };
}
