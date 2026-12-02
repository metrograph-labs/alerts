/**
 * The two lists of data breach notices. Each row gives the facts of one source: its id, its list, its reader, its time
 * between two fetches and its failure domains. The issuer of each list is the attorney general of its state.
 */

import type { Duration, SourceId } from "@mark1russell7/alerts";

import { readCalifornia } from "./california.ts";
import { DAY_MS, type AnswerRead } from "./notice.ts";
import { readWashington } from "./washington.ts";

/** One hour, in milliseconds. */
const HOUR_MS = 3_600_000;

/** The kind of each report: an organization reports a breach of personal data. */
export const NOTICE_KIND = "cyber.data-breach";

/** The most rows that one request of Washington asks for, the newest first. The list had approximately 15 rows each month. */
export const WASHINGTON_ROWS = 200;

/** One list of data breach notices. */
export interface NoticeProvider {
  /** The id of the source, and of its record in the atlas. */
  readonly id: SourceId;
  readonly title: string;
  /** The name of the state. The report names it as a parameter, not as an area. */
  readonly state: string;
  /** The short name of the source, for a message and the sender of a report. */
  readonly short: string;
  /** The issuer of each notice of the list, one of the origins of the atlas. */
  readonly origin: string;
  /** The URL of the list, with its query. */
  readonly feed: string;
  /** The page of the list for a person. */
  readonly page: string;
  /** The `accept` header of each request. */
  readonly accept: string;
  /** The reader of the body of an answer. */
  readonly read: (body: string) => AnswerRead;
  /** The time between two fetches. */
  readonly interval: Duration;
  /** The longest normal time of one fetch. */
  readonly slowAfter: Duration;
  /** The longest normal time with no new notice. */
  readonly maxQuiet: Duration;
  /** The failure domains of the list. */
  readonly dependsOn: readonly string[];
  /** The license or the credit of the data, for each report. */
  readonly license: string;
}

/**
 * The list of the California attorney general. The CSV text of all notices is approximately 350 kB, and it sends `etag`
 * and `last-modified`. The conditions of use put the content in the public domain. The robots file asks for 10 seconds
 * between two requests.
 */
export const CALIFORNIA: NoticeProvider = {
  id: "california-ag-breach-list" as SourceId,
  title: "California attorney general: the data breach notices of organizations",
  state: "California",
  short: "California attorney general",
  origin: "california-oag",
  feed: "https://oag.ca.gov/privacy/databreach/list-export",
  page: "https://oag.ca.gov/privacy/databreach/list",
  accept: "text/csv, text/plain;q=0.8",
  read: readCalifornia,
  interval: 6 * HOUR_MS,
  slowAfter: 30_000,
  maxQuiet: 10 * DAY_MS,
  dependsOn: ["provider:california-oag"],
  license: "Public domain (the conditions of use of oag.ca.gov), California attorney general",
};

/**
 * The list of the Washington attorney general: the dataset `sb4j-ca4h` of data.wa.gov, on the Socrata platform. One
 * request asks for the newest `WASHINGTON_ROWS` rows. The dataset names no license.
 */
export const WASHINGTON: NoticeProvider = {
  id: "washington-ag-breach-data" as SourceId,
  title: "Washington attorney general: the data breach notices that affect Washington residents",
  state: "Washington",
  short: "Washington attorney general",
  origin: "washington-ag",
  feed: `https://data.wa.gov/resource/sb4j-ca4h.json?$order=datesubmitted%20DESC,id%20DESC&$limit=${String(WASHINGTON_ROWS)}`,
  page: "https://www.atg.wa.gov/data-breach-notifications",
  accept: "application/json",
  read: readWashington,
  interval: 6 * HOUR_MS,
  slowAfter: 15_000,
  maxQuiet: 10 * DAY_MS,
  dependsOn: ["provider:socrata"],
  license: "No license stated, Washington State Attorney General's Office Consumer Protection Division",
};

/** The two sources, in the order of the instance. */
export const NOTICE_PROVIDERS: readonly NoticeProvider[] = [CALIFORNIA, WASHINGTON];
