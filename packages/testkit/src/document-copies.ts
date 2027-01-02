/**
 * This module finds a copy of a step of the document reader in the source of a package. The package of the fetches has one home
 * for the four steps (`createDocumentReader`, `createChangeReader`, `readDocument` and `createObserver`). Before that home, each source had the
 * steps by hand, and a repair of one source did not reach the other sources.
 *
 * The scan reads the text with no comments. It finds the form of a step, not the name of a function.
 */
import { withoutComments } from "./source-copies.ts";

/** The steps of the document reader that leave a form in the text. */
export type DocumentStep = "the conditional request" | "the 304 rule" | "the read of a body" | "the bad-body rule" | "the observation";

/** A copy of a step in a file. */
export interface DocumentCopyFound {
  readonly step: DocumentStep;
  /** The line of the copy, from 1. */
  readonly line: number;
}

const FORMS: readonly (readonly [DocumentStep, RegExp])[] = [
  // A store of validators in the source: a map, an object with the two methods, or the store of the replies.
  ["the conditional request", /\bnew\s+Map\s*<\s*string\s*,\s*Condition\b|:\s*Conditions\s*=|\bkeptReplies\s*[<(]|\.get\(\s*\{[^;]*?\bconditions\b/g],
  // The source reads the outcome of a conditional request.
  ["the 304 rule", /["'`]not-modified["'`]|\bstatus\s*[!=]==?\s*304\b|\?\?\s*304\b|["'`]a 304 answer with no earlier/g],
  // The source makes the failure of a body that is cut, or it drops the validators of the body.
  ["the bad-body rule", /["'`]truncated or malformed|\bconditions\s*\.\s*delete\s*\(/g],
  // The source puts the status of its request in an observation, or it builds an observation from its id.
  ["the observation", /\bid\s*:\s*observationId\s*\(|\btransport\s*[:=]\s*\{[^{}]*\b(?:requested|answer)\s*\.[^{}]*\}/g],
];

/** The forms that an alert source does not have. A tool of the runtime can read the answer of a management API, and it can give a reading its id. */
const SOURCE_FORMS: readonly (readonly [DocumentStep, RegExp])[] = [
  // The source takes more of the answer of a request than its class, its status and its headers, or it takes the answer apart. Then it
  // can read the body with a name of its own. The parser of the reader gets the reply. The field `requested` of a failed read has the
  // answer of a refusal, and a source can read its error codes.
  ["the read of a body", /(?<!\.|\.\s*requested\s*\??)\.\s*answer\b(?!\s*\??\s*\.\s*(?:classified\b|reply\s*\??\s*\.\s*(?:status|headers)\b)|\s*[!=]==)|\{[^{}]*\banswer\b[^{}]*\}\s*=\s*(?!>)/g],
  // The source makes the id of an observation in a statement of its own.
  ["the observation", /(?<!\bid\s*:\s*)\bobservationId\s*\(/g],
];

/**
 * This function gives each copy of a step of the reader in the text of a file, in the order of the lines. `inSource` tells if the
 * file is in the package of an alert source.
 */
export function documentCopies(source: string, inSource: boolean): readonly DocumentCopyFound[] {
  const text = withoutComments(source);
  // A file with no import of the crawler has no request. Its type `Condition` is a type of another kind.
  const requests = /from\s*["']polite-crawler\b/.test(text);
  // A file with no import of the two packages reads a stream, a device or a part of the system, and its observation has no answer.
  const answers = requests || /from\s*["']@mark1russell7\/alerts-fetch["']/.test(text);
  return [...FORMS, ...(inSource ? SOURCE_FORMS : [])].filter(([step]) => (step === "the conditional request" ? requests : step !== "the observation" || answers)).flatMap(([step, form]) => [...text.matchAll(form)].map((match) => ({ step, line: text.slice(0, match.index).split("\n").length }))).sort((a, b) => a.line - b.line);
}

/** The text of the finding of a copy: the file, the line and the step. */
export const documentCopyLine = (file: string, { step, line }: DocumentCopyFound): string =>
  `${file}:${line} has ${step} of the document reader again. Use createDocumentReader, readDocument or createObserver of @mark1russell7/alerts-fetch.`;
