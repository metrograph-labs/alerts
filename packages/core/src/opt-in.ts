/**
 * The opt-in list of the alert texts and emails (AL-56). A channel with an opt-in field sends only to a value with a record
 * of the list. A STOP reply removes a number, and a START reply puts it back.
 *
 * - The list holds phone numbers and email addresses. Thus it is in the private configuration, and not in the repository.
 * - The value of a record is a phone number (`number`) or an email address (`email`). Each one is a value or the name of
 *   a secret, as the address of a contact.
 * - The consent words of a record tell the kind of its value: `OPT_IN_KINDS`.
 * - The opt-in page of the site gives the consent words of each version, and the form of a record.
 * - A problem of the list names the index of a record, and no value.
 */

import type { AddressValue, SecretLookup } from "./secret-ref.ts";
import type { AddressField, ChannelDescriptor, Instant } from "./contracts.ts";

/** The kinds of the value of a record: a phone number or an email address. */
export type OptInKind = "number" | "email";

/** The kind of the value of each version of the consent words. The opt-in page of the site gives the words of each version. */
export const OPT_IN_KINDS: Readonly<Record<string, OptInKind>> = { "texts-consent/1": "number", "email-consent/1": "email" };

/** The versions of the consent words. The opt-in page of the site gives the words of each version. */
export const OPT_IN_WORDS: readonly string[] = Object.keys(OPT_IN_KINDS);

/** The ways of a yes: in writing, or in speech. */
export const OPT_IN_WAYS = ["written", "spoken"] as const;

/** The way of a yes. */
export type OptInWay = (typeof OPT_IN_WAYS)[number];

/** One record of the private opt-in list. It is the yes of a person to the alert texts at a number, or to the alert emails at an address. */
export interface OptInRecord {
  /** The mobile phone number, in E.164 form. A record has a number or an email address, not the two. */
  readonly number?: string;
  /** The email address. A record has a number or an email address, not the two. */
  readonly email?: string;
  /** The date and the time of the yes in UTC, as an ISO 8601 text with seconds: for example `2026-11-17T21:30:00Z`. */
  readonly at: string;
  /** `written` for a yes in writing, or `spoken` for a yes in speech. */
  readonly way: OptInWay;
  /** The version of the consent words that the person agreed to: one of `OPT_IN_WORDS`. */
  readonly words: string;
}

/** One record of the opt-in list in the configuration. Each value is a value, or the name of a secret that holds it. */
export interface OptInConfig {
  /** The mobile phone number in E.164 form, or a reference to the secret that holds it. */
  readonly number?: AddressValue;
  /** The email address, or a reference to the secret that holds it. */
  readonly email?: AddressValue;
  /** The date and the time of the yes in UTC, as an ISO 8601 text with seconds: for example `2026-11-17T21:30:00Z`. */
  readonly at: string;
  /** `written` for a yes in writing, or `spoken` for a yes in speech. */
  readonly way: OptInWay;
  /** The version of the consent words that the person agreed to: one of `OPT_IN_WORDS`. */
  readonly words: string;
}

/** The opt-in list with the value of each secret, and the problems of the list. */
export interface ResolvedOptIn {
  /** The records with each value, in the order of the list. A record whose secret has no value is not in it. */
  readonly records: readonly OptInRecord[];
  /** The problems of the list. Each problem names the index of a record and the names of secrets, and no value. */
  readonly problems: readonly string[];
}

/**
 * This function gives the key of a value of an opt-in field or of a record. The key of an email address is in lower case,
 * because the case of an address does not change its mailbox. The key of a phone number is the number.
 */
export function optInKey(value: string): string {
  return value.includes("@") ? value.toLowerCase() : value;
}

/** This function gives the key of the value of a record (`optInKey`), or `undefined` for a record with no value. */
export function optInValue(record: Pick<OptInRecord, "number" | "email">): string | undefined {
  const value = record.number ?? record.email;
  return value === undefined ? undefined : optInKey(value);
}

/**
 * This function gives the value of each record of the opt-in list, from the secret store. Then it checks the list with
 * `optInProblems`.
 */
export function resolveOptIn(list: readonly OptInConfig[], secret: SecretLookup): ResolvedOptIn {
  const problems: string[] = [];
  const resolved = list.map((entry, index): OptInRecord | undefined => {
    let missing = false;
    const valueOf = (value: AddressValue | undefined): string | undefined => {
      if (value === undefined || typeof value === "string") return value;
      const found = secret(value.secret);
      if (found !== undefined && found !== "") return found;
      problems.push(`Record ${String(index + 1)} of the opt-in list names the secret ${value.secret}, and the secret store has no value for it.`);
      missing = true;
      return undefined;
    };
    const number = valueOf(entry.number);
    const email = valueOf(entry.email);
    if (missing) return undefined;
    return { at: entry.at, way: entry.way, words: entry.words, ...(number === undefined ? {} : { number }), ...(email === undefined ? {} : { email }) };
  });
  problems.push(...optInProblems(resolved));
  return { records: resolved.filter((record) => record !== undefined), problems };
}

