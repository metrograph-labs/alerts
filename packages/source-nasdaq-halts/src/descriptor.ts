/**
 * The descriptor of the trade halts of Nasdaq Trader: the facts that the core uses for the schedule, the health and the
 * coverage.
 */

import type { Duration, SourceDescriptor } from "@mark1russell7/alerts";

import { HALTS_ORIGIN, KIND_OF_CLASS, SOURCE_ID } from "./map.ts";

/** The failure domain of the host of the feed. */
export const HALTS_PROVIDER = "provider:nasdaq";

/** The CDN in front of the host. The answers have the header `x-cdn: Imperva`. */
export const HALTS_CDN = "cdn:imperva";

/** The time between two fetches. It is two times the shortest time that the terms permit. */
export const HALTS_INTERVAL: Duration = 120_000;

/** The longest normal time of one fetch. */
export const HALTS_SLOW_AFTER: Duration = 15_000;

/**
 * The descriptor of the source. Each fetch gives the whole list of the feed, so the listing is a snapshot. A halt that
 * leaves the list ends. It has no canary: a day with no halt is normal. A halt has no area, so the coverage is the whole Earth.
 */
export const HALTS_DESCRIPTOR: SourceDescriptor = {
  id: SOURCE_ID,
  title: "Nasdaq Trader: the trading halts of the US equity markets",
  origins: [HALTS_ORIGIN],
  dependsOn: [HALTS_PROVIDER, HALTS_CDN],
  uses: ["internet", "dns", "power"],
  kinds: Object.values(KIND_OF_CLASS),
  coverage: "global",
  transport: "poll",
  interval: HALTS_INTERVAL,
  slowAfter: HALTS_SLOW_AFTER,
  auth: "none",
  listing: "snapshot",
};
