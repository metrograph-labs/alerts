/**
 * The canary check of the FIRMS source. Each fetch reads the dates of the data of each product. The satellites pass each
 * place two times each day. Thus a product is old when it has no data of the day of its fetch or of the day before.
 */

import { ageCanary, newestAt, type CanaryResult, type Observation } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";

import { AVAILABILITY_TYPE } from "./map.ts";

/** The largest age of the newest date of the data at a fetch, in days of UTC. The day of the fetch and the day before pass. */
export const NEWEST_MAX_DAYS = 1;

const DAY_MS = 86_400_000;

/** This function gives the newest date of the data at the day `today`, or `undefined` for a body with no dates. */
function newestOf(observation: Observation, today: number): string | undefined {
  try {
    const fields: unknown = JSON.parse(observation.body);
    if (!isRecord(fields) || fields["type"] !== AVAILABILITY_TYPE || !isRecord(fields["products"])) return undefined;
    const dates = Object.values(fields["products"]).filter((date): date is string => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date));
    return newestAt(dates, today, (date) => Date.parse(date));
  } catch {
    return undefined;
  }
}

/**
 * This function examines the observations of one fetch against the canary. The check passes when the newest date of the
 * data of a product is at most `NEWEST_MAX_DAYS` before the day of the fetch in UTC. The function is pure.
 */
export function checkCanary(observations: readonly Observation[]): CanaryResult {
  for (const observation of observations) {
    // The dates have no time. Thus the age is from the start of the day of the fetch, in whole days.
    const today = Math.floor(observation.fetched / DAY_MS) * DAY_MS;
    const newest = newestOf(observation, today);
    if (newest === undefined) continue;
    return ageCanary({ item: `the newest data of the VIIRS products is of the day ${newest}`, newest: Date.parse(newest), fetched: today, limit: NEWEST_MAX_DAYS * DAY_MS });
  }
  return { pass: false, reason: "the fetch has no dates of the data" };
}
