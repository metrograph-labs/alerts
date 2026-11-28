import { placeCodesWithContaining } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { placeContaining } from "./containing.ts";

describe("the codes that the runtime adds to a place (AL-66)", () => {
  it("adds the country, the ISO 3166-2 code and the GeoNames code to a state", () => {
    expect(placeCodesWithContaining([{ system: "state", code: "KS" }], placeContaining)).toEqual([
      { system: "state", code: "KS" },
      { system: "iso3166", code: "US" },
      { system: "iso3166", code: "US-KS" },
      { system: "geonames", code: "4273857" },
    ]);
  });

  it("adds the GeoNames code to an ISO 3166-2 code of another country", () => {
    expect(placeCodesWithContaining([{ system: "iso3166", code: "UA-18" }], placeContaining)).toEqual([
      { system: "iso3166", code: "UA-18" },
      { system: "geonames", code: "686966" },
    ]);
  });
});
