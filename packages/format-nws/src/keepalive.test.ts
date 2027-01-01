import { describe, expect, it } from "vitest";
import { isKeepalive, KEEPALIVE_AWIPS_ID, KEEPALIVE_MAX_AGE_MS, keepaliveCheck } from "./keepalive.ts";

describe("isKeepalive", () => {
  it("finds the keepalive from its identifier or from its AWIPS id", () => {
    expect(isKeepalive("urn:oid:2.49.0.1.840.0-KEEPALIVE-16989", [])).toBe(true);
    expect(isKeepalive("urn:oid:2.49.0.1.840.0-keepalive-1", [])).toBe(true);
    expect(isKeepalive(undefined, [KEEPALIVE_AWIPS_ID])).toBe(true);
    expect(isKeepalive("urn:oid:2.49.0.1.840.0.c31d.001.1", ["kepwbc "])).toBe(true);
    expect(isKeepalive("urn:oid:2.49.0.1.840.0.c31d.001.1", ["SMWMTR"])).toBe(false);
    expect(isKeepalive(undefined, [])).toBe(false);
  });
});

describe("keepaliveCheck", () => {
  const check = (keepalives: readonly { readonly sent: number; readonly fetched: number }[]) => keepaliveCheck(keepalives, ({ sent }) => sent);

  it("passes for a keepalive at most 15 minutes old at its fetch", () => {
    expect(KEEPALIVE_MAX_AGE_MS).toBe(15 * 60_000);
    expect(check([{ sent: 0, fetched: 6_000 }])).toEqual({ pass: true, reason: "the newest keepalive message of the NWS is of 1970-01-01T00:00:00.000Z, 0.1 minutes before the fetch", age: 6_000, limit: KEEPALIVE_MAX_AGE_MS });
    expect(check([{ sent: 0, fetched: KEEPALIVE_MAX_AGE_MS }]).pass).toBe(true);
    expect(check([{ sent: 0, fetched: KEEPALIVE_MAX_AGE_MS + 60_000 }])).toEqual({
      pass: false,
      reason: "the newest keepalive message of the NWS is of 1970-01-01T00:00:00.000Z, 16.0 minutes before the fetch: the limit is 15 minutes",
      late: true,
      age: KEEPALIVE_MAX_AGE_MS + 60_000,
      limit: KEEPALIVE_MAX_AGE_MS,
    });
    // A host clock that is two hours behind does not keep the check green.
    expect(check([{ sent: 7_200_000, fetched: 0 }])).toMatchObject({ pass: false, reason: expect.stringContaining("a clock is wrong") as unknown });
    expect(check([])).toEqual({ pass: false, reason: "the fetch has no keepalive message of the NWS" });
  });

  it("does not take one keepalive with a wrong time as the newest one", () => {
    const fetched = 10_000_000;
    const good = { sent: fetched - 180_000, fetched };
    const wrong = { sent: fetched + 3_600_000, fetched };
    expect(check([good, wrong])).toMatchObject({ pass: true, age: 180_000 });
    expect(check([wrong, { sent: fetched - 600_000, fetched }, good])).toMatchObject({ pass: true, age: 180_000 });
  });

  it.each([NaN, Infinity, -Infinity])("does not count a keepalive with the sent time %s", (sent) => {
    expect(check([{ sent, fetched: 0 }])).toEqual({ pass: false, reason: "the fetch has no keepalive message of the NWS" });
    expect(check([{ sent, fetched: 60_000 }, { sent: 0, fetched: 60_000 }])).toMatchObject({ pass: true, age: 60_000 });
  });
});
