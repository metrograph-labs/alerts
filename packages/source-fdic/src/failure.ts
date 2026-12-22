/**
 * The reader of the failures of BankFind, the public API of the FDIC. The answer holds one record for each bank that
 * failed or got assistance. The reader gives the body of each record: the fields that the map uses, in a fixed order.
 *
 * The count `score` and the times of the index change at each load of the index. The body does not hold them, so one failure
 * keeps its observation id.
 */

import type { Instant } from "@mark1russell7/alerts";
import { isRecord, numberOf, readArray, readRecord, recordOf, textOf, type Fields } from "@mark1russell7/optional/read";

/** The fields that each request asks for. */
export const FAILURE_FIELDS = ["NAME", "CERT", "CITY", "PSTALP", "FAILDATE", "RESTYPE", "RESTYPE1", "BIDNAME", "BIDCITY", "BIDSTATE", "QBFASSET", "QBFDEP"] as const;

/** The value of the field `RESTYPE` of a bank that a regulator closed. The other value, `ASSISTANCE`, is a bank that stays open. */
export const FAILURE_TYPE = "FAILURE";

/** One record of the answer: the fields of `FAILURE_FIELDS` that have a value. */
export type FailureRecord = Partial<Record<(typeof FAILURE_FIELDS)[number], string | number>>;

/** One failed bank. */
export interface BankFailure {
  /** The certificate number of the FDIC. */
  readonly cert: string;
  readonly name: string;
  readonly city?: string;
  /** The postal code of the state. */
  readonly state?: string;
  /** The day on which the regulator closed the bank, as `2026-11-27`. */
  readonly closed: string;
  /** The bank that takes the deposits. It is absent when the FDIC pays the depositors. */
  readonly acquirer?: string;
  /** The type of the transaction, for example `PA` for a purchase and assumption. */
  readonly transaction?: string;
  /** The assets and the deposits at the last report of the bank, in thousands of US dollars. */
  readonly assets?: number;
  readonly deposits?: number;
}

/** The answer: the records, or the reason that the body is not the list. */
export type FailureList = { readonly ok: true; readonly records: readonly FailureRecord[] } | { readonly ok: false; readonly reason: string; readonly malformed: boolean };

/** This function gives the record of one row with only the fields of `FAILURE_FIELDS`, in their order. */
function recordOfRow(row: Fields): FailureRecord {
  const record: FailureRecord = {};
  for (const field of FAILURE_FIELDS) {
    const value = textOf(row, field) ?? numberOf(row, field);
    if (value !== undefined) record[field] = value;
  }
  return record;
}

/**
 * This function reads the answer. A list with no record is not valid, because BankFind holds more than 4,000 failures.
 * An empty answer tells of a fault of the source, not of a time with no failure.
 */
export function readFailureList(body: string): FailureList {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, reason: "the body is not JSON", malformed: true };
  }
  const rows = isRecord(parsed) ? readArray(parsed["data"], readRecord) : undefined;
  if (rows === undefined) return { ok: false, reason: "the answer has no list of failures", malformed: false };
  if (rows.length === 0) return { ok: false, reason: "the list of failures is empty", malformed: false };
  return { ok: true, records: rows.map((row) => recordOfRow(recordOf(row, "data") ?? {})) };
}

/** The form of a date of the API: the month, the day and the year, with no zero before a small number. */
const FAIL_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

/** This function gives the day of a date of the API as `YYYY-MM-DD`. A text that is not a real day gives `undefined`. */
export function closedDay(text: unknown): string | undefined {
  const match = typeof text === "string" ? FAIL_DATE.exec(text) : null;
  if (match === null) return undefined;
  const [, month = "", day = "", year = ""] = match;
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const time = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(iso) ? iso : undefined;
}

/** This function gives the start of a day in UTC. */
export function dayStart(day: string): Instant {
  return Date.parse(`${day}T00:00:00Z`);
}

/** This function gives the failure of a record. A record with no certificate, no name or no valid day gives the name of the bad field. */
export function readFailure(record: Fields): BankFailure | { readonly bad: string } {
  const cert = numberOf(record, "CERT") ?? Number(textOf(record, "CERT"));
  const name = textOf(record, "NAME");
  const closed = closedDay(record["FAILDATE"]);
  if (!Number.isSafeInteger(cert) || cert <= 0) return { bad: "CERT" };
  if (name === undefined) return { bad: "NAME" };
  if (closed === undefined) return { bad: "FAILDATE" };
  const optional = { city: textOf(record, "CITY"), state: textOf(record, "PSTALP"), acquirer: textOf(record, "BIDNAME"), transaction: textOf(record, "RESTYPE1") };
  const numbers = { assets: numberOf(record, "QBFASSET"), deposits: numberOf(record, "QBFDEP") };
  return { cert: String(cert), name, closed, ...present(optional), ...present(numbers) };
}

/** This function gives the fields that have a value. */
function present<T extends Readonly<Record<string, unknown>>>(fields: T): { [K in keyof T]?: NonNullable<T[K]> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: NonNullable<T[K]> };
}
