/**
 * A made-up feed for the tests of the atlas. It has the public incidents of the map fixture, with their reports.
 */

import { FEED_FORMAT, type Certainty, type FeedPayload, type FeedReport, type MapIncident, type ReportId, type SourceId, type Urgency } from "@mark1russell7/alerts";
import { MAP_FIXTURE } from "./map-view.fixture.ts";

/** The time of the feed: the time of the map fixture. */
export const FEED_AT = MAP_FIXTURE.at!;

const reportOf = (incident: MapIncident, id: string, source: string, sent: number, urgency: Urgency, certainty: Certainty): FeedReport => ({
  id: id as ReportId,
  source: source as SourceId,
  status: incident.status,
  op: "alert",
  kind: incident.kind,
  categories: ["met"],
  severity: incident.severity,
  urgency,
  certainty,
  sent,
  about: [],
  sender: "A made-up office",
  headline: incident.kind.label,
});

/**
 * This function gives a feed of the incidents. Each incident has two reports: an old one with the urgency `future`, and a
 * new one with the urgency `immediate` from a different source.
 */
export function feedOf(incidents: readonly MapIncident[], certainty: Certainty = "likely"): FeedPayload {
  const reports = incidents.flatMap((incident) => [
    reportOf(incident, `${incident.anchor}-1`, "weather-relay", FEED_AT - 600_000, "future", certainty),
    reportOf(incident, `${incident.anchor}-2`, "weather-feed", FEED_AT - 60_000, "immediate", certainty),
  ]);
  return {
    format: FEED_FORMAT,
    at: FEED_AT,
    since: null,
    next: FEED_AT - 60_000,
    incidents: incidents.map((incident) => ({
      anchor: incident.anchor,
      reports: [`${incident.anchor}-1` as ReportId, `${incident.anchor}-2` as ReportId],
      status: incident.status,
      kind: incident.kind,
      changes: [{ at: FEED_AT - 60_000, reports: [`${incident.anchor}-2` as ReportId], severity: incident.severity, certainty, live: true, codes: [], shapes: incident.shapes, unshaped: [] }],
    })),
    reports,
    regions: [],
  };
}
