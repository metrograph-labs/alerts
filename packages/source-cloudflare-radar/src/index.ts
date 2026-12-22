/**
 * The Cloudflare Radar sources of the alert system: the confirmed internet outages of the outage center and the traffic
 * anomalies. An anomaly is a drop of the traffic of a country, a network or a cloud region. The package also gives the route
 * hijacks, the route leaks, the bursts of attacks and the DNS failures. The API needs a token of Cloudflare.
 *
 * An outage gives a report of `infra.internet.outage`, `infra.internet.shutdown` or `infra.cloud.outage`. An anomaly
 * gives a report of `infra.internet.outage` or `infra.cloud.outage`. An anomaly that names an outage shares its key.
 *
 * The data of Cloudflare Radar is under the license CC BY-NC 4.0. Each report has the credit `RADAR_CREDIT` in its parameters.
 */

import type { MapResult, Observation, SourceDescriptor, SourceProcedures } from "@mark1russell7/alerts";

import { mapHijack, mapLeak } from "./bgp.ts";
import { ANOMALIES_DESCRIPTOR, ATTACKS_L3_DESCRIPTOR, ATTACKS_L7_DESCRIPTOR, DNS_DESCRIPTOR, HIJACKS_DESCRIPTOR, LEAKS_DESCRIPTOR, OUTAGES_DESCRIPTOR } from "./descriptor.ts";
import { createRadarFetch, type RadarFetchOptions, type RadarList } from "./fetch.ts";
import { mapAnomaly, mapOutage } from "./map.ts";
import { mapSeries } from "./series.ts";

export { hijackIsLive, LARGE_LEAK, leakIsLive, mapHijack, mapLeak, PREFIX_LIMIT, ROUTE_LIFE, routeBody, utcOf } from "./bgp.ts";
export { ANOMALIES_DESCRIPTOR, ATTACKS_L3_DESCRIPTOR, ATTACKS_L7_DESCRIPTOR, DNS_DESCRIPTOR, HIJACKS_DESCRIPTOR, LEAKS_DESCRIPTOR, OUTAGES_DESCRIPTOR } from "./descriptor.ts";
export { BURST_RULES, burstOf, FAILURE_FIELD, mapSeries, RATIO_NORMALIZATIONS, SERIES_SAMPLES, SERIES_STALE, seriesBody, VOLUME_FIELD } from "./series.ts";
export type { Burst, BurstRead, BurstRule, HourValue, SeriesBody } from "./series.ts";
export {
  ANOMALIES_PAGE,
  ANOMALIES_PATH,
  ANOMALIES_SOURCE,
  ASN_SYSTEM,
  ATTACKS_L3_PATH,
  ATTACKS_L3_SOURCE,
  ATTACKS_L7_PATH,
  ATTACKS_L7_SOURCE,
  ATTACKS_PAGE,
  AZURE_ALIASES,
  BGP_KIND,
  CLOUD_KIND,
  CLOUD_PROVIDERS,
  COUNTRY_SYSTEM,
  DDOS_KIND,
  DNS_KIND,
  DNS_PAGE,
  DNS_PATH,
  DNS_SOURCE,
  DOMAIN_SYSTEM,
  GEONAMES_SYSTEM,
  GRID_COLLAPSE_KIND,
  HIJACK_CONFIDENCE,
  HIJACKS_PATH,
  HIJACKS_SOURCE,
  LEAKS_PATH,
  LEAKS_SOURCE,
  OUTAGE_CENTER,
  OUTAGE_KEY_SYSTEM,
  OUTAGE_KIND,
  OUTAGES_PATH,
  OUTAGES_SOURCE,
  originRegion,
  PAGE_LIMIT,
  RADAR_BASE,
  RADAR_INTERVAL,
  RADAR_KINDS,
  RADAR_ORIGIN,
  RADAR_PROVIDER,
  RADAR_SLOW_AFTER,
  REGION_SYSTEM,
  ROUTING_PAGE,
  SERIES_INTERVAL,
  SHUTDOWN_KIND,
} from "./feed.ts";
export type { CloudProvider, OriginRegion } from "./feed.ts";
export { AUTH_ERROR_CODES, createRadarFetch, errorsDetail, failureOfRequest, isLive, RADAR_EVENT_LISTS, RADAR_LISTS, RADAR_SERIES_LISTS, RADAR_TIMEOUT_MS, readRecords, RECORD_CONTENT_TYPE } from "./fetch.ts";
export type { RadarEventFacts, RadarEventList, RadarFetchInput, RadarFetchOptions, RadarList, RadarListFacts, RadarSeriesFacts, RadarSeriesList, Records } from "./fetch.ts";
export { geonamesOfRegion } from "./regions.ts";
export { CAUSE_WORDS, CERTAINTY_OF_STATUS, HEADLINE_NAMES, mapAnomaly, mapOutage, RADAR_CREDIT, RADAR_SENDER, SCOPE_WORDS, SEVERITY_OF_ANOMALY, SEVERITY_OF_SCOPE } from "./map.ts";

