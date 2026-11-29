/**
 * The claims of ransomware groups, as the two sources give them. A claim names a victim and a group. It is the word of a
 * criminal group, not a fact. The package keeps only the victim, the group, the time, the country, the domain and the
 * page of the source.
 *
 * The package does not keep the text, the magnet link or the screenshot of a post. Such a text can hold personal data.
 */

import type { CorrelationKey } from "@mark1russell7/alerts";

/** The system of the correlation key of a claim: the group and the name of the victim, in a folded form. */
export const CLAIM_SYSTEM = "ransomware-claim";

/** One day, in milliseconds. */
export const DAY_MS = 86_400_000;

/**
 * The life of the report of a claim: 7 days after the time of the claim. A claim has no end of its own. The fetch gives
 * no observation for an older claim.
 */
export const CLAIM_LIFE_MS: number = 7 * DAY_MS;

/** The longest name of a victim or of a group, in characters. A longer name is cut. */
export const MAX_NAME = 200;

/** The body of one observation: one claim of a group. */
export interface ClaimBody {
  /** The stable id of the claim in its source: the MISP UUID of RansomLook, or the `guid` of Ransomfeed. */
  readonly key: string;
  /** The name of the victim, as the group gives it. */
  readonly victim: string;
  /** The name of the group, as the source gives it. */
  readonly group: string;
  /** The time at which the source found the claim, as ISO 8601. */
  readonly time: string;
  /** The country of the victim, as the source names it. Absent: the source gives no country. */
  readonly country?: string;
  /** The domain name of the victim, in lower case and with no `www.` part. Absent: the source gives no domain. */
  readonly website?: string;
  /** The page of the claim on the site of the source. Absent: the map gives the page of the group. */
  readonly link?: string;
}

/** The claims of one answer, and the count of the items that give no claim. */
export interface ClaimsRead {
  readonly claims: readonly ClaimBody[];
  /** The items with no victim, no group, no key or no valid time. */
  readonly invalid: number;
  /** The items that the source marks as private. They give no claim. */
  readonly withheld: number;
}

/** The read of one answer: its claims, or the reason why the answer is not a list of claims. */
export type AnswerRead = ({ readonly ok: true } & ClaimsRead) | { readonly ok: false; readonly reason: string; readonly malformed: boolean };

/** This function gives a name with one space for each run of white space, with no space at its ends, and cut to `MAX_NAME` characters. */
export function cleanName(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > MAX_NAME ? `${clean.slice(0, MAX_NAME - 1)}…` : clean;
}

/**
 * This function gives the folded form of a name. It applies NFKC and lower case, and puts one space for each run of
 * characters that are not letters or digits.
 */
export function foldName(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/**
 * This function gives the folded form of the name of a group: NFKC, lower case, and only letters and digits. The two
 * sources write some names in two forms, for example `inc ransom` and `incransom`.
 */
export function foldGroup(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * This function gives the correlation key of a claim. Two sources that report one claim give the same key, thus the merge
 * puts their reports in one incident. A name that folds to an empty text gives no key.
 */
export function claimCorrelation(group: string, victim: string): CorrelationKey | undefined {
  const folded = { group: foldGroup(group), victim: foldName(victim) };
  return folded.group === "" || folded.victim === "" ? undefined : { system: CLAIM_SYSTEM, id: `${folded.group}/${folded.victim}` };
}

/** The pattern of a domain name: two or more labels, and a last label of letters. */
const DOMAIN_PATTERN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * This function gives the domain name of a text, or `undefined`. It removes a scheme, a path, a `www.` part and a dot at
 * the end. An onion address of Tor is not a domain of the victim, thus it gives `undefined`.
 */
export function domainOf(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  let host = text.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const end = host.search(/[/?#:]/);
  if (end >= 0) host = host.slice(0, end);
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host.startsWith("www.")) host = host.slice(4);
  if (!DOMAIN_PATTERN.test(host) || host.endsWith(".onion")) return undefined;
  return host;
}

/** This function tells if a value is a valid claim body. */
export function isClaimBody(value: Record<string, unknown>): value is Record<string, unknown> & ClaimBody {
  const optional = (name: string): boolean => value[name] === undefined || typeof value[name] === "string";
  return (
    ["key", "victim", "group", "time"].every((name) => typeof value[name] === "string" && value[name] !== "") &&
    Number.isFinite(Date.parse(value["time"] as string)) &&
    ["country", "website", "link"].every(optional)
  );
}
