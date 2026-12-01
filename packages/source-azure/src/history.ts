/**
 * The facts of the status history of Azure (AL-271). The history page of Azure Status lists the post incident reviews
 * (PIR) of the widespread incidents, the newest first, in pages. The page gets each list from a documented path of the
 * same host: `HISTORY_API_PATH`. Each item gives a date, a title, a tracking id and the text of the review.
 *
 * - The first sentence after the heading "What happened?" gives the span of the incident, as "Between 10:00 UTC and
 *   12:00 UTC on 1 March 2026". `readReviewPage` reads each form of this sentence that `spanOfReview` knows.
 * - The title names the services of the incident, and often its region. Else the first sentence names the region.
 * - A review that names no region is an incident of many regions.
 * - The list holds only the widespread incidents. Thus a measure from it counts less down time than the incidents of
 *   each region.
 * - The host has no `robots.txt` file: the path gave HTTP 404 on 2026-12-01.
 */

import { plainText } from "@mark1russell7/text/plain-text";

import { AZURE_REGIONS } from "./feed.ts";

/** The host of the status page and of its history. */
export const HISTORY_HOST = "azure.status.microsoft";

/** The documented path of the lists of the history page, in English. */
export const HISTORY_API_PATH = "/en-us/statushistoryapi/";

/** This function gives the path of one page of the history, of all services and regions. The first page is 1. */
export function historyPagePath(page: number): string {
  return `${HISTORY_API_PATH}?serviceSlug=all&regionSlug=all&startDate=all&page=${String(page)}`;
}

/** The text of a page after the end of the history. */
export const HISTORY_END_TEXT = "There is no status history information available";

/** One post incident review of the history. */
export interface ReviewIncident {
  /** The tracking id of the incident. */
  readonly id: string;
  /** The title of the review, with no prefix: the services, then the summary and the place. */
  readonly title: string;
  /** The start of the incident, in milliseconds since the epoch. */
  readonly start: number;
  /** The end of the incident, in milliseconds since the epoch. */
  readonly end: number;
  /** The names of the regions of `AZURE_REGIONS` that the review names, in the order of the text. */
  readonly regions: readonly string[];
}

/** The reviews of one page of the history. */
export interface ReviewPage {
  /** The number of items of the page. */
  readonly listed: number;
  /** The number of items with no date, no title or no span that `spanOfReview` knows. */
  readonly skipped: number;
  /** The reviews with a span, in the order of the page. */
  readonly incidents: readonly ReviewIncident[];
}

/** The offset from UTC of each time zone that the reviews use, in hours. The text "CST" can be two zones, thus it is not here. */
export const REVIEW_ZONES: Readonly<Record<string, number>> = { UTC: 0, GMT: 0, EST: -5, EDT: -4, PST: -8, PDT: -7, CET: 1, CEST: 2 };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const ITEM_MARK = 'class="row incident-history-header"';
const TITLE_MARK = 'incident-history-title">';
const REVIEW_PREFIX = /^Post Incident Review \(PIR\)\s*[–-]\s*/u;
const HEADING = "What happened?";
const TIME = String.raw`(\d{1,2}):(\d{2})`;
const DAY = String.raw`(?: on (\d{1,2}) ([A-Z][a-z]+)(?:,? (\d{4}))?)?`;
const SPAN = new RegExp(String.raw`^Between (?:approximately )?${TIME}(?: ([A-Z]{2,4}))?${DAY} and (?:approximately )?${TIME} ([A-Z]{2,4})${DAY}`, "u");

/** The date of an item, as the page gives it: month, day and year. */
interface ItemDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

function monthOf(name: string | undefined): number | undefined {
  if (name === undefined) return undefined;
  const index = MONTHS.indexOf(name.slice(0, 3).toLowerCase());
  return index < 0 ? undefined : index;
}

/**
 * This function gives the span of an incident from the first sentence of its review, or `undefined` for a form that it
 * does not know. A part that the sentence does not give comes from the other end of the span, then from `date`, the date
 * of the item. A time with no zone has the zone of the other end.
 */
export function spanOfReview(sentence: string, date: ItemDate): { readonly start: number; readonly end: number } | undefined {
  const match = SPAN.exec(sentence);
  if (match === null) return undefined;
  const [, h1, m1, z1, d1, mon1, y1, h2, m2, z2, d2, mon2, y2] = match;
  const offset1 = REVIEW_ZONES[z1 ?? z2 ?? ""];
  const offset2 = REVIEW_ZONES[z2 ?? ""];
  const month2 = mon2 === undefined ? date.month : monthOf(mon2);
  const month1 = mon1 === undefined ? month2 : monthOf(mon1);
  if (offset1 === undefined || offset2 === undefined || month1 === undefined || month2 === undefined) return undefined;
  const year2 = y2 === undefined ? date.year : Number(y2);
  const day2 = d2 === undefined ? date.day : Number(d2);
  const day1 = d1 === undefined ? day2 : Number(d1);
  let year1 = y1 === undefined ? year2 : Number(y1);
  // A span over the end of a year gives the year only at its end.
  if (y1 === undefined && month1 > month2) year1 -= 1;
  let start = Date.UTC(year1, month1, day1, Number(h1), Number(m1)) - offset1 * HOUR_MS;
  const end = Date.UTC(year2, month2, day2, Number(h2), Number(m2)) - offset2 * HOUR_MS;
  // A span over midnight with one date gives the date of its end.
  if (d1 === undefined && start > end) start -= DAY_MS;
  return start <= end ? { start, end } : undefined;
}

