/**
 * The route events of Cloudflare Radar: the route hijacks and the route leaks. Cloudflare finds them in the public BGP
 * messages.
 *
 * - A hijack is a network that announces the addresses of a different network. Each hijack has a confidence score, and
 *   the source asks only for the scores of a high confidence.
 * - A leak is a network that passes a route from one provider to a different provider. Cloudflare gives no score for it.
 *
 * Each event gives one report of `infra.internet.bgp`. The subjects are the networks of the event (`asn`). An event has
 * no area: a wrong route touches the traffic to a network, not the persons of a country.
 *
 * The times of the API have no time zone, and they are in UTC.
 */

import { Problems, type Certainty, type Duration, type Instant, type MapResult, type Observation, type Severity, type SourceId } from "@mark1russell7/alerts";
import { numberOf, type Fields } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";

import { BGP_KIND, HIJACKS_SOURCE, LEAKS_SOURCE, ROUTING_PAGE } from "./feed.ts";
import { listOf, networkName, networkSubject, parsedObservation, placeOf, reportOf, textOrNumberOf, textsOf, unique, type Network } from "./map.ts";

/** The time after the last message of a route event in which the event is live. */
export const ROUTE_LIFE: Duration = 3_600_000;

/** The count of prefixes of a leak that makes it moderate. */
export const LARGE_LEAK = 1000;

/** The most prefixes in the parameters of a report. */
export const PREFIX_LIMIT = 20;

/** This function gives the time of a field with no time zone, in UTC. A text with a time zone keeps it. */
export function utcOf(record: Fields, field: string): Instant | undefined {
  const text = textOrNumberOf(record, field);
  if (text === undefined || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.test(text)) return undefined;
  const time = Date.parse(/(Z|[+-]\d{2}:\d{2})$/.test(text) ? text : `${text}Z`);
  return Number.isFinite(time) ? time : undefined;
}

/** This function tells if an event is live by its last message. An event with no time of a message stays live, and the map tells of the change. */
function isRecent(record: Fields, field: string, now: Instant): boolean {
  const last = utcOf(record, field);
  return last === undefined || now - last <= ROUTE_LIFE;
}

/** This function tells if a hijack is live. Cloudflare does not call a live hijack stale, and its wrong route was there in the last hour. */
export function hijackIsLive(record: Fields, now: Instant): boolean {
  if (record["is_stale"] === true) return false;
  return (numberOf(record, "on_going_count") ?? 0) > 0 || isRecent(record, "max_hijack_ts", now);
}

/** This function tells if a leak is live: Cloudflare did not finish it, or its last message is of the last hour. */
export function leakIsLive(record: Fields, now: Instant): boolean {
  return record["finished"] === false || isRecent(record, "max_ts", now);
}

/** This function gives the numbers of the networks of an event, with the cause first. */
function asnsOf(record: Fields): readonly string[] {
  const first = textOrNumberOf(record, "hijacker_asn") ?? textOrNumberOf(record, "leak_asn");
  return unique([...(first === undefined ? [] : [first]), ...textsOf(record, "victim_asns"), ...textsOf(record, "leak_seg")], (asn) => asn);
}

/**
 * This function gives the body of an event. The answer holds the names of the networks in one list next to the events.
 * The body is the event with the names of only its own networks, so one observation is enough for its report.
 */
export function routeBody(record: Fields, result: Fields): string {
  const asns = new Set(asnsOf(record));
  const info = listOf(result, "asn_info").filter((each) => asns.has(textOrNumberOf(each, "asn") ?? ""));
  return JSON.stringify({ ...record, asn_info: info });
}

/** This function gives the networks of an event with their names. */
function networksOf(record: Fields, asns: readonly string[]): readonly Network[] {
  const names = new Map(listOf(record, "asn_info").map((each) => [textOrNumberOf(each, "asn"), textOrNumberOf(each, "org_name")]));
  return asns.map((asn) => {
    const name = names.get(asn);
    return { asn, ...(name === undefined ? {} : { name }) };
  });
}

/** This function runs the map of one record. It does not throw. */
function mapped(observation: Observation, what: string, result: (record: Fields) => MapResult): MapResult {
  try {
    const parsed = parsedObservation(observation, "id", what);
    return parsed.ok ? result(parsed.record) : parsed.result;
  } catch (error) {
    return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
  }
}

/** This function gives one parameter with its value as a text, or no value. */
const parameter = (record: Fields, field: string): readonly string[] => {
  const text = textOrNumberOf(record, field);
  return text === undefined ? [] : [text];
};

