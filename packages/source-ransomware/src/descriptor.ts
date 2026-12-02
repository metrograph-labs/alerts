/**
 * The descriptor of each source of ransomware claims: the facts that the core uses for the schedule, the health and the
 * coverage. A feed is a stream: a report stays until the end that the map gives to it.
 */

import type { SourceDescriptor } from "@mark1russell7/alerts";

import { CLAIM_KIND, CLAIM_ORIGIN, type RansomProvider } from "./providers.ts";

/** This function gives the descriptor of one source. A claim has no area, so the coverage is the whole Earth. */
export function ransomDescriptor(provider: RansomProvider): SourceDescriptor {
  return {
    id: provider.id,
    title: provider.title,
    origins: [CLAIM_ORIGIN],
    dependsOn: provider.dependsOn,
    uses: ["internet", "dns", "power"],
    kinds: [CLAIM_KIND],
    coverage: "global",
    transport: "poll",
    interval: provider.interval,
    slowAfter: provider.slowAfter,
    maxQuiet: provider.maxQuiet,
    auth: "none",
  };
}
