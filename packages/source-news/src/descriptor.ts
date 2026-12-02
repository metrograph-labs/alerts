/**
 * The descriptor of the news source. The source asks the DOC 2.0 API of GDELT for news articles about hazards. The
 * source is a stream: a report stays until it expires, one day after the publication of its article.
 *
 * No configuration turns the source on yet. The runtime gives it a ladder with a model port in a later change.
 */

import type { SourceDescriptor } from "@mark1russell7/alerts";

import { NEWS_KINDS, NEWS_ORIGIN, SOURCE_ID } from "./map.ts";

/** The descriptor of the news source. */
export const NEWS_DESCRIPTOR: SourceDescriptor = {
  id: SOURCE_ID,
  title: "News articles about hazards from the GDELT DOC 2.0 API, read by a ladder of rules and language models",
  origins: [NEWS_ORIGIN],
  dependsOn: ["provider:gdelt"],
  uses: ["internet", "dns", "power"],
  kinds: NEWS_KINDS,
  coverage: "global",
  transport: "poll",
  interval: 900_000,
  slowAfter: 30_000,
  auth: "none",
  canary: "GDELT adds news articles each 15 minutes. The check passes when the newest article of the list is at most one hour older than the fetch.",
};
