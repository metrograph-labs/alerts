/**
 * The failure that the body of an answer tells. Many APIs answer a bad key with a general status, and only a code in the body tells
 * the cause. Each source gives its codes as data (`FailureCodes`), and this module has the one rule that reads them.
 */

import type { FetchFailure } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";

import type { Failed } from "./request.ts";

/** A code of an error in the body of an answer: a word, a number or a fixed text. */
export type ErrorCode = string | number;

/** A rule of a service: an answer with one of the codes has a failure of this kind. */
export interface CodeRule {
  /** The codes of the rule. */
  readonly codes: readonly ErrorCode[];
  /** The kind of the failure, for example `auth` for a bad key. */
  readonly kind: FetchFailure["kind"];
  /** The status of the answers that the rule reads. The default is each status that is not a success. */
  readonly status?: number;
  /** The wait before the next try, in milliseconds, for a service whose answer does not tell it. */
  readonly retryAfter?: number;
}

/** The error codes of one service. They are data of its source. */
export interface FailureCodes {
  /** This function reads the codes of a body. A body with no code gives an empty list. */
  readonly codesOf: (body: string) => readonly ErrorCode[];
  /** The rules. The first rule with a code of the body decides. */
  readonly rules: readonly CodeRule[];
}

/**
 * This function makes the option `refine` of a requester from the error codes of a service. The failure keeps its message. An answer
 * with no code of a rule, and a request with no answer, keep their failure.
 */
export function failureByCode({ codesOf, rules }: FailureCodes): (requested: Failed) => FetchFailure {
  return ({ answer, failure }) => {
    if (answer === undefined) return failure;
    const found = new Set(codesOf(answer.reply.body));
    const rule = rules.find(({ codes, status }) => (status === undefined || status === answer.reply.status) && codes.some((code) => found.has(code)));
    if (rule === undefined) return failure;
    return { kind: rule.kind, message: failure.message, ...(rule.retryAfter === undefined ? {} : { retryAfter: rule.retryAfter }) };
  };
}

/** This function parses a body as JSON. A body that is not JSON gives `undefined`. */
function jsonOf(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** This function reads the code of a body with one error: `{"error": {"code": "…"}}`. */
export function errorCode(body: string): readonly ErrorCode[] {
  const parsed = jsonOf(body);
  const error = isRecord(parsed) ? parsed["error"] : undefined;
  const code = isRecord(error) ? error["code"] : undefined;
  return typeof code === "string" || typeof code === "number" ? [code] : [];
}

/** One error of a body with a list of errors. */
export interface ErrorItem {
  readonly code?: number;
  readonly message: string;
}

/**
 * This function reads the errors of a body with a list: `{"errors": [{"code": 1, "message": "…"}]}`. A code that is a whole number in
 * a text gives the number. A body with no such list gives an empty list.
 */
export function errorItems(body: string): readonly ErrorItem[] {
  const parsed = jsonOf(body);
  const errors: readonly unknown[] = isRecord(parsed) && Array.isArray(parsed["errors"]) ? parsed["errors"] : [];
  return errors.flatMap((error) => {
    if (!isRecord(error) || typeof error["message"] !== "string") return [];
    const code = Number.parseInt(String(error["code"]), 10);
    return [Number.isInteger(code) ? { code, message: error["message"] } : { message: error["message"] }];
  });
}

/** This function gives the codes of a body with a list of errors. */
export const errorCodes = (body: string): readonly ErrorCode[] => errorItems(body).flatMap(({ code }) => (code === undefined ? [] : [code]));

/** This function gives the problem text of a body with a list of errors, for the option `detail`: each error with its code. */
export function errorItemsDetail(body: string): string | undefined {
  const errors = errorItems(body);
  return errors.length === 0 ? undefined : errors.map(({ code, message }) => (code === undefined ? message : `${String(code)} ${message}`)).join("; ");
}

/** This function makes a reader of codes for a service that answers with a fixed text. It gives each text of the list that the body has. */
export const textsIn =
  (texts: readonly string[]): ((body: string) => readonly ErrorCode[]) =>
  (body) => {
    const lower = body.toLowerCase();
    return texts.filter((text) => lower.includes(text.toLowerCase()));
  };
