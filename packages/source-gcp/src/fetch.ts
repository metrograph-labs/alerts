/**
 * The fetch function of the dashboards of Google. It reads the history of the incidents of one dashboard
 * (`/incidents.json`) through polite-crawler. The request holds no place and no query.
 *
 * The source is a snapshot. The file holds each incident of some months, and an incident that has ended has the field
 * `end`. Each fetch gives the incidents that have not ended. An incident that ends leaves the list. A new update gives a
 * new body, and the old body leaves the list.
 */

import { type FetchOutcome, type FetchSignal, type Instant, type Watch } from "@mark1russell7/alerts";
import { createDocumentReader, createRequester, parsedOr, type RequestLimits } from "@mark1russell7/alerts-fetch";
import { isRecord, readHttpTime, timeOf, type Fields } from "@mark1russell7/optional/read";
import { type Pace, type Transport } from "polite-crawler/api";

import { GCP_DASHBOARD, INCIDENTS_PATH, type GoogleDashboard } from "./feed.ts";
import { HISTORY_FIELDS, INCIDENT_FIELDS, isIncident, ITEM_FIELDS, UPDATE_FIELDS } from "./map.ts";

/** The longest time of one request when the source gives none, in milliseconds. */
export const INCIDENTS_TIMEOUT_MS = 30_000;

/** The options of the fetch function of the feed. */
export interface GcpFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The shortest time between two requests to the host, in milliseconds. The default is 1000. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is `INCIDENTS_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
  /** The dashboard. The default is the dashboard of Google Cloud (`GCP_DASHBOARD`). */
  readonly dashboard?: GoogleDashboard;
}

/** The input of the fetch function, as the contract gives it. */
export interface GcpFetchInput {
  readonly watch: Watch;
}

/** This function gives the fields of `value` that `order` names, in that order. */
function pick(value: Fields, order: readonly string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const field of order) if (value[field] !== undefined) picked[field] = value[field];
  return picked;
}

/** This function gives the listed values of a field, each with only the fields of `order`. */
function pickEach(value: unknown, order: readonly string[]): unknown {
  return Array.isArray(value) ? value.map((each) => (isRecord(each) ? pick(each, order) : each)) : value;
}

/**
 * This function gives the body of the observation of one incident: the JSON text of the fields of `INCIDENT_FIELDS`, in
 * that order. The most recent update keeps its text. Each earlier update keeps only its time and its status.
 */
export function incidentBody(incident: Fields): string {
  const body = pick(incident, INCIDENT_FIELDS);
  for (const field of ["affected_products", "currently_affected_locations", "previously_affected_locations"]) {
    if (body[field] !== undefined) body[field] = pickEach(body[field], ITEM_FIELDS);
  }
  if (isRecord(body["most_recent_update"])) {
    const latest = pick(body["most_recent_update"], UPDATE_FIELDS);
    if (latest["affected_locations"] !== undefined) latest["affected_locations"] = pickEach(latest["affected_locations"], ITEM_FIELDS);
    body["most_recent_update"] = latest;
  }
  if (body["updates"] !== undefined) body["updates"] = pickEach(body["updates"], HISTORY_FIELDS);
  return JSON.stringify(body);
}

/**
 * This function tells if an incident is live at the time `now`: it has no end, or its end is after `now`. An entry that
 * is not an object is live, so the map tells of the change of the format.
 */
export function isLive(incident: unknown, now: Instant): boolean {
  if (!isRecord(incident)) return true;
  const end = timeOf(incident, "end");
  return end === undefined ? incident["end"] === undefined || incident["end"] === null || incident["end"] === "" : end > now;
}

/** The incidents of one answer. */
export interface Incidents {
  /** The body of each incident that has not ended, or the whole body of an answer that is not a list. */
  readonly bodies: readonly string[];
  /** True: the answer is a list, and each incident that has not ended is valid. */
  readonly complete: boolean;
}

/**
 * This function reads the incidents of one answer at the time `now`. An answer that is not a list gives its whole body
 * as one body, and `complete` false. Then the map tells of the change. A body that does not parse gives `undefined`.
 */
export function readIncidents(body: string, now: Instant): Incidents | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return { bodies: [body], complete: false };
  const live = parsed.filter((incident) => isLive(incident, now));
  return {
    bodies: [...new Set(live.map((incident) => (isRecord(incident) ? incidentBody(incident) : JSON.stringify(incident))))],
    complete: live.every((incident) => isRecord(incident) && isIncident(incident)),
  };
}

/** The incidents of one answer, with its content type and its `Last-Modified` time. */
interface Full {
  readonly incidents: NonNullable<ReturnType<typeof readIncidents>>;
  readonly contentType: string;
  readonly asOf?: Instant;
}

/**
 * This function makes the fetch function of the feed. The fetch does not throw for a failure of the source: it gives
 * `{ ok: false }`. It throws only when the signal of the caller aborts.
 *
 * Each fetch is one conditional GET (`poll` of polite-crawler) with the `Last-Modified` date of the last full answer.
 * A 304 answer has no body. The fetch keeps the last full answer as compressed bytes (`keptReplies` of
 * `polite-crawler/api`). After a 304, it reads that answer again at the time of the fetch. Thus an incident
 * whose end time passes leaves the list. The time of the data is the `Last-Modified` date of the last full answer.
 */
export function createGcpFetch(options: GcpFetchOptions): (input: GcpFetchInput, signal?: FetchSignal) => Promise<FetchOutcome> {
  const dashboard = options.dashboard ?? GCP_DASHBOARD;
  const requester = createRequester({
    source: dashboard.id,
    pace: options.pace,
    transport: options.transport,
    baseUrl: dashboard.base,
    headers: { accept: "application/json", "user-agent": options.userAgent },
    timeoutMs: options.timeoutMs ?? INCIDENTS_TIMEOUT_MS,
    limits: options.limits,
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
  });
  const now = options.pace.now;
  const reader = createDocumentReader<Full>(requester, { keep: "reply" });

  return async (_input, signal) => {
    const document = await reader.get(
      {
        path: INCIDENTS_PATH,
        what: `the incidents of ${dashboard.sender}`,
        parse: ({ body, headers }) => {
          // The list has each incident of the past. The read of a kept answer uses the present time, so an old incident goes out of it.
          const incidents = readIncidents(body, now());
          const asOf = readHttpTime(headers["last-modified"]);
          return parsedOr(incidents && { incidents, contentType: headers["content-type"] ?? "application/json", ...(asOf === undefined ? {} : { asOf }) });
        },
      },
      signal,
    );
    if (!document.ok) return document;
    const { incidents, contentType, asOf } = document.value;
    const observations = incidents.bodies.map((body) => document.observation({ contentType, body, idUrl: `${requester.baseUrl}${INCIDENTS_PATH}` }));
    return { ok: true, observations, complete: incidents.complete, ...(asOf === undefined ? {} : { asOf }) };
  };
}
