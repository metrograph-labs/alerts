/**
 * This module finds a copy of a step of the document reader in the source of a package. The package of the fetches has one home
 * for the four steps (`createDocumentReader`, `createChangeReader` and `readDocument`). Before that home, each source had the
 * steps by hand, and a repair of one source did not reach the other sources.
 *
 * The scan reads the text with no comments. It finds the form of a step, not the name of a function.
 */
import { withoutComments } from "./source-copies.ts";

/** The steps of the document reader that leave a form in the text. */
export type DocumentStep = "the conditional request" | "the 304 rule" | "the bad-body rule" | "the observation";

/** A copy of a step in a file. */
export interface DocumentCopyFound {
  readonly step: DocumentStep;
  /** The line of the copy, from 1. */
  readonly line: number;
}

const FORMS: readonly (readonly [DocumentStep, RegExp])[] = [
  // A store of validators in the source: a map, an object with the two methods, or the store of the replies.
  ["the conditional request", /\bnew\s+Map\s*<\s*string\s*,\s*Condition\b|:\s*Conditions\s*=|\bkeptReplies\s*[<(]|\.send\(\s*\{[^;]*?\bconditions\b/g],
  // The source reads the outcome of a conditional request.
  ["the 304 rule", /["'`]not-modified["'`]|\bstatus\s*[!=]==?\s*304\b|\?\?\s*304\b|["'`]a 304 answer with no earlier/g],
  // The source makes the failure of a body that is cut, or it drops the validators of the body.
  ["the bad-body rule", /["'`]truncated or malformed|\bconditions\s*\.\s*delete\s*\(/g],
  // The source puts the status of its request in an observation.
  ["the observation", /\btransport\s*[:=]\s*\{[^{}]*\b(?:requested|answer)\s*\.[^{}]*\}/g],
];

/** This function gives each copy of a step of the reader in the text of a source file, in the order of the lines. */
export function documentCopies(source: string): readonly DocumentCopyFound[] {
  const text = withoutComments(source);
  // A file with no import of the crawler has no request. Its type `Condition` is a type of another kind.
  const requests = /from\s*["']polite-crawler\b/.test(text);
  return FORMS.filter(([step]) => requests || step !== "the conditional request").flatMap(([step, form]) => [...text.matchAll(form)].map((match) => ({ step, line: text.slice(0, match.index).split("\n").length }))).sort((a, b) => a.line - b.line);
}

/** The text of the finding of a copy: the file, the line and the step. */
export const documentCopyLine = (file: string, { step, line }: DocumentCopyFound): string =>
  `${file}:${line} has ${step} of the document reader again. Use createDocumentReader or readDocument of @mark1russell7/alerts-fetch.`;
