/**
 * The reader of the status feed of Hetzner. The page has no JSON API and no archive. Its Atom feed has one entry for each
 * update of a report that is open.
 *
 * - The id of an entry is the address of the page, the UUID of the report and the number of the update. The entries of
 *   one UUID are one report, and its newest update wins.
 * - The text of an entry holds `Start: <ISO time>`, and some entries also hold `Ends on: <ISO time>`.
 * - A category of an entry names a system, for example `Network`. The feed has no field for the impact of a report.
 * - A report that ends goes out of the feed. Thus the feed does not tell the end, and a caller that keeps its reads can.
 *
 * This module only reads the body. It sends no request and keeps no state.
 */

import { listOf, openFeed, textOf } from "@mark1russell7/alerts-format-cap";
import { isRecord } from "@mark1russell7/optional/read";

/** The host of the status page of Hetzner. */
export const HETZNER_STATUS_HOST = "status.hetzner.com";

/** The path of the Atom feed of the status page of Hetzner, in English. */
export const HETZNER_FEED_PATH = "/en.atom";

/** One report that a status page shows as open. */
export interface OpenReport {
  /** The id of the report on its page. */
  readonly id: string;
  /** The title of the report. */
  readonly title: string;
  /** The names of the systems of the report, as the page gives them. */
  readonly systems: readonly string[];
  /** The start that the page tells, in milliseconds since the epoch. */
  readonly start?: number;
  /** The end that the page tells, in milliseconds since the epoch. It can be a time in the future. */
  readonly end?: number;
}

/** The open reports of one read of a status page. */
export interface OpenReports {
  /** The open reports, one for each id. */
  readonly reports: readonly OpenReport[];
  /** The number of entries with no id, no title or no time. */
  readonly skipped: number;
}

const ENTRY_ID = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/(\d+))?\/?$/iu;
const TIME = String.raw`(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))`;
const START = new RegExp(`Start: ?${TIME}`, "u");
const END = new RegExp(`Ends on: ?${TIME}`, "u");

/** This function gives all the text below an element, with one space between two parts. It leaves out the attributes. */
function textBelow(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textBelow).join(" ");
  if (!isRecord(value)) return "";
  return Object.entries(value)
    .filter(([name]) => !name.startsWith("@_"))
    .map(([, child]) => textBelow(child))
    .join(" ");
}

function timeOf(text: string, pattern: RegExp): number | undefined {
  const time = Date.parse(pattern.exec(text)?.[1] ?? "");
  return Number.isFinite(time) ? time : undefined;
}

/**
 * This function reads the body of the feed. It gives `undefined` for a body that is not an Atom feed, for example the
 * page of a fault. A feed with no entry is a good read with no open report.
 */
export function readHetznerFeed(body: string): OpenReports | undefined {
  const feed = openFeed(body);
  if (!feed.ok || feed.format !== "atom") return undefined;
  const newest = new Map<string, { readonly update: number; readonly report: OpenReport }>();
  let skipped = 0;
  for (const node of feed.nodes) {
    const match = isRecord(node) ? ENTRY_ID.exec(textOf(node["id"]) ?? "") : null;
    const title = isRecord(node) ? textOf(node["title"]) : undefined;
    if (!isRecord(node) || match === null || title === undefined) {
      skipped += 1;
      continue;
    }
    const id = match[1]!.toLowerCase();
    const update = Number(match[2] ?? 0);
    if ((newest.get(id)?.update ?? -1) >= update) continue;
    const text = textBelow(node["content"]);
    const start = timeOf(text, START);
    const end = timeOf(text, END);
    const systems = listOf(node["category"]).flatMap((category) => (isRecord(category) && typeof category["@_term"] === "string" ? [category["@_term"].trim()] : []));
    newest.set(id, { update, report: { id, title, systems, ...(start === undefined ? {} : { start }), ...(end === undefined ? {} : { end }) } });
  }
  return { reports: [...newest.values()].map((each) => each.report), skipped };
}

/** The words of a system or a title of a part that a running virtual machine needs. */
export const HETZNER_HOST_WORDS: readonly string[] = ["cloud server", "network", "power", "data center", "datacenter", "router", "uplink"];

/** The words of a title that tell a failure. A title with none of them, for example a slow order, is not a down time. */
export const HETZNER_FAULT_WORDS: readonly string[] = ["outage", "fault", "failure", "disruption", "interruption", "unreachable", "not reachable", "unavailable", "connectivity", "packet loss"];

/** The words of a title that tell a planned work. */
export const HETZNER_PLANNED_WORDS: readonly string[] = ["maintenance", "planned", "scheduled"];

/**
 * This function tells if a report can stop a running virtual machine. Its title tells a failure and no planned work, and
 * its title or a system of it names a part of `HETZNER_HOST_WORDS`. The feed has no impact, thus the words are the rule.
 */
export function hetznerStopsHost(report: Pick<OpenReport, "title" | "systems">): boolean {
  const title = report.title.toLowerCase();
  const has = (text: string, words: readonly string[]): boolean => words.some((word) => text.includes(word));
  if (has(title, HETZNER_PLANNED_WORDS) || !has(title, HETZNER_FAULT_WORDS)) return false;
  return [title, ...report.systems.map((system) => system.toLowerCase())].some((text) => has(text, HETZNER_HOST_WORDS));
}

const LOCATION = /\b(?:(fsn|nbg|hel)1?(?:-dc\d+)?|(ash|hil|sin)(?:-dc\d+)?)\b/giu;

/**
 * This function gives the locations that a title names, for example `fsn1` for `FSN1-DC14`. The ids are the location ids
 * of the cloud of Hetzner. A title that names no location gives an empty list.
 */
export function hetznerLocations(title: string): readonly string[] {
  const found = [...title.matchAll(LOCATION)].map((match) => (match[1] === undefined ? match[2]!.toLowerCase() : `${match[1].toLowerCase()}1`));
  return [...new Set(found)].sort();
}
