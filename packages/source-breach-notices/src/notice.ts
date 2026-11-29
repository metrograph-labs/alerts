/**
 * The data breach notices, as the two lists give them. An organization sends a notice to the attorney general of a
 * state when a breach exposes the personal data of residents of that state. The lists name organizations, not people.
 *
 * The package keeps only the name of the organization, the dates, the count of residents, the cause and the industry.
 */

import type { CorrelationKey } from "@mark1russell7/alerts";
import { truncate } from "@mark1russell7/text/length";
import { matchKey } from "@mark1russell7/text/search";

/** One day, in milliseconds. */
export const DAY_MS = 86_400_000;

/**
 * The life of the report of a notice: 30 days after the reported date. A notice has no end of its own. The fetch gives
 * no observation for an older notice.
 */
export const NOTICE_LIFE_MS: number = 30 * DAY_MS;

/** The longest name of an organization, in characters. A longer name is cut. */
export const MAX_NAME = 200;

/** The longest text of a cause, an attack type or an industry, in characters. A longer text is cut. */
export const MAX_FIELD = 80;

/** The system of the correlation keys of a notice. */
export const NOTICE_SYSTEM = "data-breach-notice";

/**
 * The length of one window of the reported dates, in days. Each notice gets the key of its window in two series of
 * windows, and the second series starts 15 days later. Thus two notices of one organization within 15 days share a key.
 */
export const REPORT_WINDOW_DAYS = 30;

/** The body of one observation: one notice of one list. */
export interface NoticeBody {
  /** The stable id of the notice: the `id` of Washington, or a key from the name and the dates for California. */
  readonly key: string;
  /** The name of the organization, as the list gives it. */
  readonly organization: string;
  /** The date on which the organization reported the breach, as `YYYY-MM-DD`. */
  readonly reported: string;
  /** The dates of the breach, as `YYYY-MM-DD`, from the earliest to the latest. Absent: the list gives no date. */
  readonly breach?: readonly string[];
  /** The count of the residents of the state that the breach affects. Absent: the list gives no count. */
  readonly residents?: number;
  /** The cause of the breach, as the list names it. */
  readonly cause?: string;
  /** The type of the cyberattack, as the list names it. */
  readonly attack?: string;
  /** The industry of the organization, as the list names it. */
  readonly industry?: string;
}

/** The notices of one answer, and the count of the rows that give no notice. */
export interface NoticesRead {
  readonly notices: readonly NoticeBody[];
  /** The rows with no name, no key or no valid reported date. */
  readonly invalid: number;
}

/** The read of one answer: its notices, or the reason why the answer is not a list of notices. */
export type AnswerRead = ({ readonly ok: true } & NoticesRead) | { readonly ok: false; readonly reason: string; readonly malformed: boolean };

/** This function puts one space for each run of white space, and removes the spaces at the ends. It cuts the text to `max` characters. */
export function cleanText(text: string, max: number = MAX_NAME): string {
  return truncate(text.replace(/\s+/g, " ").trim(), max);
}

/**
 * This function gives the date `YYYY-MM-DD` of a year, a month and a day. A day that does not exist, for example
 * 2026-02-30, gives `undefined`.
 */
export function isoDate(year: number, month: number, day: number): string | undefined {
  if (!Number.isInteger(year) || year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1) return undefined;
  const time = new Date(Date.UTC(year, month - 1, day));
  if (time.getUTCDate() !== day) return undefined;
  return time.toISOString().slice(0, 10);
}

/** The day number of a date `YYYY-MM-DD`: the count of days since 1970-01-01. */
export function dayOf(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

/**
 * The legal forms at the end of a folded name, for example `inc` and `l l c`. One list can write `Contoso, Inc.` and
 * the other `Contoso`, so the key of the name does not keep them.
 */
const LEGAL_FORMS = /(?: (?:inc|incorporated|corp|corporation|co|company|ltd|limited|llc|l l c|llp|l l p|lp|l p|plc|pllc|pc|p c|pa|p a|na|n a))+$/;

/**
 * This function gives the key of the name of an organization: its `matchKey`, with no legal form at its
 * end. A name that is only a legal form keeps it. A name with no letter and no digit gives an empty text.
 */
export function organizationKey(name: string): string {
  const folded = matchKey(name);
  const bare = folded.replace(LEGAL_FORMS, "");
  return bare === "" ? folded : bare;
}

/**
 * This function gives the correlation keys of a notice. A notice that one organization sends to two states gives a
 * shared key, thus the merge puts the two reports in one incident.
 *
 * - The first key holds the name and the first date of the breach, when the list gives one.
 * - Two keys hold the name and the window of the reported date in each series of windows (`REPORT_WINDOW_DAYS`).
 *
 * Two notices of one organization within 15 days share a key. Two notices more than 30 days apart share only a first date
 * of a breach. A name that folds to an empty text gives no key.
 */
export function noticeCorrelation(notice: Pick<NoticeBody, "organization" | "reported" | "breach">): readonly CorrelationKey[] {
  const name = organizationKey(notice.organization);
  if (name === "") return [];
  const day = dayOf(notice.reported);
  const half = REPORT_WINDOW_DAYS / 2;
  const first = notice.breach?.[0];
  return [
    ...(first === undefined ? [] : [{ system: NOTICE_SYSTEM, id: `${name}/breach:${first}` }]),
    { system: NOTICE_SYSTEM, id: `${name}/reported:a${String(Math.floor(day / REPORT_WINDOW_DAYS))}` },
    { system: NOTICE_SYSTEM, id: `${name}/reported:b${String(Math.floor((day + half) / REPORT_WINDOW_DAYS))}` },
  ];
}

/** The pattern of a date `YYYY-MM-DD`. */
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** This function tells if a text is a valid date `YYYY-MM-DD`. */
function isDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  return isoDate(year, month, day) === value;
}

/** This function tells if a value is a valid notice body. */
export function isNoticeBody(value: Record<string, unknown>): value is Record<string, unknown> & NoticeBody {
  const text = (name: string): boolean => value[name] === undefined || (typeof value[name] === "string" && value[name] !== "");
  const breach = value["breach"];
  const residents = value["residents"];
  return (
    ["key", "organization"].every((name) => typeof value[name] === "string" && value[name] !== "") &&
    isDate(value["reported"]) &&
    (breach === undefined || (Array.isArray(breach) && breach.length > 0 && breach.every(isDate))) &&
    (residents === undefined || (typeof residents === "number" && Number.isSafeInteger(residents) && residents >= 0)) &&
    ["cause", "attack", "industry"].every(text)
  );
}
