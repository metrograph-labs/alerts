/**
 * The source adapter of the alert system for the ransomware victim claims of RansomLook and Ransomfeed. Each row of
 * `RANSOM_PROVIDERS` is one source. Each recent claim of its feed gives one report. A claim is the word of a criminal
 * group, not a fact: each report says who claims the attack.
 *
 * The package keeps only the name of the victim, the group, the time, the country, the domain and the page of the
 * source. It does not keep the text, the magnet link or the screenshot of a post: such a text can hold personal data.
 */

import type { SourceProcedures } from "@mark1russell7/alerts";

import { ransomDescriptor } from "./descriptor.ts";
import { createRansomFetch, type RansomFetchOptions } from "./fetch.ts";
import { createRansomMap } from "./map.ts";
import type { RansomProvider } from "./providers.ts";

export { CLAIM_LIFE_MS, CLAIM_SYSTEM, claimCorrelation, cleanName, DAY_MS, domainOf, foldGroup, foldName, isClaimBody, MAX_NAME } from "./claim.ts";
export type { AnswerRead, ClaimBody, ClaimsRead } from "./claim.ts";
export { ransomDescriptor } from "./descriptor.ts";
export { CLAIM_CONTENT_TYPE, CLAIMS_PER_FETCH, createRansomFetch, FEED_TIMEOUT_MS, MIN_INTERVAL_MS, recentClaims } from "./fetch.ts";
export type { RansomFetchOptions } from "./fetch.ts";
export { createRansomMap, DOMAIN_SYSTEM, headlineOf, subjectsOf } from "./map.ts";
export { CLAIM_KIND, CLAIM_ORIGIN, RANSOM_PROVIDERS, RANSOMFEED, RANSOMLOOK } from "./providers.ts";
export type { RansomProvider } from "./providers.ts";
export { claimOfItem, NO_COUNTRY, NO_WEBSITE, readPubDate, readRansomfeed, ZONE_OFFSETS } from "./ransomfeed.ts";
export { readDiscovered, readRansomLook } from "./ransomlook.ts";

/**
 * This function makes the procedures of one source: `describe`, `fetch` and `map`. The source has no `check`: the
 * quiet timer of the descriptor finds a feed that stops. It has no `locate`: the source asks for no point. The fetch
 * does not use the watch.
 */
export function createRansomSource(provider: RansomProvider, options: RansomFetchOptions): SourceProcedures {
  const fetch = createRansomFetch(provider, options);
  const map = createRansomMap(provider);
  const descriptor = ransomDescriptor(provider);
  return {
    describe: () => descriptor,
    // The signal of the caller stops the fetch at its limit, also in the wait of the pace.
    fetch: (_input, signal) => fetch(signal),
    map: ({ observation }) => map(observation),
  };
}
