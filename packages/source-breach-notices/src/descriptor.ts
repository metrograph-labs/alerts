/**
 * The descriptor of each list of data breach notices: the facts that the core uses for the schedule, the health and
 * the coverage. A list is a stream: a report stays until the end that the map gives to it.
 */

import type { SourceDescriptor } from "@mark1russell7/alerts";

import { NOTICE_KIND, type NoticeProvider } from "./providers.ts";

/**
 * This function gives the descriptor of one source. A notice has no area: the state is the regulator, not the place of
 * the harm. Thus the coverage is the whole Earth.
 */
export function noticeDescriptor(provider: NoticeProvider): SourceDescriptor {
  return {
    id: provider.id,
    title: provider.title,
    origins: [provider.origin],
    dependsOn: provider.dependsOn,
    uses: ["internet", "dns", "power"],
    kinds: [NOTICE_KIND],
    coverage: "global",
    transport: "poll",
    interval: provider.interval,
    slowAfter: provider.slowAfter,
    maxQuiet: provider.maxQuiet,
    auth: "none",
  };
}
