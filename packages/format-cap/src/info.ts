/**
 * The choice of the language of a CAP message. A message has one or more info blocks for each language. `chooseInfo` chooses
 * a block, and the language of that block is the language of the reports. The map then gives one report for each block of that
 * language (`capReports`).
 */

import type { CapInfo } from "./read.ts";

/** The languages of the choice when the configuration gives none. */
export const DEFAULT_LANGUAGES: readonly string[] = ["en-US"];

/** This function gives the first part of a language tag, in lower case. For example, `en-US` gives `en`. */
export const primaryOf = (language: string): string => (language.split("-", 1)[0] ?? "").toLowerCase();

/**
 * This function chooses one info block. The function tries each language of the list in order. A
 * language matches in full, with no change of case, or else by its first part: `en-US` gives `en-GB`.
 * Thus a reader of English gets English before the next language. When no language matches, the
 * function gives the first block. A message with no info block gives `undefined`.
 */
export function chooseInfo(infos: readonly CapInfo[], languages: readonly string[] = DEFAULT_LANGUAGES): CapInfo | undefined {
  for (const wanted of languages) {
    const exact = infos.find((info) => info.language.toLowerCase() === wanted.toLowerCase());
    if (exact !== undefined) return exact;
    const primary = primaryOf(wanted);
    const near = infos.find((info) => primaryOf(info.language) === primary);
    if (near !== undefined) return near;
  }
  return infos[0];
}
