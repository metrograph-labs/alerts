/** The descriptor of the press releases of the Federal Reserve Board: the facts that the core uses for the schedule and the health. */

import type { Duration, SourceDescriptor } from "@mark1russell7/alerts";

import { FED_ORIGIN, SOURCE_ID } from "./map.ts";
import { ENFORCEMENT_KIND, FOMC_KIND } from "./release.ts";

/** The time between two fetches. The Board gives a statement of the FOMC at a set minute, so a short interval makes the report early. */
export const FED_INTERVAL: Duration = 5 * 60_000;

/** The longest normal time of one fetch. A fetch is two conditional requests. */
export const FED_SLOW_AFTER: Duration = 20_000;

/**
 * The descriptor of the source. It has no canary: a week with no release of the FOMC is normal. A feed with no entry is a failure of the
 * fetch, because each feed keeps its last releases. A release has no area, so the coverage is the whole Earth.
 */
export const FED_DESCRIPTOR: SourceDescriptor = {
  id: SOURCE_ID,
  title: "Federal Reserve Board: the releases of the FOMC and the enforcement actions",
  origins: [FED_ORIGIN],
  dependsOn: ["provider:federal-reserve"],
  uses: ["internet", "dns", "power"],
  kinds: [FOMC_KIND, ENFORCEMENT_KIND],
  coverage: "global",
  transport: "poll",
  interval: FED_INTERVAL,
  slowAfter: FED_SLOW_AFTER,
  auth: "none",
};
