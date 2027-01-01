/**
 * The canary check of the Energy-Charts source. The meter gives a value each second, and the API publishes the values
 * each minute. Thus a fetch with no recent complete minute tells of an old series.
 */

import { ageCanary, newestObserved, type CanaryResult, type Instant, type Observation } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";

import { MEASURE_DELAY_MS } from "./descriptor.ts";
import { ENERGY_CHARTS_FILE_LICENSE, minuteStart, MINUTE_MS } from "./map.ts";

/**
 * The largest age of the start of the newest complete minute at its fetch. At a fetch, the newest complete minute
 * starts at most 1 minute and `MEASURE_DELAY_MS` before it. The limit adds 1 minute of margin: 6 minutes.
 */
export const NEWEST_MAX_AGE_MS: number = MEASURE_DELAY_MS + 2 * MINUTE_MS;

/** This function gives the start of the minute of an observation, or `undefined` for a body that is not one minute. */
function startOf(observation: Observation): Instant | undefined {
  try {
    const fields: unknown = JSON.parse(observation.body);
    return isRecord(fields) ? minuteStart(fields["minute"]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * This function examines the observations of one fetch against the canary. The check passes when the start of the
 * newest minute is at most `NEWEST_MAX_AGE_MS` older than its fetch. The reason names the hourly file when the minutes come
 * from it, because the API did not answer then. The function is pure.
 */
export function checkCanary(observations: readonly Observation[]): CanaryResult {
  const newest = newestObserved(observations, startOf);
  // No observation: the window has no complete minute, so the newest minute is older than the window (AL-269).
  if (observations.length === 0) return { pass: false, reason: "the fetch has no complete minute of the grid frequency: the meter has a gap", late: true };
  if (newest === undefined) return { pass: false, reason: "the fetch has no complete minute of the grid frequency" };
  const text = new Date(newest.time).toISOString().replace(".000Z", "Z");
  const cover = observations.some(({ body }) => body.includes(ENERGY_CHARTS_FILE_LICENSE)) ? " in the hourly file, because the API did not answer," : "";
  return ageCanary({ item: `the newest minute of the grid frequency${cover} starts at ${text}`, newest: newest.time, fetched: newest.fetched, limit: NEWEST_MAX_AGE_MS });
}
