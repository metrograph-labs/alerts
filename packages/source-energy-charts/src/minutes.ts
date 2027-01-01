/**
 * This module makes the complete minutes of a series with one value for each second. The reader of the API and the reader
 * of the hourly file use it, so a minute has one form from each server.
 */
import type { Instant } from "@mark1russell7/alerts";

import { MINUTE_MS, SECONDS } from "./map.ts";

/** One minute: its start, and the value of each second at its index. A second with no value holds `null`. */
export type Minute = readonly [start: Instant, values: readonly (number | null)[]];

/**
 * This function gives the complete minutes of the rows, in time order. A complete minute starts at `from` or after, and its
 * last second is at `until` or before. Two rows of one second keep the last row.
 */
export function completeMinutes(rows: Iterable<readonly [time: Instant, value: number | null]>, from: Instant, until: Instant): readonly Minute[] {
  const minutes = new Map<Instant, (number | null)[]>();
  for (const [time, value] of rows) {
    const minute = Math.floor(time / MINUTE_MS) * MINUTE_MS;
    const values = minutes.get(minute) ?? Array.from({ length: SECONDS }, (): number | null => null);
    values[(time - minute) / 1000] = value;
    minutes.set(minute, values);
  }
  // A minute that starts before `from` is a part of a minute: the query or the data starts in it.
  return [...minutes].filter(([minute]) => minute >= from && minute + MINUTE_MS - 1000 <= until).sort(([a], [b]) => a - b);
}
