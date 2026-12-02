/**
 * The parser of one halt: the values of the fields of an item of the feed. The dates of the feed are in the form
 * `MM/DD/YYYY`, and the times are in the form `HH:MM:SS`, with or without milliseconds. Each date and time is a wall
 * time in the time zone of the US markets (`MARKET_ZONE`).
 */

import type { Instant, MapProblem } from "@mark1russell7/alerts";
import { firstInstantOf } from "@mark1russell7/algebra/clock";

import { readReasonCode, type ReasonCode } from "./codes.ts";
import type { RawItem } from "./feed.ts";

/** The time zone of the dates and times of the feed. */
export const MARKET_ZONE = "America/New_York";

/** One halt, as `readHalt` reads it. */
export interface Halt {
  /** The symbol of the security. A market-wide halt has no symbol. */
  readonly symbol?: string;
  readonly issueName?: string;
  /** The market of the security, for example `NASDAQ`, `NYSE` or `AMEX`. */
  readonly market?: string;
  readonly reason: ReasonCode;
  /** The date of the halt, in the form `YYYY-MM-DD`. */
  readonly haltDate: string;
  /** The time of the halt, in the form `HH:MM:SS.mmm`. */
  readonly haltTime: string;
  /** The instant of the halt. */
  readonly halted: Instant;
  /** The pause threshold price of a volatility pause, as the feed gives it. */
  readonly pauseThresholdPrice?: string;
  /** The date of the resumption, in the form `YYYY-MM-DD`. */
  readonly resumptionDate?: string;
  /** The instant at which the quotes start again. */
  readonly quotesResume?: Instant;
  /** The instant at which the trades start again. The halt ends at this instant. */
  readonly tradesResume?: Instant;
}

/** A civil date. */
interface CivilDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** A wall time. */
interface WallTime {
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
}

const DATE_PATTERN = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const TIME_PATTERN = /^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/;

/** This function reads a date of the form `MM/DD/YYYY`. A date that is not in the calendar gives `undefined`. */
export function readDate(text: string | undefined): CivilDate | undefined {
  const match = DATE_PATTERN.exec(text ?? "");
  if (match === null) return undefined;
  const [month, day, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day ? { year, month, day } : undefined;
}

/** This function reads a time of the form `HH:MM:SS` or `HH:MM:SS.mmm`. A time that is not on the clock gives `undefined`. */
export function readTime(text: string | undefined): WallTime | undefined {
  const match = TIME_PATTERN.exec(text ?? "");
  if (match === null) return undefined;
  const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const millisecond = match[4] === undefined ? 0 : Number(match[4].padEnd(3, "0"));
  return hour < 24 && minute < 60 && second < 60 ? { hour, minute, second, millisecond } : undefined;
}

const two = (value: number): string => String(value).padStart(2, "0");

/** This function gives the text of a date in the form `YYYY-MM-DD`. */
export function dateText(date: CivilDate): string {
  return `${String(date.year)}-${two(date.month)}-${two(date.day)}`;
}

/** This function gives the text of a time in the form `HH:MM:SS.mmm`. */
export function timeText(time: WallTime): string {
  return `${two(time.hour)}:${two(time.minute)}:${two(time.second)}.${String(time.millisecond).padStart(3, "0")}`;
}

/** This function gives the instant of a wall time in the market time zone, or `undefined` for a wall time that the clock skips. */
export function marketInstant(date: CivilDate, time: WallTime): Instant | undefined {
  return firstInstantOf(Date.UTC(date.year, date.month - 1, date.day, time.hour, time.minute, time.second, time.millisecond), MARKET_ZONE);
}

/** The result of `readHalt`: the halt and the problems of its fields. A halt with no valid date and time is absent. */
export interface HaltRead {
  readonly halt?: Halt;
  readonly problems: readonly MapProblem[];
}

/**
 * This function reads one halt from the texts of its fields. It does not throw. A halt of a security needs a symbol. Each
 * halt needs a valid date and time. A resumption time with a bad date or time gives a lossy problem, and the halt stays
 * open. An unknown reason code stays as an `other` code with its text.
 */
export function readHalt(item: RawItem, scope: "security" | "market-wide"): HaltRead {
  const problems: MapProblem[] = [];
  const fatal = (path: string, message: string): HaltRead => ({ problems: [...problems, { path, message, fatal: true }] });
  const lossy = (path: string, message: string): void => {
    problems.push({ path, message, fatal: false, lossy: true });
  };
  const symbol = item.IssueSymbol;
  if (scope === "security" && symbol === undefined) return fatal("IssueSymbol", "the item has no symbol");
  const date = readDate(item.HaltDate);
  if (date === undefined) return fatal("HaltDate", `the value ${JSON.stringify(item.HaltDate ?? "")} is not a date of the form MM/DD/YYYY`);
  const time = readTime(item.HaltTime);
  if (time === undefined) return fatal("HaltTime", `the value ${JSON.stringify(item.HaltTime ?? "")} is not a time of the form HH:MM:SS`);
  const halted = marketInstant(date, time);
  if (halted === undefined) return fatal("HaltTime", `the time ${item.HaltTime ?? ""} of ${item.HaltDate ?? ""} is not on the clock of the market time zone`);
  const reason = readReasonCode(item.ReasonCode);
  if (reason.kind === "other") problems.push({ path: "ReasonCode", message: `the reason code ${JSON.stringify(reason.raw)} is not on the page of the halt codes`, fatal: false });

  let resumptionDate: CivilDate | undefined;
  if (item.ResumptionDate !== undefined) {
    resumptionDate = readDate(item.ResumptionDate);
    if (resumptionDate === undefined) lossy("ResumptionDate", `the value ${JSON.stringify(item.ResumptionDate)} is not a date of the form MM/DD/YYYY`);
  }
  const resumes = (field: "ResumptionQuoteTime" | "ResumptionTradeTime"): Instant | undefined => {
    const text = item[field];
    if (text === undefined) return undefined;
    const wall = readTime(text);
    if (wall === undefined) {
      lossy(field, `the value ${JSON.stringify(text)} is not a time of the form HH:MM:SS`);
      return undefined;
    }
    if (resumptionDate === undefined) {
      lossy(field, "the item has a resumption time with no valid resumption date: the halt stays open");
      return undefined;
    }
    return marketInstant(resumptionDate, wall);
  };
  const quotesResume = resumes("ResumptionQuoteTime");
  const tradesResume = resumes("ResumptionTradeTime");

  const halt: Halt = {
    ...(scope === "security" && symbol !== undefined ? { symbol } : {}),
    ...(scope === "security" && item.IssueName !== undefined ? { issueName: item.IssueName } : {}),
    ...(scope === "security" && item.Market !== undefined ? { market: item.Market } : {}),
    reason,
    haltDate: dateText(date),
    haltTime: timeText(time),
    halted,
    ...(item.PauseThresholdPrice === undefined ? {} : { pauseThresholdPrice: item.PauseThresholdPrice }),
    ...(resumptionDate === undefined ? {} : { resumptionDate: dateText(resumptionDate) }),
    ...(quotesResume === undefined ? {} : { quotesResume }),
    ...(tradesResume === undefined ? {} : { tradesResume }),
  };
  return { halt, problems };
}
