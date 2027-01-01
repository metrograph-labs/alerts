import { describe, expect, it } from "vitest";

import { DATA_GOV_KEY_ERRORS, dataGovFailure } from "./data-gov.ts";
import type { Requested } from "./request.ts";

/** This function gives a refused request with a status and a body. */
function refused(status: number, body: string): Extract<Requested, { ok: false }> {
  return { ok: false, url: "https://api.example/", failure: { kind: "refused", message: "refused" }, answer: { reply: { status, statusText: "", headers: {}, body } } } as unknown as Extract<Requested, { ok: false }>;
}

describe("the failure of the gateway api.data.gov", () => {
  it("knows the four codes of a bad key", () => {
    expect(DATA_GOV_KEY_ERRORS).toEqual(["API_KEY_MISSING", "API_KEY_INVALID", "API_KEY_DISABLED", "API_KEY_UNAUTHORIZED"]);
  });

  it.each(DATA_GOV_KEY_ERRORS)("is `auth` for the code %s", (code) => {
    expect(dataGovFailure(refused(403, JSON.stringify({ error: { code } })))).toEqual({ kind: "auth", message: "refused" });
  });

  it("stays the failure of the requester for each other answer", () => {
    for (const [status, body] of [[403, '{"error":{"code":"OVER_RATE_LIMIT"}}'], [403, "null"], [403, "not JSON"], [400, '{"error":{"code":"API_KEY_INVALID"}}']] as const) expect(dataGovFailure(refused(status, body)).kind).toBe("refused");
  });
});
