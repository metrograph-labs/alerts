/**
 * The canary check of the Digitraffic rail source. Trains run in Finland at each hour of the day, also freight trains at
 * night. Each running train reports its stops. Thus a newest actual time that is much older than its fetch tells of a
 * stopped feed.
 */

import { ageCanary, type CanaryResult, type Instant, type Observation } from "@mark1russell7/alerts";

import { MINUTE_MS } from "./descriptor.ts";
import { newestOf } from "./map.ts";

/** The largest age of the newest actual time of a running train at its fetch: 30 minutes. */
export const NEWEST_MAX_AGE_MS: number = 30 * MINUTE_MS;

/**
 * This function examines the observations of one fetch against the canary. The check passes when the newest actual time
 * of a running train is at most `NEWEST_MAX_AGE_MS` older than its fetch. The function is pure.
 */
export function checkCanary(observations: readonly Observation[]): CanaryResult {
  let newest: { readonly time: Instant; readonly fetched: Instant } | undefined;
  for (const observation of observations) {
    const time = newestOf(observation.body);
    if (time !== undefined && (newest === undefined || time > newest.time)) newest = { time, fetched: observation.fetched };
  }
  if (newest === undefined) return { pass: false, reason: "the fetch has no running train with an actual time" };
  return ageCanary({ item: `the newest actual time of a train is ${new Date(newest.time).toISOString()}`, newest: newest.time, fetched: newest.fetched, limit: NEWEST_MAX_AGE_MS });
}
