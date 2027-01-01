import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { STATE_FIPS, STATE_POSTAL, stateOfCode } from "@mark1russell7/alerts";
import { containingCodes, countyUgcOfSame, FIRE_ZONE_PHENOMENA, isSameCode, isUgcCode, MARINE_AREAS, marineZoneOfSame, parseSameLocation, sameOfCountyUgc, sameOfMarineZone, stateCode, stateOfSame, stateOfUgc, ugcRegionCodes } from "./codes.ts";

describe("isUgcCode", () => {
  it.each(["KSZ001", "TXC123", "GMZ250", "PKZ414"])("accepts %s", (code) => {
    expect(isUgcCode(code)).toBe(true);
  });

  it.each(["", "ksz001", "KSX001", "KS-Z-001", "KSZ01", "KSZ0011", " KSZ001", "020001"])("refuses %j", (code) => {
    expect(isUgcCode(code)).toBe(false);
  });
});

describe("isSameCode", () => {
  it.each(["020001", "048019", "077250", "199001"])("accepts %s", (code) => {
    expect(isSameCode(code)).toBe(true);
  });

  it.each(["", "48019", "0480190", "04801A", " 048019", "KSZ001"])("refuses %j", (code) => {
    expect(isSameCode(code)).toBe(false);
  });
});

describe("parseSameLocation", () => {
  it("reads the part, the state and the county", () => {
    expect(parseSameLocation("048019")).toEqual({ part: "0", state: "48", county: "019" });
    expect(parseSameLocation(" 320173 ")).toEqual({ part: "3", state: "20", county: "173" });
  });

  it("refuses a text that is not six digits", () => {
    for (const text of ["", "48019", "0480190", "04801a", "TXC019"]) expect(parseSameLocation(text), text).toBeUndefined();
  });
});

describe("the state codes", () => {
  it("give one postal code for each FIPS code, both ways", () => {
    const codes = Object.values(STATE_FIPS);
    expect(new Set(codes).size).toBe(codes.length);
    for (const [postal, fips] of Object.entries(STATE_FIPS)) expect(STATE_POSTAL[fips]).toBe(postal);
  });

  it("have the 50 states, the District of Columbia, 6 territories and the 3 countries of the free association", () => {
    expect(Object.keys(STATE_FIPS)).toHaveLength(60);
    expect(STATE_FIPS["TX"]).toBe("48");
    expect(STATE_FIPS["KS"]).toBe("20");
  });

  it("give the state of a UGC code, and no state for a marine zone", () => {
    expect(stateOfUgc("KSZ083")).toBe("KS");
    expect(stateOfUgc("txc019")).toBe("TX");
    expect(stateOfUgc("GMZ250")).toBeUndefined();
    expect(stateOfUgc("KS")).toBeUndefined();
  });

  it("give the state of a SAME code, and no state for an unknown FIPS code", () => {
    expect(stateOfSame("020173")).toBe("KS");
    expect(stateOfSame("048000")).toBe("TX");
    expect(stateOfSame("003001")).toBeUndefined();
  });
});

describe("countyUgcOfSame", () => {
  it("gives the county UGC code of a county and of a part of a county", () => {
    expect(countyUgcOfSame("020173")).toBe("KSC173");
    expect(countyUgcOfSame(" 148019 ")).toBe("TXC019");
  });

  it.each(["020000", "003001", "20173", "KSC173", ""])("gives no code for %j", (code) => {
    expect(countyUgcOfSame(code)).toBeUndefined();
  });

  it("is the reverse of sameOfCountyUgc for each county of each state", () => {
    const states = Object.keys(STATE_FIPS);
    const county = fc.integer({ min: 1, max: 999 }).map((value) => String(value).padStart(3, "0"));
    fc.assert(
      fc.property(fc.constantFrom(...states), county, (state, number) => {
        const ugc = `${state}C${number}`;
        expect(countyUgcOfSame(sameOfCountyUgc(ugc) ?? "")).toBe(ugc);
      }),
    );
  });
});

