/**
 * The two sources of ransomware claims. Each row gives the facts of one source: its id, its feed, its reader, its
 * time between two fetches and its failure domains. Both sources watch the leak sites of the groups, thus the origin of
 * each claim is the group, not the source.
 */

import type { Duration, SourceId } from "@mark1russell7/alerts";

import { DAY_MS, type AnswerRead } from "./claim.ts";
import { readRansomfeed } from "./ransomfeed.ts";
import { readRansomLook } from "./ransomlook.ts";

/** One minute, in milliseconds. */
const MINUTE_MS = 60_000;

/** The kind of each report: a ransomware group claims an organization as a victim. */
export const CLAIM_KIND = "cyber.ransomware.victim";

/**
 * The origin of each report: the groups that post the claims on their leak sites. The two sources relay the same claims,
 * so one origin counts once in the corroboration of an incident.
 */
export const CLAIM_ORIGIN = "ransomware-groups";

/** One source of ransomware claims. */
export interface RansomProvider {
  /** The id of the source, and of its record in the atlas. */
  readonly id: SourceId;
  readonly title: string;
  /** The short name of the source, for a message and the sender of a report. */
  readonly short: string;
  /** The URL of the feed. */
  readonly feed: string;
  /** The `accept` header of each request. */
  readonly accept: string;
  /** The reader of the body of an answer. */
  readonly read: (body: string) => AnswerRead;
  /** The time between two fetches. */
  readonly interval: Duration;
  /** The longest normal time of one fetch. */
  readonly slowAfter: Duration;
  /** The longest normal time with no new claim. */
  readonly maxQuiet: Duration;
  /** The failure domains of the feed. */
  readonly dependsOn: readonly string[];
  /** The license of the data, for the credit in each report. */
  readonly license: string;
  /** The page of a group on the site of the source, when the source has one. */
  readonly groupPage?: (group: string) => string;
}

/**
 * RansomLook. The path `/api/recent` gives the 100 newest posts as JSON, approximately 64 kB. The content and the API answers
 * have the license CC BY 4.0. The source asks each 15 minutes.
 */
export const RANSOMLOOK: RansomProvider = {
  id: "ransomlook-api" as SourceId,
  title: "RansomLook: the victims that ransomware groups claim on their leak sites",
  short: "RansomLook",
  feed: "https://www.ransomlook.io/api/recent",
  accept: "application/json",
  read: readRansomLook,
  interval: 15 * MINUTE_MS,
  slowAfter: 15_000,
  maxQuiet: 3 * DAY_MS,
  dependsOn: ["provider:ransomlook"],
  license: "CC BY 4.0",
  groupPage: (group) => `https://www.ransomlook.io/group/${encodeURIComponent(group)}`,
};

/**
 * Ransomfeed. The complete RSS feed gives the claims of approximately 12 days with the country of the victim, approximately 520 kB. The
 * site changes the feed each 6 hours, and its content has the license CC BY 4.0. The source asks each hour.
 */
export const RANSOMFEED: RansomProvider = {
  id: "ransomfeed-rss" as SourceId,
  title: "Ransomfeed: the victims that ransomware groups claim, with the country of each victim",
  short: "Ransomfeed",
  feed: "https://feeds.ransomfeed.it/rss-complete.php",
  accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8",
  read: readRansomfeed,
  interval: 60 * MINUTE_MS,
  slowAfter: 30_000,
  maxQuiet: 3 * DAY_MS,
  dependsOn: ["provider:ransomfeed", "cdn:hostinger"],
  license: "CC BY 4.0",
};

/** The two sources, in the order of the instance. */
export const RANSOM_PROVIDERS: readonly RansomProvider[] = [RANSOMLOOK, RANSOMFEED];
