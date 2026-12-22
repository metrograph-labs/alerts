/**
 * The map function of the press releases of the Federal Reserve Board. The fetch gives one observation for each recent release
 * of the two feeds, and each release of a known type gives one report. The key of the report is the link of the release.
 */

import { categoryOf, kindLabel, reportId, type MapResult, type Observation, type Report, type SourceId } from "@mark1russell7/alerts";
import { isRecord, textOf, timeOf } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";

import { FEEDS, kindOfRelease, releaseType, type FeedName, type ReleaseType } from "./release.ts";

/** The id of the source. */
export const SOURCE_ID = "fed-rss" as SourceId;

/** The origin of the reports: the Federal Reserve Board. */
export const FED_ORIGIN = "federal-reserve-board";

/** The time for which a release is news: 7 days. An older release gives no observation, and its report ends. */
export const RELEASE_LIFE_MS: number = 7 * 24 * 3_600_000;

/** The body of one release. */
export interface ReleaseBody {
  readonly feed: FeedName;
  /** The link of the release, which is also its id in the feed. */
  readonly key: string;
  readonly title: string;
  /** The time of the release, as ISO 8601. */
  readonly time: string;
  readonly summary?: string;
}

/** This function maps one observation. It does not throw. A body that it does not understand gives a fatal problem. */
export function mapObservation(observation: Observation): MapResult {
  try {
    const body: unknown = JSON.parse(observation.body);
    const feed = isRecord(body) ? FEEDS.find((name) => name === body["feed"]) : undefined;
    const [key, title, sent, summary] = [textOf(body, "key"), textOf(body, "title"), timeOf(body, "time"), textOf(body, "summary")];
    if (feed === undefined || key === undefined || title === undefined || sent === undefined) {
      return { reports: [], problems: [{ path: "", message: "the observation is not one release of the Federal Reserve Board: the format changed", fatal: true }] };
    }
    const type = releaseType(feed, title);
    if (type === undefined) return { reports: [], problems: [{ path: "title", message: "the release is not of the FOMC, so it gives no report", fatal: false, skipped: true }] };
    return { reports: [reportOf(observation, type, { key, title, sent, summary })], problems: [] };
  } catch (error) {
    return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
  }
}

/** The facts of one release. */
interface Release {
  readonly key: string;
  readonly title: string;
  readonly sent: number;
  readonly summary: string | undefined;
}

/**
 * This function gives the report of one release. A release tells of a decision, not of a danger, so its severity is minor. The report has
 * no area and no subject. A person gets it when the person names its kind.
 */
function reportOf(observation: Observation, type: ReleaseType, release: Release): Report {
  const kind = kindOfRelease(type);
  return {
    id: reportId({ source: SOURCE_ID, key: release.key, version: observation.id }),
    source: SOURCE_ID,
    origin: FED_ORIGIN,
    key: release.key,
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: kind, label: kindLabel(kind) },
    categories: [categoryOf(kind)],
    severity: "minor",
    urgency: type === "statement" ? "immediate" : "unknown",
    certainty: "observed",
    response: ["monitor"],
    sent: release.sent,
    received: observation.fetched,
    effective: release.sent,
    expires: release.sent + RELEASE_LIFE_MS,
    areas: [],
    about: [],
    sender: "Federal Reserve Board",
    headline: release.title,
    // The title and the summary of most releases are the same text.
    ...(release.summary === undefined || release.summary === release.title ? {} : { description: release.summary }),
    ...(release.key.startsWith("https://www.federalreserve.gov/") ? { web: release.key } : {}),
    observation: observation.id,
    parameters: { release: [type] },
  };
}
