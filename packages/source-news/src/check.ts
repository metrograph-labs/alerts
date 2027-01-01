/**
 * The canary check of the news source. GDELT adds news articles each 15 minutes, and the query asks for broad hazard
 * themes. An old newest article tells of a stop of the DOC API, or of a change of its format.
 */

import { ageCanary, type CanaryResult, type Instant, type Observation } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";

/** The largest age of the newest article of the list at its fetch: one hour, four updates of GDELT. */
export const ARTICLE_MAX_AGE_MS = 3_600_000;

/**
 * This function gives the time of the newest article of a head body. An empty list gives `null`. A body that is not a
 * head gives `undefined`.
 */
export function headNewest(body: string): Instant | null | undefined {
  try {
    const fields: unknown = JSON.parse(body);
    if (!isRecord(fields) || typeof fields["head"] !== "string") return undefined;
    const newest = fields["newest"];
    return typeof newest === "number" && Number.isFinite(newest) ? newest : null;
  } catch {
    return undefined;
  }
}

/**
 * This function examines the observations of one fetch against the canary. The check passes when the newest article
 * of the list is at most `ARTICLE_MAX_AGE_MS` older than its fetch. The function is pure.
 */
export function checkCanary(observations: readonly Observation[]): CanaryResult {
  let head: { readonly newest: Instant | null; readonly fetched: Instant } | undefined;
  for (const observation of observations) {
    const newest = headNewest(observation.body);
    if (newest !== undefined) head = { newest, fetched: observation.fetched };
  }
  if (head === undefined) return { pass: false, reason: "the fetch has no head" };
  if (head.newest === null) return { pass: false, reason: "the list of the fetch has no article" };
  return ageCanary({ item: `the newest article is of ${new Date(head.newest).toISOString()}`, newest: head.newest, fetched: head.fetched, limit: ARTICLE_MAX_AGE_MS });
}