describe("sameOfCountyUgc", () => {
  it("gives the SAME code of the full county", () => {
    expect(sameOfCountyUgc("KSC173")).toBe("020173");
    expect(sameOfCountyUgc("txc019")).toBe("048019");
    expect(stateOfSame(sameOfCountyUgc("TXC463") ?? "")).toBe(stateOfUgc("TXC463"));
  });

  it.each(["KSZ083", "GMZ250", "TXC01", "", "XXC001"])("gives no code for %j", (code) => {
    expect(sameOfCountyUgc(code)).toBeUndefined();
  });
});

describe("stateCode", () => {
  it("gives the postal code of a state", () => {
    expect(stateCode(" ks ")).toBe("KS");
    expect(stateCode("XX")).toBeUndefined();
    expect(stateCode("toString")).toBeUndefined();
  });
});

describe("the marine zones", () => {
  it("give the SAME code of a UGC code and the reverse", () => {
    expect(marineZoneOfSame("077650")).toBe("GMZ650");
    expect(sameOfMarineZone(" gmz650 ")).toBe("077650");
    expect(marineZoneOfSame("073335")).toBe("ANZ335");
  });

  it("are the reverse of each other for each area, and no area is a state", () => {
    expect(new Set(Object.values(MARINE_AREAS)).size).toBe(Object.keys(MARINE_AREAS).length);
    for (const [number, letters] of Object.entries(MARINE_AREAS)) {
      expect(marineZoneOfSame(`0${number}123`)).toBe(`${letters}Z123`);
      expect(sameOfMarineZone(`${letters}Z123`)).toBe(`0${number}123`);
      expect([stateOfSame(`0${number}123`), countyUgcOfSame(`0${number}123`), stateCode(letters)]).toEqual([undefined, undefined, undefined]);
    }
  });

  it.each(["020173", "077000", "000000", "7765", ""])("give no zone for %j", (code) => {
    expect(marineZoneOfSame(code)).toBeUndefined();
  });

  it.each(["KSZ083", "GMC650", "GMZ65", ""])("give no SAME code for %j", (code) => {
    expect(sameOfMarineZone(code)).toBeUndefined();
  });
});

