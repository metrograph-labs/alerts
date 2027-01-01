/**
 * The map function of the NWWS-OI source: one observation (one CAP message of the NWS from the stream of NWWS-OI) to
 * its reports in the one format of the system. The function is pure and total. The map of the message is
 * `mapCap` of format-cap: one report for each info block in the chosen language.
 */

import type { MapResult, Observation, SourceId } from "@mark1russell7/alerts";
import { mapCap, NWS_PROFILE } from "@mark1russell7/alerts-format-cap";
import { NWS_ORIGIN, US_REGIONS } from "@mark1russell7/alerts-format-nws";

/** The id of this source. */
export const SOURCE_ID = "nwws" as SourceId;

/**
 * This function maps one observation of NWWS-OI to reports. The body is one CAP alert of the NWS. Each report has the
 * fields of one info block in the first language of `languages` that the message has. The function does not throw: an
 * error is a fatal problem.
 */
export function mapObservation(observation: Observation, languages?: readonly string[]): MapResult {
  // Each message of the stream comes from the NWS. A message of the NWS has keyed areas: the shapes of an area element decide for it.
  return mapCap(observation, { source: SOURCE_ID, origin: NWS_ORIGIN, keyed: true, region: US_REGIONS, profile: NWS_PROFILE, ...(languages === undefined ? {} : { languages }) });
}
