/** The descriptor of the source of Wikimedia: the facts that the core uses for the schedule, the health and the measures. */

import type { MeasureDeclaration, SourceDescriptor } from "@mark1russell7/alerts";

import { BURST_MEASURE, EDITS_MEASURE, SOURCE_ID } from "./map.ts";

/** The time between two fetches. */
export const WIKIMEDIA_INTERVAL: number = 5 * 60_000;

/** The two measures of the source: the rate of all the human edits, and the rate of each burst. */
export const WIKIMEDIA_MEASURES: readonly MeasureDeclaration[] = [
  { id: EDITS_MEASURE, dimension: "online-attention", title: "Human edits of the articles of all the Wikipedias", unit: "{edit}/min", area: "world", moves: "both", baseline: "none", cadence: WIKIMEDIA_INTERVAL },
  { id: BURST_MEASURE, dimension: "online-attention", title: "Human edits of one subject in three languages or more, at ten times its normal rate or more", unit: "{edit}/h", area: "world", moves: "rise", baseline: "expected" },
];

/** The descriptor. The source gives readings and no event, so it has no kind. */
export const WIKIMEDIA_DESCRIPTOR: SourceDescriptor = {
  id: SOURCE_ID,
  title: "Wikimedia: bursts of human edits of Wikipedia on one subject in many languages",
  origins: ["wikimedia-foundation"],
  dependsOn: ["provider:wikimedia"],
  uses: ["internet", "dns", "power"],
  kinds: [],
  coverage: [],
  transport: "poll",
  interval: WIKIMEDIA_INTERVAL,
  // One read of the stream takes up to 10 seconds, and the lookups follow it.
  slowAfter: 45_000,
  // Each fetch gives one observation, because people edit Wikipedia at each hour.
  maxQuiet: 4 * WIKIMEDIA_INTERVAL,
  auth: "none",
  measures: WIKIMEDIA_MEASURES,
};