/** The facts of a route event that differ between a hijack and a leak. */
interface RouteEvent {
  readonly source: SourceId;
  readonly start: Instant;
  readonly severity: Severity;
  readonly certainty: Certainty;
  readonly networks: readonly Network[];
  readonly headline: string;
  readonly parameters: Readonly<Record<string, readonly string[]>>;
}

/** This function gives the report of a route event. */
function routeReport(observation: Observation, record: Fields, event: RouteEvent) {
  return reportOf(observation, {
    source: event.source,
    key: textOrNumberOf(record, "id")!,
    sent: event.start,
    ends: undefined,
    kind: BGP_KIND,
    severity: event.severity,
    certainty: event.certainty,
    correlation: [],
    areas: [],
    areaText: undefined,
    about: event.networks.map(networkSubject),
    headline: event.headline,
    description: undefined,
    web: ROUTING_PAGE,
    parameters: event.parameters,
  });
}

/** This function maps one observation of the route hijacks. It does not throw. A body that it does not understand gives a fatal problem. */
export function mapHijack(observation: Observation): MapResult {
  return mapped(observation, "route hijack", (record) => {
    const problems = new Problems();
    const start = utcOf(record, "min_hijack_ts");
    const hijacker = textOrNumberOf(record, "hijacker_asn");
    if (start === undefined) problems.add("min_hijack_ts", "the hijack has no start in UTC: the map makes no report", "fatal");
    if (hijacker === undefined) problems.add("hijacker_asn", "the hijack names no network: the map makes no report", "fatal");
    if (start === undefined || hijacker === undefined) return { reports: [], problems: problems.list };
    const [cause, ...victims] = networksOf(record, asnsOf(record));
    const prefixes = textsOf(record, "prefixes");
    const report = routeReport(observation, record, {
      source: HIJACKS_SOURCE,
      start,
      severity: "moderate",
      // The score is an estimate of Cloudflare, not a confirmation of the owner of the addresses.
      certainty: "likely",
      networks: [...victims, cause!],
      headline: `Cloudflare Radar: a possible route hijack: ${networkName(cause!)} announces addresses of ${victims.length === 0 ? "a different network" : placeOf(victims.map(networkName))}`,
      parameters: {
        confidence: parameter(record, "confidence_score"),
        prefix: prefixes.slice(0, PREFIX_LIMIT),
        prefixes: [String(prefixes.length)],
        messages: parameter(record, "hijack_msgs_count"),
        tag: listOf(record, "tags").flatMap((tag) => parameter(tag, "name")),
      },
    });
    return { reports: [report], problems: problems.list };
  });
}

/** This function maps one observation of the route leaks. It does not throw. A body that it does not understand gives a fatal problem. */
export function mapLeak(observation: Observation): MapResult {
  return mapped(observation, "route leak", (record) => {
    const problems = new Problems();
    const start = utcOf(record, "min_ts") ?? utcOf(record, "detected_ts");
    const leaker = textOrNumberOf(record, "leak_asn");
    if (start === undefined) problems.add("min_ts", "the leak has no start in UTC: the map makes no report", "fatal");
    if (leaker === undefined) problems.add("leak_asn", "the leak names no network: the map makes no report", "fatal");
    if (start === undefined || leaker === undefined) return { reports: [], problems: problems.list };
    const networks = networksOf(record, asnsOf(record));
    const prefixes = numberOf(record, "prefix_count");
    if (prefixes === undefined) problems.add("prefix_count", "the leak has no count of prefixes: its severity is minor", "note");
    const report = routeReport(observation, record, {
      source: LEAKS_SOURCE,
      start,
      severity: prefixes !== undefined && prefixes >= LARGE_LEAK ? "moderate" : "minor",
      // Cloudflare gives no score for a leak.
      certainty: "possible",
      networks,
      headline: `Cloudflare Radar: a possible route leak: ${networkName(networks[0]!)}${prefixes === undefined ? "" : `, ${prefixes} ${prefixes === 1 ? "prefix" : "prefixes"}`}`,
      parameters: {
        prefixes: parameter(record, "prefix_count"),
        origins: parameter(record, "origin_count"),
        messages: parameter(record, "leak_count"),
        peers: parameter(record, "peer_count"),
        path: textsOf(record, "leak_seg"),
      },
    });
    return { reports: [report], problems: problems.list };
  });
}
