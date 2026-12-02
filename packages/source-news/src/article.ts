/**
 * The articles of the GDELT DOC 2.0 API. The mode `ArtList` with the format `json` gives a record with the field
 * `articles`. Each article has `url`, `title`, `seendate` (`YYYYMMDDTHHMMSSZ` in UTC), `domain`, `language` and
 * `sourcecountry`. A query with no match gives an empty record or an empty body.
 *
 * The API gives a plain text, not JSON, for a request that it refuses. An example is a request before the end of the
 * interval of the host.
 */

import type { Instant } from "@mark1russell7/alerts";
import type { NewsItem } from "@mark1russell7/alerts-news-reader";
import { arrayOf, isRecord, readRecord, textOf, type Fields } from "@mark1russell7/optional/read";
import { sha256Hex } from "@mark1russell7/rigor-generators";

/** The id of the feed of each news item. */
export const NEWS_FEED = "gdelt-doc";

/** The count of the hexadecimal characters of the id of an item: 64 bits of the SHA-256 digest of its URL. */
export const ITEM_ID_HEX = 16;

/** One article of the list, with the fields that the source reads. */
export interface DocArticle {
  readonly url: string;
  readonly title: string;
  /** The time that GDELT first saw the article. */
  readonly seen: Instant;
  readonly domain?: string;
  readonly language?: string;
  readonly sourceCountry?: string;
}

/** The result of the read of one list. A text gives the fault of a body that is not a list. */
export interface ArticleList {
  readonly articles: readonly DocArticle[];
  /** The count of the entries of the list that are not an article. */
  readonly bad: number;
}

/** The form of a time of GDELT: `YYYYMMDDTHHMMSSZ` in UTC. */
const SEEN_DATE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

/** This function gives the time of a `seendate` of GDELT, or `undefined` for a text that is not a valid time. */
export function seenTime(text: string): Instant | undefined {
  const match = SEEN_DATE.exec(text);
  if (match === null) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [number, number, number, number, number, number];
  const time = Date.UTC(year, month - 1, day, hour, minute, second);
  const date = new Date(time);
  // A day that its month does not have, for example 20260230, moves to the next month. Thus it is not valid.
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return undefined;
  return time;
}

/** This function reads one entry of the list, or gives `undefined` for an entry with no valid URL, title or time. */
function articleOf(entry: Fields): DocArticle | undefined {
  const url = textOf(entry, "url");
  const title = textOf(entry, "title");
  const date = textOf(entry, "seendate");
  const seen = date === undefined ? undefined : seenTime(date);
  if (url === undefined || !/^https?:\/\//.test(url) || title === undefined || seen === undefined) return undefined;
  const domain = textOf(entry, "domain");
  const language = textOf(entry, "language");
  const sourceCountry = textOf(entry, "sourcecountry");
  return {
    url,
    title,
    seen,
    ...(domain === undefined ? {} : { domain }),
    ...(language === undefined ? {} : { language }),
    ...(sourceCountry === undefined ? {} : { sourceCountry }),
  };
}

/**
 * This function reads the body of an answer of the mode `ArtList`. An empty body and a record with no field
 * `articles` give an empty list. A body that is not JSON, or JSON that is not a record, gives the text of the fault.
 * The function does not throw.
 */
export function readArticles(body: string): ArticleList | string {
  if (body.trim() === "") return { articles: [], bad: 0 };
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return `the answer is not JSON: ${body.trim().slice(0, 120)}`;
  }
  if (!isRecord(value)) return "the answer is not a record of articles";
  if (!Object.hasOwn(value, "articles")) return { articles: [], bad: 0 };
  const entries = arrayOf(value, "articles", (entry: unknown) => entry);
  if (entries === undefined) return "the field articles is not a list";
  const articles: DocArticle[] = [];
  let bad = 0;
  for (const entry of entries) {
    const record = readRecord(entry);
    const article = record === undefined ? undefined : articleOf(record);
    if (article === undefined) bad += 1;
    else articles.push(article);
  }
  return { articles, bad };
}

/** This function gives the id of the news item of a URL: the first `ITEM_ID_HEX` characters of its SHA-256 digest. */
export function itemIdOf(url: string): string {
  return sha256Hex(url).slice(0, ITEM_ID_HEX);
}

/** The language tags (BCP 47) of the language names of GDELT that the source knows. */
export const LANGUAGE_TAGS: Readonly<Record<string, string>> = { English: "en" };

/** This function gives the news item of an article. The DOC API gives no text of an article, so the item has only its title. */
export function itemOf(article: DocArticle): NewsItem {
  const language = article.language === undefined || !Object.hasOwn(LANGUAGE_TAGS, article.language) ? undefined : LANGUAGE_TAGS[article.language];
  return {
    id: itemIdOf(article.url),
    title: article.title,
    url: article.url,
    published: article.seen,
    ...(language === undefined ? {} : { language }),
    feed: NEWS_FEED,
  };
}