/** One reply that changes the opt-in of a number. `stop` removes the number, and `start` puts it back. */
export interface OptInChange {
  readonly number: string;
  readonly kind: "stop" | "start";
  readonly at: Instant;
}

/** The E.164 form of a phone number: a plus sign and 8 to 15 digits. The first digit is not 0. */
const E164 = /^\+[1-9]\d{7,14}$/u;

/**
 * This function tells if a value has the form of an email address. The form is a local part, one `@` and a domain with
 * an inner dot, with no white space. The channel of the address examines the full form. This check finds only a value of the wrong kind.
 * It reads the text one time, because a regular expression with two repeats that can hold a dot is slow on a long value.
 */
function isEmailForm(value: string): boolean {
  const at = value.indexOf("@");
  if (at < 1 || at !== value.lastIndexOf("@") || /\s/u.test(value)) return false;
  return value.slice(at + 2, -1).includes(".");
}

/** The form of a time of a record: a date, a time with seconds, and `Z`. */
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u;

/**
 * This function gives the time of a record in milliseconds since the epoch. It gives `undefined` when the text is not a
 * UTC time with seconds, or when it names a day that does not exist, as `2026-02-30`.
 */
export function optInTime(record: Pick<OptInRecord, "at">): Instant | undefined {
  if (!UTC_TIME.test(record.at)) return undefined;
  const time = Date.parse(record.at);
  if (!Number.isFinite(time)) return undefined;
  // `Date.parse` moves a day that does not exist to the next month. The text of the time then differs.
  return new Date(time).toISOString() === record.at.replace("Z", ".000Z") ? time : undefined;
}

/**
 * This function gives the problems of an opt-in list. A problem names the index of a record, and no value. These are the
 * problems:
 *
 * - a record with no value, or with a number and an email address
 * - a value of the wrong kind for its consent words, or a number that is not in E.164 form
 * - a time that is not in UTC, or consent words of an unknown version
 * - two records of one value
 *
 * The function does not examine an `undefined` entry: the record of a secret with no value.
 */
export function optInProblems(records: readonly (OptInRecord | undefined)[]): string[] {
  const problems: string[] = [];
  const first = new Map<string, number>();
  records.forEach((record, index) => {
    if (record === undefined) return;
    const position = index + 1;
    const kind = OPT_IN_KINDS[record.words];
    if (record.number !== undefined && record.email !== undefined) problems.push(`Record ${position} of the opt-in list has a number and an email address. A record has one value.`);
    else if (record.number === undefined && record.email === undefined) problems.push(`Record ${position} of the opt-in list has no number and no email address.`);
    else if (kind === "number" && (record.number === undefined || !E164.test(record.number))) problems.push(`Record ${position} of the opt-in list has no phone number in E.164 form.`);
    else if (kind === "email" && (record.email === undefined || !isEmailForm(record.email))) problems.push(`Record ${position} of the opt-in list has no email address.`);
    if (optInTime(record) === undefined) problems.push(`Record ${position} of the opt-in list has no time in UTC with seconds, as 2026-11-17T21:30:00Z.`);
    if (kind === undefined) problems.push(`Record ${position} of the opt-in list names consent words of an unknown version.`);
    const value = optInValue(record);
    if (value === undefined) return;
    const before = first.get(value);
    if (before === undefined) first.set(value, position);
    else problems.push(`Records ${before} and ${position} of the opt-in list have the same ${record.email === undefined ? "number" : "email address"}.`);
  });
  return problems;
}

/**
 * This function tells if a value has the opt-in at the time `at`. It is a fold of the record of the value and the changes.
 *
 * - A value with no record, or with a record after `at`, has no opt-in. A START reply does not add a number.
 * - Each change of the value from the time of its record to `at` counts. The last change decides.
 * - A STOP and a START at the same time give STOP. The order of the changes in the list does not matter.
 * - A new yes after a STOP is a record with a later time. Then the STOP before it does not count.
 * - The case of an email address does not change its opt-in (`optInKey`).
 */
export function optedIn(records: readonly OptInRecord[], changes: readonly OptInChange[], value: string, at: Instant): boolean {
  const key = optInKey(value);
  const record = records.find((entry) => optInValue(entry) === key);
  const since = record === undefined ? undefined : optInTime(record);
  if (since === undefined || since > at) return false;
  let last: OptInChange | undefined;
  for (const change of changes) {
    if (optInKey(change.number) !== key || change.at < since || change.at > at) continue;
    if (last === undefined || change.at > last.at || (change.at === last.at && change.kind === "stop")) last = change;
  }
  return last?.kind !== "stop";
}

/** This function gives the fields of the address of a channel whose values need a record of the opt-in list. */
export function optInFields(channel: Pick<ChannelDescriptor, "address">): readonly AddressField[] {
  return (channel.address ?? []).filter((field) => field.optIn === true);
}
