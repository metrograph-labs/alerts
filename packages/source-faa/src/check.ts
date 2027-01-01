/**
 * The canary check of the FAA source. The FAA updates the status approximately one time each minute, also with no delay. Thus a
 * fetch with an old update tells of a stopped status.
 */

import { ageCanary, newestObserved, type CanaryResult, type Instant, type Observation } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";

/** The largest age of the update of the status at its fetch: 15 minutes. */
export const STATUS_MAX_AGE_MS: number = 15 * 60_000;

/** This function gives the time of the update of a census, or `undefined` for a body that is not a census. */
function updateOf(observation: Observation): Instant | undefined {
  try {
    const fields: unknown = JSON.parse(observation.body);
    const time = isRecord(fields) && typeof fields["status"] === "string" ? Date.parse(fields["status"]) : Number.NaN;
    return Number.isFinite(time) ? time : undefined;
  } catch {
    return undefined;
  }
}

/** This function examines the observations of one fetch against the canary. The function is pure. */
export function checkCanary(observations: readonly Observation[]): CanaryResult {
  const newest = newestObserved(observations, updateOf);
  if (newest === undefined) return { pass: false, reason: "the fetch has no census of the airport status" };
  const text = new Date(newest.time).toISOString().replace(".000Z", "Z");
  return ageCanary({ item: `the airport status has the update ${text}`, newest: newest.time, fetched: newest.fetched, limit: STATUS_MAX_AGE_MS });
}
