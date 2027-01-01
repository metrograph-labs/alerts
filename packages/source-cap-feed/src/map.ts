/**
 * The map function of the source of a CAP feed: one observation (one CAP message of the feed) to its reports in the
 * one format of the system. The function is pure and total. The map of the message is `mapCap` of format-cap.
 */

import type { MapResult, Observation } from "@mark1russell7/alerts";
import { mapCap, NWS_PROFILE } from "@mark1russell7/alerts-format-cap";

import type { CapFeed } from "./feed.ts";

/**
 * This function maps one observation of a feed to reports: one report for each info block in the chosen language.
 * Each report has the source and the origin of the feed. The profile of the feed reads the codes of its authority. The
 * function does not throw: an error is a fatal problem.
 */
export function mapObservation(observation: Observation, { id, origin, keyed = false, languages, coverage, profile = NWS_PROFILE }: CapFeed): MapResult {
  return mapCap(observation, { source: id, origin, keyed, region: coverage, profile, ...(languages === undefined ? {} : { languages }) });
}
