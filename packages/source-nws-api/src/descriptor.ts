/**
 * The descriptor of the NWS API source: the facts that the core uses for the schedule, the health
 * and the coverage.
 */

import type { SourceDescriptor } from "@mark1russell7/alerts";
import { NWS_ALERT_KINDS, NWS_ORIGIN, US_COVERAGE } from "@mark1russell7/alerts-format-nws";
import { NWS_PROVIDER } from "./fetch.ts";
import { SOURCE_ID } from "./map.ts";

/** The descriptor of the NWS API source. */
export const NWS_DESCRIPTOR: SourceDescriptor = {
  id: SOURCE_ID,
  title: "NWS alerts API (api.weather.gov)",
  origins: [NWS_ORIGIN],
  // The NWS API answers through the Akamai network (api.weather.gov is a name of edgekey.net)
  dependsOn: [NWS_PROVIDER, "cdn:akamai"],
  uses: ["internet", "dns", "power"],
  kinds: NWS_ALERT_KINDS,
  exact: true,
  coverage: US_COVERAGE,
  transport: "poll",
  interval: 60_000,
  slowAfter: 10_000,
  auth: "none",
  canary: "The NWS sends a keepalive test message each 10 minutes. The check passes when the newest one is at most 15 minutes old.",
};
