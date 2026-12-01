/**
 * The reader of the incident history of a status page as an RSS feed (AL-271). A page of Atlassian Statuspage gives the
 * feed `HISTORY_RSS_PATH`, and some pages give the same format on another path. Each item of the feed is one incident.
 *
 * - The description of an item holds the updates of the incident, the newest first. Each update starts with a stamp:
 *   a month, a day, a time and a zone, then the status in bold. The stamp has no year: the date of the item gives it.
 * - Some pages also write the span of the incident in the text: `Start Time : March 04, 2026 10:10 UTC` and
 *   `End Time : ...`. A valid written span wins over the stamps. Such a page writes midnight as the hour 24 of the day.
 * - Without a written start, the oldest update starts the incident. Without a written end, the newest update with a
 *   status of `ENDED_STATUSES` ends it. Each other incident has not ended.
 *
 * This module only reads the bodies. It sends no request and holds no statistics.
 */

import { readFeed } from "@mark1russell7/alerts-format-cap";

import { ENDED_STATUSES } from "./fetch.ts";
import { MONTHS, yearNear, ZONE_OFFSETS } from "./history.ts";

/** The path of the documented RSS feed of the incident history of a page. */
export const HISTORY_RSS_PATH = "/history.rss";

/** One incident of the feed. */
export interface FeedIncident {
  /** The id of the item: its `guid`, else its link. */
  readonly id: string;
  /** The title of the item. */
  readonly title: string;
  /** The start of the incident, in milliseconds since the epoch. */
  readonly start: number;
  /** The end of the incident, in milliseconds since the epoch, or `undefined` when the incident has not ended. */
  readonly end: number | undefined;
  /** The time of the newest update, in milliseconds since the epoch. */
  readonly updated: number;
}

/** The incidents of the feed. */
export interface FeedHistory {
  /** The number of items of the feed. */
  readonly listed: number;
  /** The number of items with no id, no title or no time of a start. */
  readonly skipped: number;
  /** The incidents, in the order of the feed. */
  readonly incidents: readonly FeedIncident[];
}

const MINUTE_MS = 60_000;
// In each pattern, an optional part takes its own spaces after it. Thus no two runs of spaces can match the same spaces, and a read stays linear.
const QUOTE = `['"]`;
const STAMP_PATTERN = new RegExp(
  String.raw`<small>\s*([A-Z][a-z]{2})\s*<var data-var=${QUOTE}date${QUOTE}>\s*(\d{1,2})\s*</var>\s*(?:,\s*)?<var data-var=${QUOTE}time${QUOTE}>\s*(\d{1,2}):(\d{2})\s*</var>\s*([A-Z]{2,5})\s*</small>\s*(?:<br\s*/?>\s*)?<strong>([^<]+)</strong>`,
  "gu",
);
const WRITTEN = String.raw`\s*(?:</b>\s*)?:\s*([A-Z][a-z]+) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) ([A-Z]{2,5})`;
const START_PATTERN = new RegExp(`Start Time${WRITTEN}`, "u");
const END_PATTERN = new RegExp(`End Time${WRITTEN}`, "u");

/** One update of an incident: its time and its status in lower case. */
interface Update {
  readonly at: number;
  readonly status: string;
}

/** This function gives the time of a date and a clock in a zone of `ZONE_OFFSETS`. The hour 24 is midnight at the start of the day. */
function timeIn(year: number, month: number, day: number, hour: number, minute: number, zone: string): number | undefined {
  const offset = ZONE_OFFSETS[zone];
  if (offset === undefined || month < 0 || hour > 24 || minute > 59) return undefined;
  return Date.UTC(year, month, day, hour % 24, minute) - offset * MINUTE_MS;
}

/** This function gives the updates of a description. The year of each stamp comes from `known`, the date of the item. */
function updatesOf(description: string, known: number): readonly Update[] {
  const knownDate = new Date(known);
  const updates: Update[] = [];
  for (const match of description.matchAll(STAMP_PATTERN)) {
    const month = MONTHS.indexOf(match[1]!);
    const year = yearNear(month, knownDate.getUTCMonth(), knownDate.getUTCFullYear());
    const at = timeIn(year, month, Number(match[2]), Number(match[3]), Number(match[4]), match[5]!);
    if (at !== undefined) updates.push({ at, status: match[6]!.trim().toLowerCase() });
  }
  return updates.sort((a, b) => a.at - b.at);
}

/** This function gives the first written time of a pattern in a description, or `undefined`. The newest update comes first. */
function writtenTime(description: string, pattern: RegExp): number | undefined {
  const match = pattern.exec(description);
  if (match === null) return undefined;
  const month = MONTHS.indexOf(match[1]!.slice(0, 3));
  return timeIn(Number(match[3]), month, Number(match[2]), Number(match[4]), Number(match[5]), match[6]!);
}

/**
 * This function gives the span of an incident from its description. A written span wins when its start is not after
 * its end. Else each missing end comes from the stamps of the updates.
 */
export function feedSpanOf(description: string, known: number): { readonly start: number; readonly end: number | undefined; readonly updated: number } | undefined {
  const updates = updatesOf(description, known);
  const writtenStart = writtenTime(description, START_PATTERN);
  const writtenEnd = writtenTime(description, END_PATTERN);
  const ended = updates.filter((update) => ENDED_STATUSES.includes(update.status)).at(-1)?.at;
  const updated = updates.at(-1)?.at ?? known;
  if (writtenStart !== undefined && writtenEnd !== undefined && writtenStart <= writtenEnd) return { start: writtenStart, end: writtenEnd, updated };
  const start = writtenStart ?? updates[0]?.at;
  if (start === undefined) return undefined;
  return { start, end: ended !== undefined && ended >= start ? ended : undefined, updated };
}

/**
 * This function reads the body of an RSS feed of the incident history of a page. It gives `undefined` for a body that
 * is not a feed. An item with no id, no title or no time of a start counts in `skipped`.
 */
export function readHistoryFeed(body: string): FeedHistory | undefined {
  const feed = readFeed(body);
  if (!feed.ok) return undefined;
  const incidents: FeedIncident[] = [];
  for (const entry of feed.entries) {
    const id = entry.id ?? entry.link;
    const known = entry.updated === undefined ? Number.NaN : Date.parse(entry.updated);
    const span = Number.isFinite(known) ? feedSpanOf(entry.summary ?? "", known) : undefined;
    if (id === undefined || entry.title === undefined || span === undefined) continue;
    incidents.push({ id, title: entry.title, ...span });
  }
  return { listed: feed.entries.length, skipped: feed.entries.length - incidents.length, incidents };
}
