/**
 * A made-up feed for the tests and the screenshots of the page of the public feed. The function `feedPayload` of the core makes it from
 * made-up reports, so the fixture has the form of the route. The names and the texts are made up, and the shapes are rough boxes.
 */

import { EMPTY_STATE, feedPayload, reportId, type FeedPayload, type Instant, type MapShape, type ObservationId, type Report, type ShapeLookup, type SourceId } from "@mark1russell7/alerts";
import { box } from "./map-view.fixture.ts";

const MINUTE = 60_000;
/** The time of the first report of the fixture. */
export const FEED_START = Date.parse("2026-11-15T18:00:00Z");
/** The time of the last pass of the fixture. */
export const FEED_AT = FEED_START + 120 * MINUTE;

const SHAPES = new Map<string, readonly MapShape[]>([["ugc KSZ083", [box(-97.81, 37.47, -97.15, 37.82)]]]);
const shape: ShapeLookup = (code) => SHAPES.get(`${code.system} ${code.code}`);

/** This function gives a made-up report. Its default is a severe tornado warning of the zone KSZ083. */
export function feedReport(draft: Partial<Omit<Report, "id" | "source">> & { readonly key: string }): Report {
  const sent = draft.sent ?? FEED_START;
  const source = "nws-api" as SourceId;
  return {
    origin: "nws",
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: "met.tornado", significance: "warning", label: "Tornado warning" },
    categories: ["met"],
    severity: "severe",
    urgency: "immediate",
    certainty: "observed",
    response: ["shelter"],
    received: sent,
    expires: sent + 600 * MINUTE,
    areas: [{ type: "code", system: "ugc", code: "KSZ083" }],
    about: [],
    sender: "A weather office",
    headline: "A tornado warning for the center zone",
    observation: "0".repeat(64) as ObservationId,
    parameters: {},
    ...draft,
    id: reportId({ source, key: draft.key, sent }),
    source,
    sent,
  };
}

/** The first report of the tornado warning. */
export const TORNADO = feedReport({ key: "tornado", description: "A storm turns near the river.", instruction: "Go to a room with no window.", web: "https://example.org/tornado", areaText: "The center zone" });
/** An update of the tornado warning, with a higher severity. */
export const TORNADO_UPDATE = feedReport({ key: "tornado-2", sent: FEED_START + 30 * MINUTE, op: "update", references: ["tornado"], severity: "extreme", headline: "The tornado is on the ground" });
/** An earthquake with a circle as its area. */
export const QUAKE = feedReport({
  key: "quake",
  sent: FEED_START + 10 * MINUTE,
  kind: { code: "geo.earthquake", label: "Earthquake" },
  categories: ["geo"],
  severity: "moderate",
  areas: [{ type: "circle", center: [-98.4, 38.3], radiusKm: 25 }],
  headline: "An earthquake of magnitude 4.6",
});
/** A test message with a region code that has no shape. */
export const DRILL = feedReport({ key: "drill", sent: FEED_START + 20 * MINUTE, status: "test", kind: { code: "other.unknown", label: "Monthly test" }, categories: ["other"], severity: "minor", areas: [{ type: "code", system: "ugc", code: "KSZ999" }], headline: "This is a test" });
/** A flood warning that ended before the last pass. */
export const FLOOD = feedReport({ key: "flood", kind: { code: "met.flood", label: "Flood warning" }, expires: FEED_START + 15 * MINUTE, headline: "A flood warning" });

/** This function gives the feed of a copy with these reports, for a query `since`. */
export const feedOf = (reports: readonly Report[], since: Instant | null = null): FeedPayload => feedPayload({ at: FEED_AT, since, merge: { ...EMPTY_STATE, reports }, shape });

/** The feed of each report of the fixture. */
export const FEED_FIXTURE: FeedPayload = feedOf([TORNADO, TORNADO_UPDATE, QUAKE, DRILL, FLOOD]);