describe("containingCodes", () => {
  const KS = [
    { system: "state", code: "KS" },
    { system: "iso3166", code: "US" },
    { system: "iso3166", code: "US-KS" },
  ];

  it("gives the state and the country of a zone, and the county of the other system for a county", () => {
    expect(containingCodes({ system: "ugc", code: "KSZ083" })).toEqual(KS);
    // A fire zone is a zone of one state, so it gives the codes of a forecast zone.
    expect(containingCodes({ system: "ugc-fire", code: "KSZ083" })).toEqual(KS);
    expect(containingCodes({ system: "ugc", code: "KSC173" })).toEqual([...KS, { system: "same", code: "020173" }]);
    expect(containingCodes({ system: "same", code: "020173" })).toEqual([...KS, { system: "ugc", code: "KSC173" }]);
    expect(containingCodes({ system: "same", code: "120173" })).toEqual([...KS, { system: "ugc", code: "KSC173" }, { system: "same", code: "020173" }]);
    expect(containingCodes({ system: "same", code: "020000" })).toEqual(KS);
    expect(containingCodes({ system: "state", code: "ks" })).toEqual(KS.slice(1));
  });

  it("gives a territory its own country code, not US", () => {
    expect(containingCodes({ system: "ugc", code: "PRZ001" })).toEqual([
      { system: "state", code: "PR" },
      { system: "iso3166", code: "PR" },
      { system: "iso3166", code: "US-PR" },
    ]);
    expect(containingCodes({ system: "same", code: "072001" })).toEqual([
      { system: "state", code: "PR" },
      { system: "iso3166", code: "PR" },
      { system: "iso3166", code: "US-PR" },
      { system: "ugc", code: "PRC001" },
    ]);
  });

  it.each(["AS", "GU", "MP", "PR", "VI"])("gives the territory %s its own country code", (state) => {
    expect(containingCodes({ system: "state", code: state })).toEqual([
      { system: "iso3166", code: state },
      { system: "iso3166", code: `US-${state}` },
    ]);
  });

  it("gives a marine zone its code of the other system, and no state and no country", () => {
    expect(containingCodes({ system: "ugc", code: "GMZ550" })).toEqual([{ system: "same", code: "077550" }]);
    expect(containingCodes({ system: "same", code: "077550" })).toEqual([{ system: "ugc", code: "GMZ550" }]);
  });

  it.each(["FM", "MH", "PW"])("gives %s its own country code only: ISO 3166-2 has no part of the United States for it", (state) => {
    expect(containingCodes({ system: "state", code: state })).toEqual([{ system: "iso3166", code: state }]);
  });

  it("gives only codes of the same state for each county of each state", () => {
    for (const [state, fips] of Object.entries(STATE_FIPS)) {
      for (const code of [{ system: "ugc", code: `${state}C001` }, { system: "same", code: `0${fips}001` }, { system: "same", code: `3${fips}001` }]) {
        const found = containingCodes(code);
        expect(found[0], code.code).toEqual({ system: "state", code: state });
        for (const one of found) if (one.code !== "US") expect(stateOfCode(one), `${code.code} gives ${one.code}`).toBe(one.system === "iso3166" && one.code.length === 2 ? undefined : state);
      }
    }
  });

  it("gives no code for a country, a bad code or a different system", () => {
    for (const code of [
      { system: "iso3166", code: "US" },
      { system: "state", code: "XX" },
      { system: "same", code: "999001" },
      { system: "eic", code: "10Y1001A1001A83F" },
    ]) {
      expect(containingCodes(code)).toEqual([]);
    }
  });

  it("gives each code of a region that holds the region, so a second step adds no code", () => {
    for (const code of [{ system: "ugc", code: "KSC173" }, { system: "same", code: "120173" }, { system: "ugc", code: "PRZ001" }]) {
      const first = containingCodes(code);
      const keys = new Set([code, ...first].map((one) => `${one.system}:${one.code}`));
      for (const next of first) for (const more of containingCodes(next)) expect(keys.has(`${more.system}:${more.code}`), `${next.code} gives ${more.code}`).toBe(true);
    }
  });
});

describe("ugcRegionCodes", () => {
  it("gives a fire zone code for a zone of a Red Flag Warning or a Fire Weather Watch, and a forecast zone code for the others", () => {
    expect([...FIRE_ZONE_PHENOMENA]).toEqual(["FW"]);
    expect(ugcRegionCodes(" txz205 ", ["FW"])).toEqual([{ system: "ugc-fire", code: "TXZ205" }]);
    expect(ugcRegionCodes("TXZ205", ["fw"])).toEqual([{ system: "ugc-fire", code: "TXZ205" }]);
    expect(ugcRegionCodes("KSZ083", ["WI"])).toEqual([{ system: "ugc", code: "KSZ083" }]);
    expect(ugcRegionCodes("KSZ083", [])).toEqual([{ system: "ugc", code: "KSZ083" }]);
  });

  it("gives the two codes for a mixed list, a county code for a county, and no code for a text that is not a UGC code", () => {
    expect(ugcRegionCodes("TXZ205", ["FW", "WI"])).toEqual([
      { system: "ugc", code: "TXZ205" },
      { system: "ugc-fire", code: "TXZ205" },
    ]);
    expect(ugcRegionCodes("KSC173", ["FW"])).toEqual([{ system: "ugc", code: "KSC173" }]);
    expect(ugcRegionCodes("KS083", ["FW"])).toEqual([]);
  });
});
