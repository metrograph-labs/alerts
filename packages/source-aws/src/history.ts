/**
 * The facts of the history of the AWS Health Dashboard (AL-271). The dashboard reads one file of the events of the last
 * months from a documented host: `HISTORY_HOST` and `HISTORY_PATH`. The file is a JSON object. Each key is the key of a
 * service (`serviceOf`), and each value is the list of the events of that service.
 *
 * - Each event has an ARN, a summary and a log of updates. Each update has a time in seconds and a status.
 * - The status of an update is a level (`HISTORY_LEVELS`): 0 is the resolve, 1 an impact, 2 a degradation and 3 a disruption.
 * - A level holds from its update to the next update. An event ends at an update of level 0, or at its last update when
 *   its summary starts with `RESOLVED_MARK`. Each other event has not ended.
 * - An event with one update and the mark gives a span of no length. The text of its update tells the span, and this
 *   reader does not read it. Thus such an event counts no down time. The file of 2026-12-01 had 2 such events of 30.
 * - The host of the file has no `robots.txt` file: the path gave HTTP 403 on 2026-12-01.
 */

import { isRecord } from "@mark1russell7/optional/read";

import { serviceOf } from "./feed.ts";

/** The host of the history file. The dashboard reads the file from this host. */
export const HISTORY_HOST = "history-events-us-east-1-prod.s3.amazonaws.com";

/** The path of the history file. */
export const HISTORY_PATH = "/historyevents.json";

/** The level of each status of an update of the history, as the dashboard names them. */
export const HISTORY_LEVELS = { resolved: 0, impacted: 1, degraded: 2, disrupted: 3 } as const;

/** The start of the summary of an event that has ended. */
export const RESOLVED_MARK = "[RESOLVED]";

/** One span of one level of an event. It lasts from an update to the next update, or to the read when the event continues. */
export interface LevelSpan {
  /** The level of the span, 1 to 3. */
  readonly level: number;
  /** The start of the span, in milliseconds since the epoch. */
  readonly start: number;
  /** The end of the span, in milliseconds since the epoch, or `undefined` when the event has not ended. */
  readonly end: number | undefined;
}

/** One event of the history. */
export interface HealthEvent {
  /** The ARN of the event. */
  readonly arn: string;
  /** The service of the key of the event. */
  readonly service: string;
  /** The code of the region of the key of the event, or `undefined` for a global service. */
  readonly region: string | undefined;
  /** The summary of the event. */
  readonly summary: string;
  /** The spans of each level after the first update, in the order of time. A level of 0 gives no span. */
  readonly spans: readonly LevelSpan[];
}

/** The events of the history file. */
export interface HealthHistory {
  /** The number of events of the file. */
  readonly listed: number;
  /** The number of events with no ARN or no update with a time and a level. */
  readonly skipped: number;
  /** The events with an ARN and an update, in the order of the file. */
  readonly events: readonly HealthEvent[];
}

const SECOND_MS = 1000;

interface Update {
  readonly at: number;
  readonly level: number;
}

function updateOf(entry: unknown): Update | undefined {
  if (!isRecord(entry)) return undefined;
  const at = Number(entry["timestamp"]);
  const level = Number(entry["status"]);
  if (!Number.isFinite(at) || !Number.isInteger(level) || level < HISTORY_LEVELS.resolved || level > HISTORY_LEVELS.disrupted) return undefined;
  return { at: at * SECOND_MS, level };
}

/**
 * This function gives the spans of the levels of a log of updates. A level holds from its update to the next update.
 * The level 0 ends the event. With `ended`, the last update also ends the event. The last span of an event that has not
 * ended has no end.
 */
export function spansOf(updates: readonly { readonly at: number; readonly level: number }[], ended = false): readonly LevelSpan[] {
  const sorted = [...updates].sort((a, b) => a.at - b.at);
  const spans: LevelSpan[] = [];
  sorted.forEach((update, index) => {
    if (update.level === HISTORY_LEVELS.resolved) return;
    const next = sorted[index + 1]?.at ?? (ended ? update.at : undefined);
    const last = spans.at(-1);
    // Two updates of one level in a row give one span.
    if (last !== undefined && last.level === update.level && last.end === update.at) spans[spans.length - 1] = { ...last, end: next };
    else spans.push({ level: update.level, start: update.at, end: next });
  });
  return spans;
}

function eventOf(key: string, value: unknown): HealthEvent | undefined {
  if (!isRecord(value) || typeof value["arn"] !== "string" || !Array.isArray(value["event_log"])) return undefined;
  const updates = value["event_log"].map(updateOf).filter((update) => update !== undefined);
  if (updates.length === 0) return undefined;
  const { service, region } = serviceOf(key);
  const summary = typeof value["summary"] === "string" ? value["summary"] : "";
  return { arn: value["arn"], service, region, summary, spans: spansOf(updates, summary.startsWith(RESOLVED_MARK)) };
}

/** This function reads the history file. It gives `undefined` for a body that is not a JSON object of lists. */
export function readHealthHistory(body: string): HealthHistory | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  let listed = 0;
  const events: HealthEvent[] = [];
  for (const [key, list] of Object.entries(parsed)) {
    if (!Array.isArray(list)) return undefined;
    for (const value of list) {
      listed += 1;
      const event = eventOf(key, value);
      if (event !== undefined) events.push(event);
    }
  }
  return { listed, skipped: listed - events.length, events };
}

/**
 * The services whose events can stop a running virtual machine, and the lowest level of each that counts. An event of
 * the network or of many services of a region counts at each level. An event of EC2, EBS or VPC counts from the level
 * `degraded`. At the level `impacted`, such an event is mostly of the API, for example of launches. A running copy does
 * not need the API. The list is data, and the tests hold its result.
 */
export const HOST_SERVICES: Readonly<Record<string, number>> = {
  internetconnectivity: HISTORY_LEVELS.impacted,
  multipleservices: HISTORY_LEVELS.impacted,
  ec2: HISTORY_LEVELS.degraded,
  ebs: HISTORY_LEVELS.degraded,
  vpc: HISTORY_LEVELS.degraded,
};

/**
 * This function gives the spans of an event that can stop a running virtual machine. A span counts when its level is
 * the lowest level of its service in `HOST_SERVICES`, or higher. An event of another service gives no span.
 */
export function hostSpans(event: Pick<HealthEvent, "service" | "spans">): readonly LevelSpan[] {
  const lowest = HOST_SERVICES[event.service];
  return lowest === undefined ? [] : event.spans.filter((span) => span.level >= lowest);
}
