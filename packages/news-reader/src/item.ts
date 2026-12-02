/**
 * The records of the news reader: a news item that a feed gives, and the reading of the item. A reading has a kind code
 * of the core taxonomy, a place and a probability. Thus news goes into the same merge as the official warnings.
 */
import type { Instant, Position } from "@mark1russell7/alerts";

/** One news item of a feed, as the source of news items gives it. */
export interface NewsItem {
  /** The identifier of the item in its feed. */
  readonly id: string;
  /** The title of the item. */
  readonly title: string;
  /** The text of the item, or a summary of it. A feed with only titles has no text. */
  readonly text?: string;
  /** The address of the item. */
  readonly url: string;
  /** The time that the feed gives as the publication time. */
  readonly published: Instant;
  /** The language tag of the item (BCP 47), for example `en`. */
  readonly language?: string;
  /** The identifier of the feed. */
  readonly feed: string;
}

/** The effort level of a model call. A low effort costs less and gives less thought. */
export type Effort = "low" | "medium" | "high";

/** The name of the step that decided a reading: `rules` for the free rules, or the name of a model rung. */
export type Decider = string;

/** The reading of one news item. */
export interface NewsReading {
  /** The identifier of the news item. */
  readonly item: string;
  /** The kind code of the event, from the core taxonomy. */
  readonly kind: string;
  /** The place of the event as free text, as the item names it. An item with no place has no value. */
  readonly place?: string;
  /** The point of the place (WGS 84, longitude then latitude), when the reader knows it. */
  readonly point?: Position;
  /** The probability from 0 to 1 that the item reports a real event of the kind at this time. */
  readonly probability: number;
  /** The step that decided the reading. */
  readonly decider: Decider;
  /** A short reason for the reading. */
  readonly reason: string;
}
