/** The descriptor of the source of Manifold: the facts that the core uses for the schedule and the health. */

import type { Duration, SourceDescriptor } from "@mark1russell7/alerts";

import { MANIFOLD_ORIGIN, SIGNAL_KINDS, SOURCE_ID } from "./map.ts";

/** The time between two fetches. The limit of the API is 500 requests each minute, and a fetch is two requests. */
export const MANIFOLD_INTERVAL: Duration = 5 * 60_000;

/** The descriptor of the source. The markets are about the whole Earth. */
export const MANIFOLD_DESCRIPTOR: SourceDescriptor = {
  id: SOURCE_ID,
  title: "Manifold: new markets, large moves of a probability and results of a forecast market with play money",
  origins: [MANIFOLD_ORIGIN],
  dependsOn: ["provider:manifold"],
  uses: ["internet", "dns", "power"],
  kinds: Object.values(SIGNAL_KINDS),
  coverage: "global",
  transport: "poll",
  interval: MANIFOLD_INTERVAL,
  slowAfter: 20_000,
  auth: "none",
};
