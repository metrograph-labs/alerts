/**
 * The CAP 1.2 values (OASIS CAP 1.2, section 3.2) and the readers of the texts of a CAP message. The
 * readers give the values of each list, the times and the lists that CAP separates with spaces. A source that gets
 * the same values in a different form, for example in JSON, uses these readers too.
 */

import { readTime } from "@mark1russell7/optional/read";
import { quoted } from "./quote.ts";
import type { Category, Certainty, Instant, Operation, ProblemSink, ResponseType, Severity, Status, Urgency } from "@mark1russell7/alerts";

/** The CAP status values, in lower case. */
export const CAP_STATUS: ReadonlySet<Status> = new Set<Status>(["actual", "exercise", "system", "test", "draft"]);

/** The CAP message types that give a report, in lower case. */
export const CAP_OPERATIONS: ReadonlySet<Operation> = new Set<Operation>(["alert", "update", "cancel"]);

/** The CAP message types that are not alerts. They give no report, and the map gives one skip for each. */
export const CAP_NOT_ALERTS: ReadonlySet<string> = new Set(["ack", "error"]);

/** The CAP severity values, in lower case. */
export const CAP_SEVERITY: ReadonlySet<Severity> = new Set<Severity>(["extreme", "severe", "moderate", "minor", "unknown"]);

/** The CAP urgency values, in lower case. */
export const CAP_URGENCY: ReadonlySet<Urgency> = new Set<Urgency>(["immediate", "expected", "future", "past", "unknown"]);

/** The CAP certainty values, in lower case. */
export const CAP_CERTAINTY: ReadonlySet<Certainty> = new Set<Certainty>(["observed", "likely", "possible", "unlikely", "unknown"]);

/**
 * The deprecated CAP certainty values, in lower case, with their equivalents. CAP 1.2 (section 3.2.2) treats
 * "Very Likely" of CAP 1.0 as "Likely".
 */
export const CAP_CERTAINTY_ALIASES: ReadonlyMap<string, Certainty> = new Map<string, Certainty>([["very likely", "likely"]]);

/** The band of the probability of one CAP certainty value. */
export interface CertaintyBand {
  /** The definition of the value in CAP 1.2, word for word. */
  readonly text: string;
  /** The lowest probability of the band, from 0 to 1. */
  readonly low: number;
  /** True when the band does not include `low`. */
  readonly lowOpen: boolean;
  /** The highest probability of the band, from 0 to 1. The band includes it. */
  readonly high: number;
  /** True when CAP gives the edges with `~`. Then each edge is approximate. */
  readonly approximate: boolean;
}

/** The document and the section of `CAP_CERTAINTY_BANDS`. */
export const CAP_CERTAINTY_SOURCE = {
  document: "OASIS Common Alerting Protocol Version 1.2, OASIS Standard, 1 July 2010",
  section: "3.2.2, the element certainty of the info element",
  url: "https://docs.oasis-open.org/emergency/cap/v1.2/CAP-v1.2-os.html",
} as const;

/**
 * The band of the probability of each CAP certainty value (`CAP_CERTAINTY_SOURCE`). The texts are the
 * code values of CAP 1.2. "Observed" occurred or continues, so its band is 1. "Possible" is not
 * "Unlikely" (approximately 0), so its band does not include 0. "Unknown" gives no information, so its band
 * is 0 to 1. `CAP_CERTAINTY_ALIASES` reads the value "Very Likely" of CAP 1.0 as "Likely".
 */
export const CAP_CERTAINTY_BANDS: Readonly<Record<Certainty, CertaintyBand>> = {
  observed: { text: "Determined to have occurred or to be ongoing", low: 1, lowOpen: false, high: 1, approximate: false },
  likely: { text: "Likely (p > ~50%)", low: 0.5, lowOpen: true, high: 1, approximate: true },
  possible: { text: "Possible but not likely (p <= ~50%)", low: 0, lowOpen: true, high: 0.5, approximate: true },
  unlikely: { text: "Not expected to occur (p ~ 0)", low: 0, lowOpen: false, high: 0, approximate: true },
  unknown: { text: "Certainty unknown", low: 0, lowOpen: false, high: 1, approximate: false },
};