/** The names of all regions, the longest first, so that a name in a longer name does not count. */
const REGION_NAMES: readonly string[] = [...new Set(Object.values(AZURE_REGIONS).flat())].sort((a, b) => b.length - a.length);

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const REGION_PATTERNS: readonly (readonly [string, RegExp])[] = REGION_NAMES.map((name) => [name, new RegExp(`(?<![A-Za-z])${escaped(name)}(?![A-Za-z0-9]| \\d)`, "gu")]);

/**
 * This function gives the names of the regions of `AZURE_REGIONS` in a text, in the order of the text. A name in a
 * longer name does not count: "Central US" in "North Central US", or "East US" in "East US 2".
 */
export function regionsIn(text: string): readonly string[] {
  let rest = text;
  const found: { readonly name: string; readonly at: number }[] = [];
  for (const [name, pattern] of REGION_PATTERNS) {
    for (const match of rest.matchAll(pattern)) found.push({ name, at: match.index });
    rest = rest.replace(pattern, (whole) => " ".repeat(whole.length));
  }
  return [...new Set(found.sort((a, b) => a.at - b.at).map((each) => each.name))];
}

/** This function gives the slug of a region name: lower case, with no spaces. `East US 2` gives `eastus2`, as the region names of the price list. */
export function regionSlug(name: string): string {
  return name.toLowerCase().replace(/\s+/gu, "");
}

function dateOf(item: string): ItemDate | undefined {
  const match = /class="hide-text">\s*(\d{2})\/(\d{2})\/(\d{4})\s*</u.exec(item);
  if (match === null) return undefined;
  return { month: Number(match[1]) - 1, day: Number(match[2]), year: Number(match[3]) };
}

/**
 * This function gives the text between the first `open` and the next `close`, or `undefined`. It is linear in the
 * length of the text. A lazy pattern can be slow on a text with many marks and no close.
 */
function textBetween(text: string, open: string, close: string): string | undefined {
  const start = text.indexOf(open);
  if (start < 0) return undefined;
  const end = text.indexOf(close, start + open.length);
  return end < 0 ? undefined : text.slice(start + open.length, end);
}

function reviewOf(item: string): ReviewIncident | undefined {
  const date = dateOf(item);
  const title = plainText(textBetween(item, TITLE_MARK, "</div>"))?.replace(REVIEW_PREFIX, "");
  const id = /Tracking ID:\s*([^<\s]+)/u.exec(item)?.[1];
  const text = plainText(item.slice(Math.max(0, item.indexOf('class="card-body"'))));
  const at = text?.indexOf(HEADING) ?? -1;
  if (date === undefined || title === undefined || id === undefined || text === undefined || at < 0) return undefined;
  const after = text.slice(at + HEADING.length).trim();
  const span = spanOfReview(after, date);
  if (span === undefined) return undefined;
  const sentence = after.slice(0, Math.max(0, after.indexOf(". ")) || after.length);
  const named = regionsIn(title);
  return { id, title, ...span, regions: named.length > 0 ? named : regionsIn(sentence) };
}

/**
 * This function reads one page of the history: the HTML of `historyPagePath`. A page after the end gives no item. It gives
 * `undefined` for a body with no item and no text of the end, as a page of an error.
 */
export function readReviewPage(body: string): ReviewPage | undefined {
  const items = body.split(ITEM_MARK).slice(1);
  if (items.length === 0) return body.includes(HISTORY_END_TEXT) ? { listed: 0, skipped: 0, incidents: [] } : undefined;
  const incidents = items.map(reviewOf).filter((incident) => incident !== undefined);
  return { listed: items.length, skipped: items.length - incidents.length, incidents };
}

/**
 * The words of a title of an incident that can stop a running virtual machine. These are its network, its power and
 * cooling, or many services of a region. The list is data, and the tests hold its result on each kind of title.
 */
export const HOST_WORDS: readonly string[] = ["network connectivity", "virtual machines", "multiple services", "power event", "power/cooling", "power issue", "thermal event", "cooling"];

/** The words of a title of an incident of the management of the resources only. A running virtual machine continues. */
export const MANAGEMENT_WORDS: readonly string[] = ["service management", "control plane"];

/** The words of a title of an incident of a separate cloud: the clouds for a government and for China. */
export const SEPARATE_CLOUD_WORDS: readonly string[] = ["azure government", "azure in china", "azure china"];

/**
 * This function tells if a review is of an incident that can stop a running virtual machine. Its title has a word of
 * `HOST_WORDS`, and no word of `MANAGEMENT_WORDS` or `SEPARATE_CLOUD_WORDS`.
 */
export function stopsHost(incident: Pick<ReviewIncident, "title">): boolean {
  const title = incident.title.toLowerCase();
  const has = (words: readonly string[]): boolean => words.some((word) => title.includes(word));
  return has(HOST_WORDS) && !has(MANAGEMENT_WORDS) && !has(SEPARATE_CLOUD_WORDS);
}
