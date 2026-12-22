/**
 * The read of one route of the alert runtime on this computer. Each reader of a route gives its path, its words and the
 * check of its answer. The page gives the fetch as a parameter, so the tests give a fake fetch. A path has no host, so a
 * read stays on the origin of the page.
 */

import { isRecord } from "@mark1russell7/optional/read";

/** The function that a page gives for each read: the fetch of one path. */
export type Get = (path: string) => Promise<Response>;

/** The result of one read: the payload, no route, or the words of the failure. A runtime of an older version has no such route. */
export type RouteRead<T> = { readonly ok: true; readonly payload: T } | { readonly ok: false; readonly absent: true } | { readonly ok: false; readonly absent: false; readonly text: string };

/** The facts of a route that its reader gives. */
export interface RouteFacts<T> {
  /** The sentence that tells what the page reads. Each failure starts with it. */
  readonly source: string;
  /** The name of the format of the answer. */
  readonly format: string;
  /** The words of an answer with a different format. The runtime then has a different version. */
  readonly other: string;
  /** The words of an answer that is not of the route, for example `a health`. */
  readonly noun: string;
  /** This function examines an answer with the correct format. It gives `undefined` for an answer that is not of the route. */
  readonly check: (data: Record<string, unknown>) => T | undefined;
}

/** This function reads a route of the runtime once. A status 404 tells that the runtime has no such route. Each other failure gives a text for the reader. */
export async function readRoute<T>(get: Get, path: string, facts: RouteFacts<T>): Promise<RouteRead<T>> {
  const fail = (text: string): RouteRead<T> => ({ ok: false, absent: false, text: `${facts.source} ${text}` });
  let response: Response;
  try {
    response = await get(path);
  } catch {
    return fail("The runtime does not answer.");
  }
  if (response.status === 404) return { ok: false, absent: true };
  if (!response.ok) return fail(`The runtime answers with the status ${String(response.status)}.`);
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return fail("The answer of the runtime is not JSON.");
  }
  // An answer names its format. An answer with the name of a different format comes from a runtime of a different version.
  if (!isRecord(data) || typeof data["format"] !== "string") return fail(`The answer of the runtime is not ${facts.noun}.`);
  if (data["format"] !== facts.format) return { ok: false, absent: false, text: facts.other };
  const payload = facts.check(data);
  return payload === undefined ? fail(`The answer of the runtime is not ${facts.noun}.`) : { ok: true, payload };
}

/** This function gives the path of a read with a start. The value `null` asks for each incident, and a time asks for the incidents with a change at that time or later. */
export function sincePath(path: string, since: number | null): string {
  return since === null ? path : `${path}?since=${String(since)}`;
}

/** The result of the reads of one refresh of a route with the query `since`. */
export interface KeptRead<K> {
  /** The data after the reads. After a failure, it is the data before the failed read. */
  readonly kept: K;
  /** This value is true when the runtime has no such route. */
  readonly absent: boolean;
  /** The words of the failure, when a read failed. */
  readonly text?: string;
}

/**
 * This function reads the changes since the last read, and adds them to the data of the page. With `whole`, and before
 * the first read, it reads each incident.
 *
 * A step of the clock of the runtime puts the newest change before the query. Then the function reads each incident one
 * time more. Thus one refresh makes two reads at most.
 */
export async function readChanges<T, K extends { readonly since: number | null }>(read: (since: number | null) => Promise<RouteRead<T>>, add: (kept: K, payload: T) => K, none: K, kept: K, whole: boolean): Promise<KeptRead<K>> {
  const since = whole ? null : kept.since;
  const first = await read(since);
  if (!first.ok) return first.absent ? { kept: none, absent: true } : { kept, absent: false, text: first.text };
  const added = add(kept, first.payload);
  if (since === null || added.since !== null) return { kept: added, absent: false };
  const second = await read(null);
  if (!second.ok) return second.absent ? { kept: none, absent: true } : { kept: added, absent: false, text: second.text };
  return { kept: add(added, second.payload), absent: false };
}

const isTime = (value: unknown): boolean => value === null || (typeof value === "number" && Number.isFinite(value));

/**
 * This function examines the reports and the changes of one incident. Each change has a time and the named lists. The
 * changes are in the sequence of their times. The reader finds the change of a time by that sequence.
 */
function isIncident(value: unknown, lists: readonly string[]): boolean {
  if (!isRecord(value) || typeof value["anchor"] !== "string" || !Array.isArray(value["reports"]) || !Array.isArray(value["changes"])) return false;
  let last = -Infinity;
  for (const change of value["changes"] as readonly unknown[]) {
    if (!isRecord(change) || !lists.every((name) => Array.isArray(change[name]))) return false;
    const at = change["at"];
    // A time that is not a number is not after the last time, so this test refuses it also.
    if (typeof at !== "number" || !(at >= last)) return false;
    last = at;
  }
  return true;
}

/**
 * This function examines the outside of a payload of incidents: the three times, each incident and the list of regions.
 * The runtime of the same version writes the payload on the same computer. Thus the page does not examine each shape.
 */
export function isIncidentPayload(value: Record<string, unknown>, lists: readonly string[]): boolean {
  if (!isTime(value["at"]) || !isTime(value["since"]) || !isTime(value["next"])) return false;
  const { incidents, regions } = value;
  return Array.isArray(incidents) && incidents.every((incident) => isIncident(incident, lists)) && Array.isArray(regions) && regions.every((region) => isRecord(region) && isRecord(region["code"]) && Array.isArray(region["shapes"]));
}
