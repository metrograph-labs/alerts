/**
 * The reader of the list of the Washington attorney general: the dataset `sb4j-ca4h` of data.wa.gov, through the Socrata
 * API. The answer is a JSON array of rows, the newest first. The reader reads only the fields `id`, `name`,
 * `datesubmitted`, `datestart`, `dateend`, `washingtoniansaffected`, `databreachcause`, `cyberattacktype` and `industrytype`.
 */

import { isRecord, textOf } from "@mark1russell7/optional/read";

import { cleanText, isoDate, MAX_FIELD, type AnswerRead, type NoticeBody } from "./notice.ts";

/** The pattern of a date of Socrata: a floating time with no zone, for example `2026-11-14T00:00:00.000`. */
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)?$/;

/** This function reads one date of Socrata as `YYYY-MM-DD`, or gives `undefined`. The time of the day is not kept. */
export function readSocrataDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = DATE_PATTERN.exec(value.trim());
  if (match === null) return undefined;
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  return isoDate(year, month, day);
}

/** This function reads a count of residents, or gives `undefined`. The count is an integer of 0 or more, as a text or as a JSON number. */
export function readCount(value: unknown): number | undefined {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,12}$/.test(text)) return undefined;
  return Number(text);
}

/** This function gives the clean text of a field of a row, or `undefined` for a field that is not a text or is empty. */
function fieldText(row: Record<string, unknown>, key: string): string | undefined {
  const text = cleanText(textOf(row, key) ?? "", MAX_FIELD);
  return text === "" ? undefined : text;
}

/** This function gives the notice of one row, or `undefined` for a row with no id, no name or no valid submitted date. */
function noticeOf(row: Record<string, unknown>): NoticeBody | undefined {
  const id = typeof row["id"] === "string" || typeof row["id"] === "number" ? String(row["id"]).trim() : "";
  const organization = typeof row["name"] === "string" ? cleanText(row["name"]) : "";
  const reported = readSocrataDate(row["datesubmitted"]);
  if (id === "" || organization === "" || reported === undefined) return undefined;
  const dates = [readSocrataDate(row["datestart"]), readSocrataDate(row["dateend"])].filter((date) => date !== undefined);
  const breach = [...new Set(dates)].sort();
  const residents = readCount(row["washingtoniansaffected"]);
  const cause = fieldText(row, "databreachcause");
  const attack = fieldText(row, "cyberattacktype");
  const industry = fieldText(row, "industrytype");
  return {
    key: id,
    organization,
    reported,
    ...(breach.length === 0 ? {} : { breach }),
    ...(residents === undefined ? {} : { residents }),
    ...(cause === undefined ? {} : { cause }),
    ...(attack === undefined ? {} : { attack }),
    ...(industry === undefined ? {} : { industry }),
  };
}

/** This function reads one answer of Washington. A body that is not JSON, or not an array, is not a list of notices. */
export function readWashington(body: string): AnswerRead {
  let rows: unknown;
  try {
    rows = JSON.parse(body);
  } catch {
    return { ok: false, reason: "the body is not JSON", malformed: true };
  }
  if (!Array.isArray(rows)) return { ok: false, reason: "the body is not an array of rows", malformed: false };
  const notices = new Map<string, NoticeBody>();
  let invalid = 0;
  for (const row of rows) {
    const notice = isRecord(row) ? noticeOf(row) : undefined;
    if (notice === undefined) invalid += 1;
    else if (!notices.has(notice.key)) notices.set(notice.key, notice);
  }
  return { ok: true, notices: [...notices.values()], invalid };
}
