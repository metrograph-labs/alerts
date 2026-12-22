/**
 * This module reads the count and the bytes of each type of event from a copy of a live log. The result has the form of
 * `LIVE_TYPES`, thus a new read of a live log replaces the values of the seed. It gives only counts and byte sizes, and
 * no text of an event.
 */
import type { Instant } from "@mark1russell7/alerts";
import { openDatabase } from "@mark1russell7/sqlite";
import { LIVE_MIX, type TypeCount } from "./seed-store.ts";

const DAY = 86_400_000;

/** The read of the types of a log in one window of time. */
export interface LiveTypes {
  /** The start of the window. The window has the events after this time. */
  readonly start: Instant;
  /** The end of the window: the time of the last event of the log. */
  readonly end: Instant;
  /** This value tells if the log starts after the start of the window. Then the counts are for less time than the window. */
  readonly short: boolean;
  /** The count and the JSON length of the events of each type, with the largest type first. */
  readonly types: Readonly<Record<string, TypeCount>>;
}

/**
 * This function reads the types of the last days of a log. It opens the file read-only. Give a copy of a live log
 * (`VACUUM INTO`), because the read takes a long time on a large file.
 *
 * @param path - The path of the copy of `runtime.sqlite`.
 * @param days - The days of the window. The default is the days of `LIVE_MIX`, thus the counts compare to `LIVE_TYPES`.
 */
export function readLiveTypes(path: string, days: number = LIVE_MIX.days): LiveTypes {
  if (!(Number.isFinite(days) && days > 0)) throw new RangeError(`The days of the window are ${String(days)}, not a number above 0.`);
  const db = openDatabase(path, { readOnly: true });
  try {
    const span = db.prepare("SELECT min(at) AS first, max(at) AS last FROM events").get() as { first: string | null; last: string | null };
    if (span.first === null || span.last === null) throw new Error("The log has no event.");
    // The column `at` is an ISO 8601 text of a fixed length in UTC, thus the order of the texts is the order of the times.
    const end = Date.parse(span.last);
    const start = end - days * DAY;
    const rows = db
      .prepare("SELECT type, count(*) AS count, sum(length(body)) AS bytes FROM events WHERE at > ? GROUP BY type ORDER BY bytes DESC, type")
      .all(new Date(start).toISOString()) as unknown as readonly { readonly type: string; readonly count: number; readonly bytes: number }[];
    return { start, end, short: Date.parse(span.first) > start, types: Object.fromEntries(rows.map(({ type, count, bytes }) => [type, { count, bytes }])) };
  } finally {
    db.close();
  }
}

/**
 * This function gives the ratio of each type between a read and a base, for example `LIVE_TYPES`. A type that the base
 * does not have gets no ratio.
 */
export function typeRatios(read: Readonly<Record<string, TypeCount>>, base: Readonly<Record<string, TypeCount>>): Readonly<Record<string, number>> {
  return Object.fromEntries(Object.entries(base).flatMap(([type, { count }]) => (count > 0 ? [[type, (read[type]?.count ?? 0) / count]] : [])));
}