/** The options of each source: the options of a fetch with no list. */
export type RadarSourceOptions = Omit<RadarFetchOptions, "list">;

/** This function makes the procedures of the outages. The source has no canary and no `locate`: it asks for no point. */
export function createRadarOutagesSource(options: RadarSourceOptions): SourceProcedures {
  const fetch = createRadarFetch({ ...options, list: "outages" });
  return {
    describe: () => OUTAGES_DESCRIPTOR,
    // The signal of the caller stops the fetch at its limit, also in the wait of the pace.
    fetch: (input, signal) => fetch(input, signal),
    map: ({ observation }) => mapOutage(observation),
  };
}

/** This function makes the procedures of the traffic anomalies. The source has no canary and no `locate`. */
export function createRadarAnomaliesSource(options: RadarSourceOptions): SourceProcedures {
  const fetch = createRadarFetch({ ...options, list: "anomalies" });
  return {
    describe: () => ANOMALIES_DESCRIPTOR,
    fetch: (input, signal) => fetch(input, signal),
    map: ({ observation }) => mapAnomaly(observation),
  };
}

/** This function makes the procedures of one more list from its descriptor and its map function. */
const sourceOf =
  (list: RadarList, descriptor: SourceDescriptor, map: (observation: Observation) => MapResult) =>
  (options: RadarSourceOptions): SourceProcedures => {
    const fetch = createRadarFetch({ ...options, list });
    return { describe: () => descriptor, fetch: (input, signal) => fetch(input, signal), map: ({ observation }) => map(observation) };
  };

/** This function makes the procedures of the route hijacks. */
export const createRadarHijacksSource: (options: RadarSourceOptions) => SourceProcedures = sourceOf("hijacks", HIJACKS_DESCRIPTOR, mapHijack);

/** This function makes the procedures of the route leaks. */
export const createRadarLeaksSource: (options: RadarSourceOptions) => SourceProcedures = sourceOf("leaks", LEAKS_DESCRIPTOR, mapLeak);

/** This function makes the procedures of the bursts of attacks on the application layer. */
export const createRadarAttacksL7Source: (options: RadarSourceOptions) => SourceProcedures = sourceOf("attacks-l7", ATTACKS_L7_DESCRIPTOR, mapSeries("attacks-l7"));

/** This function makes the procedures of the bursts of attacks on the network layers. */
export const createRadarAttacksL3Source: (options: RadarSourceOptions) => SourceProcedures = sourceOf("attacks-l3", ATTACKS_L3_DESCRIPTOR, mapSeries("attacks-l3"));

/** This function makes the procedures of the DNS failures. */
export const createRadarDnsSource: (options: RadarSourceOptions) => SourceProcedures = sourceOf("dns", DNS_DESCRIPTOR, mapSeries("dns"));

/** The function that makes each source of Cloudflare Radar, in the order of the fetches. */
export const RADAR_SOURCES: readonly ((options: RadarSourceOptions) => SourceProcedures)[] = [
  createRadarOutagesSource,
  createRadarAnomaliesSource,
  createRadarHijacksSource,
  createRadarLeaksSource,
  createRadarAttacksL7Source,
  createRadarAttacksL3Source,
  createRadarDnsSource,
];
