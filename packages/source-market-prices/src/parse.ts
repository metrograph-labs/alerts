/** The readers of the answers of the three providers. Each reader gives the points of each series by the code of the series. */

import { isRecord, numberOf, recordOf, textOf } from "@mark1russell7/optional/read";

import type { Point } from "./rule.ts";

/** The points of each series, in the order of the days. */
export type SeriesPoints = ReadonlyMap<string, readonly Point[]>;

/** The read of one answer: the points, `cut` for a body that does not parse, or `other` for a body in a different format. */
export type AnswerRead = { readonly points: SeriesPoints; readonly invalid: number } | "cut" | "other";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** This function groups rows into series, and sorts each series by its day. A day with two rows keeps the last row. */
function group(rows: Iterable<{ readonly code: string; readonly day: string; readonly value: number } | undefined>): AnswerRead {
  const series = new Map<string, Map<string, number>>();
  let invalid = 0;
  for (const row of rows) {
    if (row === undefined || !DAY.test(row.day) || !Number.isFinite(row.value)) {
      invalid += 1;
      continue;
    }
    const days = series.get(row.code) ?? new Map<string, number>();
    days.set(row.day, row.value);
    series.set(row.code, days);
  }
  return { points: new Map([...series].map(([code, days]) => [code, [...days].sort(([a], [b]) => (a < b ? -1 : 1))])), invalid };
}

/** This function parses a JSON body. A body that is not JSON gives `undefined`. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** This function reads the exchange rates of Frankfurter: an array of `{ date, base, quote, rate }`. */
export function readRates(body: string): AnswerRead {
  const rows = parseJson(body);
  if (rows === undefined) return "cut";
  if (!Array.isArray(rows)) return "other";
  return group(
    rows.map((row: unknown) => {
      const [day, code, value] = [textOf(row, "date"), textOf(row, "quote"), numberOf(row, "rate")];
      return day === undefined || code === undefined || value === undefined || textOf(row, "base") !== "USD" ? undefined : { code, day, value };
    }),
  );
}

/** The first line of the history of the volatility index. */
export const VIX_HEADER = "DATE,OPEN,HIGH,LOW,CLOSE";

/** The count of the newest days of the volatility index that the source reads: approximately one year. */
export const VIX_DAYS = 260;

/** This function reads the history of the volatility index: one line for each day, with the day as MM/DD/YYYY. The value is the close. */
export function readVix(body: string): AnswerRead {
  const lines = body.split(/\r?\n/);
  if (lines[0]?.trim() !== VIX_HEADER) return "other";
  // A whole file ends with a line break. A cut file ends in a line.
  if (lines.at(-1) !== "") return "cut";
  return group(
    lines
      .slice(1, -1)
      .slice(-VIX_DAYS)
      .map((line) => {
        const match = /^(\d{2})\/(\d{2})\/(\d{4}),[^,]*,[^,]*,[^,]*,(\d+(?:\.\d+)?)\s*$/.exec(line);
        return match === null ? undefined : { code: "VIX", day: `${match[3] as string}-${match[1] as string}-${match[2] as string}`, value: Number(match[4]) };
      }),
  );
}

/** This function reads one answer of the API of EIA: `response.data`, with a value that is a number or a text. A row with no value is not a fault. */
export function readEia(body: string): AnswerRead {
  const parsed = parseJson(body);
  if (parsed === undefined) return "cut";
  const rows = recordOf(parsed, "response")?.["data"];
  if (!Array.isArray(rows)) return "other";
  return group(
    rows
      .filter((row: unknown) => !isRecord(row) || (row["value"] !== null && row["value"] !== undefined))
      .map((row: unknown) => {
        const [day, code] = [textOf(row, "period"), textOf(row, "series")];
        const text = textOf(row, "value");
        const value = numberOf(row, "value") ?? (text === undefined ? Number.NaN : Number(text));
        return day === undefined || code === undefined ? undefined : { code, day, value };
      }),
  );
}