/** The CAP response types, in lower case. */
export const CAP_RESPONSES: ReadonlySet<ResponseType> = new Set<ResponseType>([
  "shelter",
  "evacuate",
  "prepare",
  "execute",
  "avoid",
  "monitor",
  "assess",
  "allclear",
  "none",
]);

/** The CAP categories, in lower case. The core adds categories that CAP does not have. */
export const CAP_CATEGORIES: ReadonlySet<Category> = new Set<Category>([
  "geo",
  "met",
  "safety",
  "security",
  "rescue",
  "fire",
  "health",
  "env",
  "transport",
  "infra",
  "cbrne",
  "other",
]);

/**
 * A time with a zone. CAP 1.2 gives `2026-11-08T13:23:00-06:00`. The reader also takes `Z` and parts
 * of a second, because the NWS API and other sources give them.
 */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** The end of a day, `24:00:00`. XML Schema permits it in a time, and it is the first instant of the next day. */
const END_OF_DAY = /T24:00(?=(?::00(?:\.0+)?)?(?:Z|[+-]))/;

/** One day in milliseconds. */
const DAY_MS = 86_400_000;

/**
 * This function reads a time of a message. An absent time gives `undefined`, and a bad time is a lossy problem.
 *
 * A date that does not exist, for example 30 February, is a bad time. `24:00:00` is a good time: it is the first instant of the next day.
 * With a refusal of it, an alert loses its end.
 */
export function capTime(value: unknown, path: string, problems: ProblemSink): Instant | undefined {
  if (value === null || value === undefined) return undefined;
  const text = typeof value === "string" && ISO_TIME.test(value) ? value : undefined;
  const midnight = text?.replace(END_OF_DAY, "T00:00");
  const time = midnight === undefined ? undefined : readTime(midnight);
  if (time === undefined) problems.add(path, `the time ${quoted(value)} is not an ISO 8601 time with a zone`);
  return time === undefined || midnight === text ? time : time + DAY_MS;
}

/** This function tells if a text is a value of a CAP list of values. */
export const isCapValue = <T extends string>(allowed: ReadonlySet<T>, text: string): text is T => (allowed as ReadonlySet<string>).has(text);

/**
 * This function reads one value of a CAP list of values, in lower case. In CAP 1.2, each element of
 * these lists is necessary. So an unknown value and an absent value are lossy problems, and the function
 * gives the fallback. The set of the values gives the type of the result, and the fallback is a value of the set.
 */
export function capValue<T extends string>(value: unknown, allowed: ReadonlySet<T>, fallback: NoInfer<T>, path: string, problems: ProblemSink): T {
  const text = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  if (text !== undefined && isCapValue(allowed, text)) return text;
  if (value !== null && value !== undefined && text !== "") problems.add(path, `the value ${quoted(value)} is not known: the map uses ${fallback}`);
  else problems.add(path, `the value is absent: the map uses ${fallback}`);
  return fallback;
}

/**
 * This function reads the certainty of a CAP `info` block. A deprecated value gives its equivalent, with no problem.
 * Each other value goes through `capValue`, with the fallback `unknown`.
 */
export function capCertainty(value: unknown, path: string, problems: ProblemSink): Certainty {
  const alias = typeof value === "string" ? CAP_CERTAINTY_ALIASES.get(value.trim().toLowerCase()) : undefined;
  return alias ?? capValue(value, CAP_CERTAINTY, "unknown", path, problems);
}

/**
 * This function splits a CAP list that uses spaces as separators: `addresses` and `incidents`. An item
 * with spaces is in double quotes. A quote with no end goes to the end of the text.
 */
export function capList(text: string | undefined): string[] {
  if (text === undefined) return [];
  const items: string[] = [];
  let at = 0;
  while (at < text.length) {
    const char = text[at] as string;
    if (/\s/.test(char)) {
      at += 1;
    } else if (char === '"') {
      const end = text.indexOf('"', at + 1);
      const stop = end < 0 ? text.length : end;
      const item = text.slice(at + 1, stop);
      if (item !== "") items.push(item);
      at = stop + 1;
    } else {
      let stop = at;
      while (stop < text.length && !/\s/.test(text[stop] as string)) stop += 1;
      items.push(text.slice(at, stop));
      at = stop;
    }
  }
  return items;
}
