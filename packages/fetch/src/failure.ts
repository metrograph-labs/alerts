/**
 * The map from an answer of a server to a failure of a fetch. Each source of the alert system that
 * calls a server through polite-crawler uses this map.
 */

import type { FetchFailure } from "@mark1russell7/alerts";
import { stringOf } from "@mark1russell7/optional/read";
import { truncate } from "@mark1russell7/text/length";
import { outcomeResult, statusLine, type Answer } from "polite-crawler/api";
import { MAX_STOP_MS } from "polite-crawler/politeness";

import { jsonOf } from "./json.ts";

/**
 * A reader of the problem text in the body of an answer that is not a success. It gives `undefined`
 * when the body has no such text.
 */
export type Detail = (body: string) => string | undefined;

/** A mask of a text: it gives the text with no secret in it. */
export type Mask = (text: string) => string;

/** The longest problem text in a message of a failure, in characters. */
export const MAX_DETAIL = 200;

/** The most bytes of the body of a refusal that a reader keeps. The status and a problem text need less. */
export const MAX_REFUSAL_BYTES = 65_536;

/**
 * This function reads the text `detail` of a problem document (RFC 9457, earlier RFC 7807). A body that is not such a document gives `undefined`.
 */
export function problemDetail(body: string): string | undefined {
  return stringOf(jsonOf(body), "detail");
}

/**
 * The signs of a server that do not go into a message: a control character, a format character, a line separator and a paragraph
 * separator. A format character can change the order of a line in a log, or it shows nothing.
 */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/**
 * This function makes a text of a server safe for a message. It applies the mask, changes each unsafe sign to a space and keeps
 * `MAX_DETAIL` characters or fewer. The mask comes before the cut, because a mask does not find a secret that the cut divided. The
 * cut does not divide a character. A text with no sign left gives `undefined`.
 */
function safeText(text: string, mask: Mask): string | undefined {
  const clean = truncate(mask(text).replace(UNSAFE, " ").trim(), MAX_DETAIL, { mark: "" });
  return clean === "" ? undefined : clean;
}

/** This function gives the problem text of a body for a message. */
function detailOf(body: string, detail: Detail | undefined, mask: Mask): string | undefined {
  if (detail === undefined) return undefined;
  let text: string | undefined;
  try {
    text = detail(body);
  } catch {
    // A reader that throws gives no text. The status line still tells the failure.
    return undefined;
  }
  return text === undefined ? undefined : safeText(text, mask);
}

/** The status "too early" (RFC 8470): the server asks for the same request again, later. */
const TOO_EARLY = 425;

/**
 * This function tells if an answer passes with time, so that the same request can succeed later. The rule is the rule of
 * polite-crawler: the answers that make a host wait or that count as a failure of the host. A 425 passes with time too.
 */
export function passesWithTime({ reply, classified }: Answer): boolean {
  const result = outcomeResult({ outcome: classified.outcome, status: reply.status });
  return result === "wait" || result === "failure" || (classified.outcome === "error" && reply.status === TOO_EARLY);
}

/**
 * This function maps an answer that is not a success to a failure of a fetch. The message is the
 * status line of polite-crawler, and the problem text of `detail` when it finds one.
 *
 * - A 429 is `rate-limited`.
 * - Each other answer that passes with time (`passesWithTime`) is `server`, for example a 503, a 500 or a 408.
 * - A 401 is `auth`. Each other refusal is `refused`.
 * - Each other outcome is `refused`, with the name of the outcome in the message. A redirect also gives its new address.
 *
 * The function applies `mask` to the problem text and to the address, before the cut to `MAX_DETAIL` characters. The default keeps the text.
 *
 * The wait that the server asked for is at most `MAX_STOP_MS` of polite-crawler, the longest stop of a host.
 */
export function failureOf(answer: Answer, detail?: Detail, mask: Mask = (text) => text): FetchFailure {
  const { reply, classified } = answer;
  const text = detailOf(reply.body, detail, mask);
  const message = text === undefined ? statusLine(reply) : `${statusLine(reply)}: ${text}`;
  const retryAfter = classified.retryAfterMs === undefined ? {} : { retryAfter: Math.min(classified.retryAfterMs, MAX_STOP_MS) };
  if (classified.outcome !== "rate-limited" && passesWithTime(answer)) return { kind: "server", message, ...retryAfter };
  switch (classified.outcome) {
    case "rate-limited":
      return { kind: "rate-limited", message, ...retryAfter };
    case "blocked":
      return reply.status === 401 ? { kind: "auth", message } : { kind: "refused", message };
    case "error":
      return { kind: "refused", message };
    default: {
      const location = classified.outcome === "redirect" ? safeText(reply.headers["location"] ?? "", mask) : undefined;
      return { kind: "refused", message: `${message} (${classified.outcome}${location === undefined ? "" : ` to ${location}`})` };
    }
  }
}
