/**
 * The press releases of the Federal Reserve Board that give a report. The feed `press_monetary` holds the releases of the
 * Federal Open Market Committee (FOMC) and other monetary releases. The feed `press_enforcement` holds the enforcement actions.
 * The reader finds the type of a release from its title.
 */

/** The two feeds of the source, by their name in the URL. */
export const FEEDS = ["press_monetary", "press_enforcement"] as const;

/** The name of a feed. */
export type FeedName = (typeof FEEDS)[number];

/** The type of a release that gives a report. */
export type ReleaseType = "statement" | "projections" | "minutes" | "fomc" | "enforcement" | "termination";

/** The kind of the reports of the FOMC. */
export const FOMC_KIND = "market.release.fomc";

/** The kind of the reports of the enforcement actions. */
export const ENFORCEMENT_KIND = "civic.economy.enforcement";

/** The names of the FOMC in a title. */
const FOMC = /\bFOMC\b|\bFederal Open Market Committee\b/i;

/**
 * This function gives the type of a release, or `undefined` for a release that gives no report. A monetary release that does not
 * name the FOMC gives none, for example the minutes of the discount rate meetings.
 */
export function releaseType(feed: FeedName, title: string): ReleaseType | undefined {
  if (feed === "press_enforcement") return /\bterminat(?:ion|es)\b/i.test(title) ? "termination" : "enforcement";
  if (!FOMC.test(title)) return undefined;
  if (/\bprojections\b/i.test(title)) return "projections";
  if (/\bminutes\b/i.test(title)) return "minutes";
  return /\bstatement\b/i.test(title) ? "statement" : "fomc";
}

/** This function gives the kind of the report of a release. */
export function kindOfRelease(type: ReleaseType): string {
  return type === "enforcement" || type === "termination" ? ENFORCEMENT_KIND : FOMC_KIND;
}
