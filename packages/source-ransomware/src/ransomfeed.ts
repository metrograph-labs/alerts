/**
 * The reader of the complete RSS feed of Ransomfeed. Each item gives the name of the victim in `title`, a stable id in
 * `guid`, the time in `pubDate` and the group in `category`. The text of `description` is a template of Ransomfeed. The
 * reader takes only the country and the website of the victim from it, and it keeps no other part of the text.
 */

import { readFeed, type FeedEntry } from "@mark1russell7/alerts-news-reader/feed";

import { cleanName, domainOf, type AnswerRead, type ClaimBody } from "./claim.ts";

/** The text of the feed for a country that it does not know: "not available" in Italian. */
export const NO_COUNTRY = "Non Disponibile";

/** The text of the feed for a website that it does not know. */
export const NO_WEBSITE = "N/D";

/** The offsets of the names of the time zones of the feed that are no zones of RFC 5322, in minutes. The feed gives `CET` in winter. */
export const FEED_ZONES: Readonly<Record<string, number>> = { CET: 60, CEST: 120 };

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
  const { time } = entry;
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
  const feed = readFeed(body, { zones: FEED_ZONES });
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
