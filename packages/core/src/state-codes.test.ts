import { describe, expect, it } from "vitest";
import { STATE_FIPS, STATE_POSTAL, stateOfCode, US_TERRITORIES } from "./state-codes.ts";

describe("the state codes", () => {
  it("give one postal code for each FIPS code, both ways, with the three countries in free association", () => {
    const codes = Object.values(STATE_FIPS);
    expect([codes.length, new Set(codes).size]).toEqual([60, 60]);
    for (const [postal, fips] of Object.entries(STATE_FIPS)) expect(STATE_POSTAL[fips]).toBe(postal);
    expect([STATE_FIPS["FM"], STATE_FIPS["MH"], STATE_FIPS["PW"]]).toEqual(["64", "68", "70"]);
    expect([...US_TERRITORIES].sort()).toEqual(["AS", "FM", "GU", "MH", "MP", "PR", "PW", "UM", "VI"]);
  });

  it("give one state for each form of the code of a region", () => {
    for (const [postal, fips] of Object.entries(STATE_FIPS)) {
      const forms = [["state", postal], ["ugc", `${postal}C001`], ["ugc", `${postal}Z001`], ["ugc-fire", `${postal}Z001`], ["same", `0${fips}001`], ["same", `3${fips}001`], ["same", `0${fips}000`], ["fips", fips], ["fips", `${fips}001`], ["iso3166", `US-${postal}`]] as const;
      for (const [system, code] of forms) expect(stateOfCode({ system, code: ` ${code.toLowerCase()} ` }), `${system} ${code}`).toBe(postal);
    }
  });

  it("give no state for a marine zone, a country, a bad form, a different system or the name of a member of an object", () => {
    const none = [["ugc", "GMZ250"], ["same", "077650"], ["same", "000000"], ["same", "48019"], ["fips", "0480190"], ["fips", "99"], ["iso3166", "US"], ["iso3166", "PR"], ["iso3166", "CA-ON"], ["state", "XX"], ["state", "KSZ"], ["eic", "KS"], ["ugc", "KS"]] as const;
    for (const [system, code] of none) expect(stateOfCode({ system, code }), `${system} ${code}`).toBeUndefined();
    for (const name of Object.getOwnPropertyNames(Object.prototype)) for (const system of ["state", "ugc", "same", "fips", "iso3166", name]) expect(stateOfCode({ system, code: name })).toBeUndefined();
  });
});
