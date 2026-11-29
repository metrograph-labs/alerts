/**
 * The reader of the list of the California attorney general. The path `/privacy/databreach/list-export` gives a CSV
 * text of all notices, the newest first. Each row has three columns: the name of the organization, the dates of the
 * breach and the reported date. Each date has the form `MM/DD/YYYY`. A row can give several dates of the breach, or none.
 */

import { errorMessage } from "@mark1russell7/text";
import { matchKey } from "@mark1russell7/text/search";
import { parseCsv } from "@procedures/json/csv";

import { cleanText, isoDate, type AnswerRead, type NoticeBody } from "./notice.ts";

/** The columns of the CSV text, in a folded form: one space for each run of white space, and lower case. */
export const CALIFORNIA_COLUMNS = {
  organization: "organization name",
  breach: "date(s) of breach (if known)",
  reported: "reported date",
} as const;

/** The pattern of one date of the list: `MM/DD/YYYY`. */
const DATE_PATTERN = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

/** This function reads one date `MM/DD/YYYY` of the list as `YYYY-MM-DD`, or gives `undefined`. */
export function readUsDate(text: string): string | undefined {
  const match = DATE_PATTERN.exec(text.trim());
  if (match === null) return undefined;
  const [month, day, year] = match.slice(1).map(Number) as [number, number, number];
  return isoDate(year, month, day);
}

/**
 * This function reads the dates of the breach of one row: a list of dates with a comma between two dates. It gives the
 * valid dates from the earliest to the latest, each one time. An empty field or a field with no valid date gives `undefined`.
 */
export function readBreachDates(text: string): readonly string[] | undefined {
  const dates = [
    ...new Set(
      text
        .split(",")
        .map(readUsDate)
        .filter((date) => date !== undefined),
    ),
  ].sort();
  return dates.length === 0 ? undefined : dates;
}

/** This function gives the folded form of the name of a column: one space for each run of white space, and lower case. */
function columnOf(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLowerCase();
}

/** The index of each column of the list in a row. */
type Columns = Readonly<Record<keyof typeof CALIFORNIA_COLUMNS, number>>;

/**
 * This function gives the notice of one row, or `undefined` for a row with no name or no valid reported date. The key
 * holds the reported date, the folded name and the dates of the breach. The list gives no id.
 */
function noticeOf(row: readonly string[], columns: Columns): NoticeBody | undefined {
  const organization = cleanText(row[columns.organization] ?? "");
  const reported = readUsDate(row[columns.reported] ?? "");
  const breach = readBreachDates(row[columns.breach] ?? "");
  const folded = matchKey(organization);
  if (folded === "" || reported === undefined) return undefined;
  const key = `${reported}/${folded}/${(breach ?? []).join(",")}`;
  return { key, organization, reported, ...(breach === undefined ? {} : { breach }) };
}

/**
 * This function reads one answer of California. A body that does not end with a line break is cut. A body that is not
 * CSV, or a CSV text with no column of the list, is not a list of notices. Two equal rows give one notice.
 */
export function readCalifornia(body: string): AnswerRead {
  if (!body.endsWith("\n")) return { ok: false, reason: "the body does not end with a line break", malformed: true };
  let rows: string[][];
  try {
    rows = parseCsv(body);
  } catch (error) {
    return { ok: false, reason: `the body is not CSV: ${errorMessage(error)}`, malformed: true };
  }
  const header = (rows[0] ?? []).map(columnOf);
  const columns = { organization: header.indexOf(CALIFORNIA_COLUMNS.organization), breach: header.indexOf(CALIFORNIA_COLUMNS.breach), reported: header.indexOf(CALIFORNIA_COLUMNS.reported) };
  if (Object.values(columns).some((index) => index < 0)) return { ok: false, reason: "the CSV text has no column of the list", malformed: false };
  const notices = new Map<string, NoticeBody>();
  let invalid = 0;
  for (const row of rows.slice(1)) {
    const notice = noticeOf(row, columns);
    if (notice === undefined) invalid += 1;
    else if (!notices.has(notice.key)) notices.set(notice.key, notice);
  }
  return { ok: true, notices: [...notices.values()], invalid };
}
