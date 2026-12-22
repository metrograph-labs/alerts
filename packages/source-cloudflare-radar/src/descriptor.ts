/**
 * The descriptors of the sources of Cloudflare Radar: the facts that the core uses for the schedule, the health and
 * the coverage.
 */

import type { SourceDescriptor } from "@mark1russell7/alerts";

import {
  ANOMALIES_SOURCE,
  ATTACKS_L3_SOURCE,
  ATTACKS_L7_SOURCE,
  BGP_KIND,
  CLOUD_KIND,
  DDOS_KIND,
  DNS_KIND,
  DNS_SOURCE,
  HIJACKS_SOURCE,
  LEAKS_SOURCE,
  OUTAGE_KIND,
  OUTAGES_SOURCE,
  RADAR_INTERVAL,
  RADAR_KINDS,
  RADAR_ORIGIN,
  RADAR_PROVIDER,
  RADAR_SLOW_AFTER,
  SERIES_INTERVAL,
} from "./feed.ts";

/**
 * The descriptor of the outages. The analysts of Cloudflare confirm each outage of the whole internet. The source asks for
 * the list with a token. It has no canary: a day with no outage is normal.
 */
export const OUTAGES_DESCRIPTOR: SourceDescriptor = {
  id: OUTAGES_SOURCE,
  title: "Cloudflare Radar: the confirmed internet outages and shutdowns of the outage center",
  origins: [RADAR_ORIGIN],
  dependsOn: [RADAR_PROVIDER],
  uses: ["internet", "dns", "power"],
  kinds: RADAR_KINDS,
  coverage: "global",
  transport: "poll",
  interval: RADAR_INTERVAL,
  slowAfter: RADAR_SLOW_AFTER,
  auth: "key",
  listing: "snapshot",
};

/**
 * The descriptor of the traffic anomalies. A model of Cloudflare finds each drop of the traffic of a country, a network
 * or a cloud region. The source shares the origin and the token of the outages.
 */
export const ANOMALIES_DESCRIPTOR: SourceDescriptor = {
  id: ANOMALIES_SOURCE,
  title: "Cloudflare Radar: the traffic anomalies of the countries, the networks and the cloud regions",
  origins: [RADAR_ORIGIN],
  dependsOn: [RADAR_PROVIDER],
  uses: ["internet", "dns", "power"],
  kinds: [OUTAGE_KIND, CLOUD_KIND],
  coverage: "global",
  transport: "poll",
  interval: RADAR_INTERVAL,
  slowAfter: RADAR_SLOW_AFTER,
  auth: "key",
  listing: "snapshot",
};

/** The facts that the route events and the series share. Each source has the origin and the token of the outages. */
const SHARED = {
  origins: [RADAR_ORIGIN],
  dependsOn: [RADAR_PROVIDER],
  uses: ["internet", "dns", "power"],
  coverage: "global",
  transport: "poll",
  slowAfter: RADAR_SLOW_AFTER,
  auth: "key",
  listing: "snapshot",
} as const satisfies Partial<SourceDescriptor>;

/** The descriptor of the route hijacks with a high confidence. */
export const HIJACKS_DESCRIPTOR: SourceDescriptor = { ...SHARED, id: HIJACKS_SOURCE, title: "Cloudflare Radar: the route hijacks with a high confidence", kinds: [BGP_KIND], interval: RADAR_INTERVAL };

/** The descriptor of the route leaks. */
export const LEAKS_DESCRIPTOR: SourceDescriptor = { ...SHARED, id: LEAKS_SOURCE, title: "Cloudflare Radar: the route leaks", kinds: [BGP_KIND], interval: RADAR_INTERVAL };

/** The descriptor of the bursts of attacks on the application layer. */
export const ATTACKS_L7_DESCRIPTOR: SourceDescriptor = { ...SHARED, id: ATTACKS_L7_SOURCE, title: "Cloudflare Radar: the bursts of attacks on web sites (layer 7)", kinds: [DDOS_KIND], interval: SERIES_INTERVAL };

/** The descriptor of the bursts of attacks on the network layers. */
export const ATTACKS_L3_DESCRIPTOR: SourceDescriptor = { ...SHARED, id: ATTACKS_L3_SOURCE, title: "Cloudflare Radar: the bursts of attacks on networks (layers 3 and 4)", kinds: [DDOS_KIND], interval: SERIES_INTERVAL };

/** The descriptor of the DNS failures. */
export const DNS_DESCRIPTOR: SourceDescriptor = { ...SHARED, id: DNS_SOURCE, title: "Cloudflare Radar: the rises of the DNS failures", kinds: [DNS_KIND], interval: SERIES_INTERVAL };
