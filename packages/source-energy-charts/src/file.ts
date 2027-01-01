/**
 * The cover of the API: the hourly files of the frequency chart of Energy-Charts (`www.energy-charts.info`). The files come
 * from the same meter as the API, and from a different server. On 2027-01-01 the web server answered while the gateway of
 * the API gave `504`.
 *
 * The name of a file has an hour `H` in UTC. The file holds the seconds from `H` less 45 minutes to `H` plus 30 minutes. Thus
 * two files share 15 minutes. The server writes the current file again each minute (`fixtures/README.md`).
 */
import type { Instant } from "@mark1russell7/alerts";
import { MALFORMED_BODY, type BadDocument, type ParsedDocument } from "@mark1russell7/alerts-fetch";
import { isRecord } from "@mark1russell7/optional/read";

import { MINUTE_MS } from "./map.ts";
import { completeMinutes, type Minute } from "./minutes.ts";

/** The base URL of the web server of Energy-Charts. */
export const ENERGY_CHARTS_FILE_BASE_URL = "https://www.energy-charts.info";

/** The time from the name of a file to its last second. */
const FILE_END_MS: number = 30 * MINUTE_MS;

/** The document that a body is when it is not the hourly file of the frequency. */
const NOT_THE_SERIES: BadDocument = { ok: false, kind: "server", message: "the body is not the hourly file of the grid frequency: its format changed" };

/**
 * This function gives the path of the file with the seconds before the time `now`. Each file holds the 15 minutes before its
 * first use, so one file is enough for the minutes of one query.
 */
export function filePath(now: Instant): string {
  const hour = new Date(now + FILE_END_MS).toISOString().slice(0, 13).replace(/[-T]/g, "_");
  return `/charts/frequency/data/de/day_${hour}.json`;
}

/** This function tells if a part of the file is the series of the grid frequency of the meter. */
function isFrequency(part: unknown): part is Readonly<Record<string, unknown>> {
  if (!isRecord(part)) return false;
  const names: unknown = part["name"];
  const first: unknown = Array.isArray(names) ? names[0] : undefined;
  const name = isRecord(first) ? first["en"] : undefined;
  return typeof name === "string" && name.startsWith("Frequency");
}

/**
 * This function reads the complete minutes of a file. The times of the file are whole seconds of the Unix time, in
 * milliseconds. The file of the current hour can end with values of `null`, because those seconds have no value yet. Thus the
 * last second with a value is the end of the data.
 */
export function readFile(body: string): ParsedDocument<readonly Minute[]> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return MALFORMED_BODY;
  }
  const series = Array.isArray(parsed) ? parsed.find(isFrequency) : undefined;
  if (series === undefined || series["xAxisFormat"] !== "unixTime" || series["timeZone"] !== "UTC") return NOT_THE_SERIES;
  const [times, values] = [series["xAxisValues"] as unknown, series["data"] as unknown];
  if (!Array.isArray(times) || !Array.isArray(values) || times.length !== values.length) return NOT_THE_SERIES;
  const rows: [Instant, number | null][] = [];
  let from = Number.POSITIVE_INFINITY;
  let until = Number.NEGATIVE_INFINITY;
  for (const [index, time] of (times as readonly unknown[]).entries()) {
    const value = (values as readonly unknown[])[index];
    if (typeof time !== "number" || !Number.isSafeInteger(time) || time % 1000 !== 0) return NOT_THE_SERIES;
    if (value !== null && typeof value !== "number") return NOT_THE_SERIES;
    rows.push([time, value]);
    from = Math.min(from, time);
    if (value !== null) until = Math.max(until, time);
  }
  // A minute with no value is a gap that the meter can fill later. It stays missing, thus the next queries ask for it again.
  return { ok: true, value: completeMinutes(rows, from, until).filter(([, seconds]) => seconds.some((value) => value !== null)) };
}
