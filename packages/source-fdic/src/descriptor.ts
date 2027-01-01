/** The descriptor of the failed banks of the FDIC: the facts that the core uses for the schedule, the health and the coverage. */

import type { Duration, SourceDescriptor } from "@mark1russell7/alerts";

import { FAILURE_KIND, FDIC_ORIGIN, SOURCE_ID } from "./map.ts";

/** The time between two fetches. A regulator closes a bank at the end of a business day, usually a Friday. */
export const FDIC_INTERVAL: Duration = 15 * 60_000;

/** The longest normal time of one fetch. */
export const FDIC_SLOW_AFTER: Duration = 15_000;

/**
 * The descriptor of the source. It has no canary: a month with no failure is normal. Each answer holds the newest failures of
 * all years, so an empty answer is a failure of the fetch. A failure has no area, so the coverage is the whole Earth.
 *
 * Each answer holds all the failures in effect, so the listing is a snapshot. The FDIC can name the acquirer after the first
 * record. The record then changes, and the old version leaves the list and ends. Without the snapshot, the old version stays in
 * effect for 30 days, and the incident keeps its higher severity.
 */
export const FDIC_DESCRIPTOR: SourceDescriptor = {
  id: SOURCE_ID,
  title: "FDIC BankFind: the banks that a regulator closed",
  origins: [FDIC_ORIGIN],
  dependsOn: ["provider:fdic"],
  uses: ["internet", "dns", "power"],
  kinds: [FAILURE_KIND],
  coverage: "global",
  transport: "poll",
  interval: FDIC_INTERVAL,
  slowAfter: FDIC_SLOW_AFTER,
  auth: "none",
  listing: "snapshot",
};
