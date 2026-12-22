/**
 * The burst rule: one subject gets human edits in many languages, at a much higher rate than its normal rate. Wikidata joins the
 * articles of one subject: an item of Wikidata has the title of the article in each language.
 *
 * The limits are a first choice. No study of past events supports them at this time.
 */

import type { ArticleCount, EditWindow } from "./edits.ts";

/** The fewest languages with an edit in the window. */
export const MIN_LANGUAGES = 3;

/** The fewest different editors in the window. */
export const MIN_EDITORS = 5;

/** The fewest edits in one hour, as a multiple of the normal rate. */
export const MIN_RATIO = 10;

/** The lowest normal rate of one article: one edit in 30 days. An article with no known edit has this rate. */
export const MIN_BASE_PER_HOUR: number = 1 / (30 * 24);

/** The edits and the editors of one article that start a search for its item. */
export const LOOKUP = { edits: 3, editors: 2 } as const;

/** One item of Wikidata, with its articles. */
export interface Item {
  /** The id, for example `Q7944`. */
  readonly id: string;
  /** The English label, or the title of one article. */
  readonly label: string;
  /** The title of the article of each wiki, by the id of the wiki. */
  readonly titles: ReadonlyMap<string, string>;
}

/** The activity of one item in the window. */
export interface Activity {
  readonly item: Item;
  readonly edits: number;
  readonly editors: number;
  readonly languages: number;
  /** The article with the most edits. Its history gives the normal rate. */
  readonly main: ArticleCount;
}

/** This function gives the activity of one item, or `undefined` when the window has no edit of its articles. */
export function activityOf(item: Item, window: EditWindow): Activity | undefined {
  const counts = [...item.titles].flatMap(([wiki, title]) => window.get(wiki, title) ?? []);
  const [first, ...others] = counts;
  if (first === undefined) return undefined;
  return {
    item,
    edits: counts.reduce((sum, { edits }) => sum + edits, 0),
    editors: new Set(counts.flatMap(({ editors }) => [...editors])).size,
    languages: counts.length,
    main: others.reduce((most, count) => (count.edits > most.edits ? count : most), first),
  };
}

/** This function tells if an activity is wide: many languages and many editors. Only a wide activity needs its normal rate. */
export function isWide(activity: Activity): boolean {
  return activity.languages >= MIN_LANGUAGES && activity.editors >= MIN_EDITORS;
}

/** The rate of one item against its normal rate, in edits for each hour. */
export interface Rate {
  readonly perHour: number;
  readonly normal: number;
}

/**
 * This function compares the rate of an activity with its normal rate. The normal rate of the main article counts for each language.
 * The main article has the most edits, so this normal rate is usually too high, and the rule then gives fewer bursts.
 *
 * @param hours - the covered part of the window, in hours
 * @param mainPerHour - the normal rate of the main article
 */
export function rateOf(activity: Activity, hours: number, mainPerHour: number): Rate {
  return { perHour: activity.edits / hours, normal: Math.max(mainPerHour, MIN_BASE_PER_HOUR) * activity.languages };
}

/** This function tells if a rate is a burst. */
export function isBurst({ perHour, normal }: Rate): boolean {
  return perHour >= normal * MIN_RATIO;
}
