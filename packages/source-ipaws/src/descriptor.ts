/**
 * The descriptor of the IPAWS source: the facts that the core uses for the schedule, the health
 * and the coverage.
 */

import { hasKind, type SourceDescriptor } from "@mark1russell7/alerts";
import { NWS_KINDS, US_COVERAGE } from "@mark1russell7/alerts-format-nws";
import { ORIGINS, SOURCE_ID } from "./map.ts";

/**
 * The parts of the taxonomy that the feed carries, from the record of the source in the atlas. IPAWS gets a weather message of
 * the NWS only when it is also a message for the phones (`WEA_EVENT_CODES`). The other alerting authorities send the civil
 * messages and some weather messages of their own.
 *
 * The feed has no winter storm, no heat, no river flood and no marine warning of the NWS. A code of the tables that is not in
 * one of these parts is not a claim of the source. Thus the coverage shows the gap when only this source is up.
 */
export const IPAWS_CARRIES: readonly string[] = [
  "cbrne.hazardous-materials",
  "cbrne.radiological",
  "env.air-stagnation",
  "env.smoke",
  "fire.wildfire",
  "geo.tsunami",
  "infra.telecom.911-outage",
  "met.blowing-dust",
  "met.dust-storm",
  "met.flood.coastal",
  "met.flood.flash",
  "met.freeze",
  "met.frost",
  "met.outlook",
  "met.special",
  "met.surge",
  "met.thunderstorm",
  "met.tornado",
  "met.tropical",
  "met.wind",
  "met.winter.snow-squall",
  "safety",
  "security",
  "system",
];

/**
 * The descriptor of the IPAWS source. The source has no canary: the feed has no keepalive message,
 * and a quiet feed is normal. Gaps of 12 hours with no alert occur. The lateness of the NWS API
 * source against this source examines its content.
 */
export const IPAWS_DESCRIPTOR: SourceDescriptor = {
  id: SOURCE_ID,
  title: "FEMA IPAWS public alert feed (IPAWS-OPEN)",
  origins: [ORIGINS.nws, ORIGINS.authority],
  // The feed answers through the Cloudflare network (apps.fema.gov)
  dependsOn: ["provider:fema-ipaws", "cdn:cloudflare", "carrier:ipaws-open"],
  uses: ["internet", "dns", "power"],
  kinds: NWS_KINDS.filter((kind) => hasKind(IPAWS_CARRIES, kind)),
  exact: true,
  coverage: US_COVERAGE,
  transport: "poll",
  interval: 60_000,
  slowAfter: 10_000,
  auth: "none",
};
