/**
 * The reader of the complete RSS feed of Ransomfeed. Each item gives the name of the victim in `title`, a stable id in
 * `guid`, the time in `pubDate` and the group in `category`. The text of `description` is a template of Ransomfeed. The
 * reader takes only the country and the website of the victim from it, and it keeps no other part of the text.
 */

import { readFeed, type FeedEntry } from "@mark1russell7/alerts-format-cap";

import { cleanName, domainOf, type AnswerRead, type ClaimBody } from "./claim.ts";

/** The text of the feed for a country that it does not know: "not available" in Italian. */
export const NO_COUNTRY = "Non Disponibile";

/** The text of the feed for a website that it does not know. */
export const NO_WEBSITE = "N/D";

/**
 * The offset from UTC of each abbreviation of a time zone that the feed can give, in minutes. The feed gives `CET` in
 * each item of the answer of 2026-11-29. An item with a different abbreviation has no valid time.
 */
export const ZONE_OFFSETS: Readonly<Record<string, number>> = { UT: 0, UTC: 0, GMT: 0, Z: 0, CET: 60, CEST: 120 };

/** The pattern of an RFC 822 time with its zone: an optional day name, the date, the time and the zone. */
const PUB_DATE_PATTERN = /^(?:[A-Za-z]{3}, )?(\d{1,2} [A-Za-z]{3} \d{4} \d{2}:\d{2}(?::\d{2})?) ([A-Za-z]{1,5}|[+-]\d{4})$/;

/** This function reads the time of an item, or gives `undefined`. A named zone of `ZONE_OFFSETS` becomes its offset. */
export function readPubDate(text: string): number | undefined {
  const match = PUB_DATE_PATTERN.exec(text.trim());
  if (match === null) return undefined;
  const zone = match[2]!;
  let offset = zone;
  if (/^[A-Za-z]/.test(zone)) {
    const minutes = ZONE_OFFSETS[zone.toUpperCase()];
    if (minutes === undefined) return undefined;
    const hours = String(Math.floor(minutes / 60)).padStart(2, "0");
    offset = `+${hours}${String(minutes % 60).padStart(2, "0")}`;
  }
  const time = Date.parse(`${match[1]!} ${offset}`);
  return Number.isFinite(time) ? time : undefined;
}

/** This function gives the text of one bold field of the template, for example the country after "comes from". */
function boldAfter(summary: string, words: string): string | undefined {
  const at = summary.indexOf(words);
  if (at < 0) return undefined;
  const match = /^\s*<b>([^<]{1,100})<\/b>/.exec(summary.slice(at + words.length));
  const text = match === null ? "" : cleanName(match[1]!);
  return text === "" ? undefined : text;
}

/** This function gives the website of the template, for example `<b>website</b>: <i>example.com</i>`. */
function websiteOf(summary: string): string | undefined {
  const match = /website<\/b>:\s*<i>([^<]{1,300})<\/i>/.exec(summary);
  const text = match?.[1]?.trim();
  return text === undefined || text === NO_WEBSITE ? undefined : domainOf(text);
}

/** This function gives the claim of one item, or `undefined` for an item with no title, no group, no id or no valid time. */
export function claimOfItem(entry: FeedEntry): ClaimBody | undefined {
  const victim = entry.title === undefined ? "" : cleanName(entry.title);
  const summary = entry.summary ?? "";
  const group = cleanName(entry.categories?.[0] ?? boldAfter(summary, "group called") ?? "");
  const key = entry.id?.trim() ?? "";
  const time = entry.updated === undefined ? undefined : readPubDate(entry.updated);
  if (victim === "" || group === "" || key === "" || time === undefined) return undefined;
  const country = boldAfter(summary, "comes from");
  const website = websiteOf(summary);
  const link = entry.link !== undefined && /^https:\/\/(?:www\.)?ransomfeed\.it\//.test(entry.link) ? entry.link : undefined;
  return {
    key,
    victim,
    group,
    time: new Date(time).toISOString(),
    ...(country === undefined || country === NO_COUNTRY ? {} : { country }),
    ...(website === undefined ? {} : { website }),
    ...(link === undefined ? {} : { link }),
  };
}

/** This function reads one answer of Ransomfeed. A body that is not an RSS feed is not a list of claims. */
export function readRansomfeed(body: string): AnswerRead {
  const feed = readFeed(body);
  if (!feed.ok) return { ok: false, reason: feed.reason, malformed: feed.malformed };
  if (feed.format !== "rss") return { ok: false, reason: "the feed is not RSS", malformed: false };
  const claims: ClaimBody[] = [];
  let invalid = 0;
  for (const entry of feed.entries) {
    const claim = claimOfItem(entry);
    if (claim === undefined) invalid += 1;
    else claims.push(claim);
  }
  return { ok: true, claims, invalid, withheld: 0 };
}
