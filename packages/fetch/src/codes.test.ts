import type { FetchFailure } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { errorCode, errorCodes, errorItems, errorItemsDetail, failureByCode, textsIn, type FailureCodes } from "./codes.ts";
import type { Failed } from "./request.ts";

/** This function makes a refused request with a status and a body. */
const refused = (status: number, body: string): Failed =>
  ({ ok: false, url: "https://api.test/", failure: { kind: "refused", message: "refused", retryAfter: 5 }, answer: { reply: { status, statusText: "", headers: {}, body } } }) as unknown as Failed;

const CODES: FailureCodes = {
  codesOf: errorCode,
  rules: [
    { status: 403, codes: ["BAD_KEY", "NO_KEY"], kind: "auth" },
    { codes: ["BUSY", "BAD_KEY"], kind: "rate-limited", retryAfter: 600 },
  ],
};
const refine = failureByCode(CODES);
const body = (code: unknown): string => JSON.stringify({ error: { code } });

describe("failureByCode", () => {
  it("gives the kind of the first rule with a code of the body, and keeps the message", () => {
    for (const code of ["BAD_KEY", "NO_KEY"]) expect(refine(refused(403, body(code)))).toEqual({ kind: "auth", message: "refused" });
    expect(refine(refused(400, body("BAD_KEY")))).toEqual({ kind: "rate-limited", message: "refused", retryAfter: 600 });
    expect(refine(refused(429, body("BUSY")))).toEqual({ kind: "rate-limited", message: "refused", retryAfter: 600 });
  });

  it("keeps the failure for each other answer, and for a request with no answer", () => {
    const own = refused(403, "").failure;
    for (const [status, text] of [[403, body("OTHER")], [400, body("NO_KEY")], [403, "null"], [403, "not JSON"], [403, body(null)]] as const) expect(refine(refused(status, text)), text).toEqual(own);
    const failure: FetchFailure = { kind: "timeout", message: "late" };
    expect(refine({ ok: false, url: "https://api.test/", failure })).toBe(failure);
  });
});

describe("the readers of codes", () => {
  it("read one error, with a word or a number", () => {
    expect([body("A"), body(7), body({}), "[]", '{"error":"no"}', "<html>"].map(errorCode)).toEqual([["A"], [7], [], [], [], []]);
  });

  it("read a list of errors, also with a number in a text", () => {
    const list = JSON.stringify({ errors: [{ code: "21", message: "Missing key" }, { code: 31, message: "Missing field" }, { message: "no code" }, { code: 5 }, "text"] });
    expect(errorItems(list)).toEqual([{ code: 21, message: "Missing key" }, { code: 31, message: "Missing field" }, { message: "no code" }]);
    expect(errorCodes(list)).toEqual([21, 31]);
    expect(errorItemsDetail(list)).toBe("21 Missing key; 31 Missing field; no code");
    for (const other of ["", "{", '{"data":[]}', '{"errors":{}}']) {
      expect(errorCodes(other), other).toEqual([]);
      expect(errorItemsDetail(other), other).toBeUndefined();
    }
  });

  it("find the fixed texts of a body, with no regard to the case", () => {
    expect(textsIn(["Invalid KEY", "limit"])("Your LIMIT is used")).toEqual(["limit"]);
    expect(textsIn(["Invalid KEY", "limit"])("")).toEqual([]);
  });
});
