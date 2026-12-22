/**
 * The human edits of the articles of Wikipedia, and the window that counts them. The stream has the changes of each project of
 * Wikimedia. The source keeps only the edits of articles by humans, and it counts them for one hour.
 *
 * The window holds the name of an editor only in memory, to count the different editors. No observation has a name.
 */

import { booleanOf, numberOf, recordOf, textOf, timeOf } from "@mark1russell7/optional/read";

/** One hour, in milliseconds. */
export const HOUR_MS = 3_600_000;

/** The length of the window. */
export const WINDOW_MS: number = HOUR_MS;

/** The most articles in the window. The oldest article leaves first. The limit holds the memory of the source. */
export const MAX_ARTICLES = 50_000;

/** One article of one Wikipedia. */
export interface Article {
  /** The id of the wiki, for example `enwiki`. Wikidata uses the same id. */
  readonly wiki: string;
  /** The project, for example `en.wikipedia`. */
  readonly project: string;
  readonly title: string;
}

/** One human edit of one article. */
export interface Edit extends Article {
  readonly user: string;
  /** The time of the event in the stream. */
  readonly at: number;
}

/** This function gives the time of an event in the stream, or `undefined` for an event with no time. */
export function eventTime(change: unknown): number | undefined {
  return timeOf(recordOf(change, "meta"), "dt");
}

/** The host of a Wikipedia: a language code before the domain. The test wikis are not articles. */
const WIKIPEDIA = /^(?!test2?\.)([a-z][a-z-]*)\.wikipedia\.org$/u;

/**
 * This function gives the human edit of one change, or `undefined` for each other change. An edit of a bot is not a human edit. The
 * function also refuses a page that is not an article, a log line, a different project and a canary event of the stream.
 */
export function readEdit(change: unknown): Edit | undefined {
  if (booleanOf(change, "bot") !== false || numberOf(change, "namespace") !== 0) return undefined;
  const [type, wiki, title, user, at] = [textOf(change, "type"), textOf(change, "wiki"), textOf(change, "title"), textOf(change, "user"), eventTime(change)];
  if ((type !== "edit" && type !== "new") || textOf(recordOf(change, "meta"), "domain") === "canary") return undefined;
  const language = WIKIPEDIA.exec(textOf(change, "server_name") ?? "")?.[1];
  if (language === undefined || wiki === undefined || title === undefined || user === undefined || at === undefined) return undefined;
  return { wiki, project: `${language}.wikipedia`, title, user, at };
}

/** The counts of one article in the window. */
export interface ArticleCount extends Article {
  readonly edits: number;
  readonly editors: ReadonlySet<string>;
}

/** The edits of the past hour. */
export interface EditWindow {
  add(edit: Edit): void;
  /** This function records the time that one read of the stream covers. */
  cover(from: number, to: number): void;
  /** This function removes the edits and the covered times that are older than the window. */
  prune(now: number): void;
  /** The covered part of the window, in hours. */
  hours(): number;
  /** The counts of one article, or `undefined` when the window has no edit of it. */
  get(wiki: string, title: string): ArticleCount | undefined;
  /** The counts of each article with this many edits or more. */
  busy(edits: number): readonly ArticleCount[];
  readonly size: number;
}

/** This function makes an empty window. */
export function createEditWindow(maxArticles: number = MAX_ARTICLES): EditWindow {
  const articles = new Map<string, { readonly article: Article; edits: { readonly at: number; readonly user: string }[] }>();
  let covered: { readonly from: number; readonly to: number }[] = [];
  // A title holds no tab, so the key is not ambiguous.
  const keyOf = (wiki: string, title: string): string => `${wiki}\t${title}`;
  const countOf = ({ article, edits }: { readonly article: Article; readonly edits: readonly { readonly user: string }[] }): ArticleCount => ({
    ...article,
    edits: edits.length,
    editors: new Set(edits.map(({ user }) => user)),
  });
  return {
    add({ user, at, ...article }) {
      const key = keyOf(article.wiki, article.title);
      const found = articles.get(key);
      if (found !== undefined) {
        found.edits.push({ at, user });
        return;
      }
      articles.set(key, { article, edits: [{ at, user }] });
      const oldest = articles.size > maxArticles ? articles.keys().next().value : undefined;
      if (oldest !== undefined) articles.delete(oldest);
    },
    cover(from, to) {
      if (to > from) covered.push({ from, to });
    },
    prune(now) {
      const start = now - WINDOW_MS;
      for (const [key, entry] of articles) {
        entry.edits = entry.edits.filter(({ at }) => at > start);
        if (entry.edits.length === 0) articles.delete(key);
      }
      covered = covered.filter(({ to }) => to > start).map(({ from, to }) => ({ from: Math.max(from, start), to }));
    },
    hours: () => covered.reduce((sum, { from, to }) => sum + (to - from), 0) / HOUR_MS,
    get(wiki, title) {
      const found = articles.get(keyOf(wiki, title));
      return found === undefined ? undefined : countOf(found);
    },
    busy: (edits) => [...articles.values()].filter((entry) => entry.edits.length >= edits).map(countOf),
    get size() {
      return articles.size;
    },
  };
}
