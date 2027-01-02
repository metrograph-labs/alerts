/**
 * The two lookups of the source: the item of Wikidata for busy articles, and the normal rate of one article from the metrics of
 * Wikimedia. Each request names only public articles that the stream gave.
 */

import type { FetchFailure, FetchSignal } from "@mark1russell7/alerts";
import type { Requester } from "@mark1russell7/alerts-fetch";
import { arrayOf, numberOf, readRecord, recordOf, textOf } from "@mark1russell7/optional/read";

import type { Item } from "./burst.ts";
import type { Article } from "./edits.ts";

/** The base URL of the API of Wikidata. */
export const WIKIDATA_BASE_URL = "https://www.wikidata.org";

/** The base URL of the metrics API of Wikimedia. */
export const METRICS_BASE_URL = "https://wikimedia.org";

/** The most titles in one request to Wikidata, by the rule of its API. */
export const MAX_TITLES = 50;

/** The result of one lookup. */
export type Looked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: FetchFailure };

/** This function gives the path of the items of the articles of one wiki. */
export function itemsPath(wiki: string, titles: readonly string[]): string {
  const query = new URLSearchParams({ action: "wbgetentities", format: "json", props: "sitelinks|labels", languages: "en", sites: wiki, titles: titles.join("|") });
  return `/w/api.php?${query.toString()}`;
}

/** This function reads the items of an answer of Wikidata. An entry of a title with no item is not an item. */
export function readItems(answer: unknown): Item[] | undefined {
  const entities = recordOf(answer, "entities");
  if (entities === undefined) return undefined;
  return Object.values(entities).flatMap((entity): Item[] => {
    const id = textOf(entity, "id");
    const links = recordOf(entity, "sitelinks");
    if (id === undefined || links === undefined) return [];
    const titles = new Map(Object.values(links).flatMap((link): [string, string][] => {
      const [site, title] = [textOf(link, "site"), textOf(link, "title")];
      return site === undefined || title === undefined ? [] : [[site, title]];
    }));
    return [{ id, label: textOf(recordOf(recordOf(entity, "labels"), "en"), "value") ?? titles.values().next().value ?? id, titles }];
  });
}

/** This function asks Wikidata for the items of the articles of one wiki. */
export async function askItems(requester: Requester, wiki: string, titles: readonly string[], signal?: FetchSignal): Promise<Looked<Item[]>> {
  const requested = await requester.send({ path: itemsPath(wiki, titles), what: "the items of the busy articles" }, signal);
  if (!requested.ok) return requested;
  const items = readItems(parsed(requested.answer.reply.body));
  return items === undefined ? { ok: false, failure: { kind: "server", message: "the answer of Wikidata has no list of items: the format changed" } } : { ok: true, value: items };
}

/**
 * This function gives the two full months before the month of a time: their first and last day, and the count of their hours. Wikimedia
 * calculates these metrics one time each month. Thus the newest full month can be absent in the first days of a month. The normal
 * rate of a steady article is then too low, by half at most.
 */
export function normalMonths(now: number): { readonly from: string; readonly to: string; readonly hours: number } {
  const date = new Date(now);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 2, 1);
  const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const day = (time: number): string => new Date(time).toISOString().slice(0, 10).replaceAll("-", "");
  return { from: day(start), to: day(end - 1), hours: (end - start) / 3_600_000 };
}

/** This function gives the path of the human edits of one article for each day of the two full months before a time. */
export function historyPath({ project, title }: Article, now: number): string {
  const { from, to } = normalMonths(now);
  return `/api/rest_v1/metrics/edits/per-page/${project}/${encodeURIComponent(title.replaceAll(" ", "_"))}/user/daily/${from}/${to}`;
}

/** This function asks for the normal rate of one article, in human edits for each hour. An article with no history has the rate 0. */
export async function askNormal(requester: Requester, article: Article, now: number, signal?: FetchSignal): Promise<Looked<number>> {
  const requested = await requester.send({ path: historyPath(article, now), what: "the edit history of one article" }, signal);
  // The metrics API gives 404 for an article with no edit in the time.
  if (!requested.ok) return requested.answer?.reply.status === 404 ? { ok: true, value: 0 } : requested;
  const answer = parsed(requested.answer.reply.body);
  const results = arrayOf(arrayOf(answer, "items", readRecord)?.[0], "results", readRecord);
  if (results === undefined) return { ok: false, failure: { kind: "server", message: "the answer of the metrics API has no list of days: the format changed" } };
  return { ok: true, value: results.reduce<number>((sum, day) => sum + (numberOf(day, "edits") ?? 0), 0) / normalMonths(now).hours };
}

/** This function parses a body. A body that is not JSON gives `undefined`, and its reader then tells of the format. */
function parsed(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
