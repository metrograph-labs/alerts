import { matchPlaces, placeCodesWithContaining, type PlaceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { geonamesOfRegion } from "./regions.ts";

describe("the crosswalk of the region codes (AL-66)", () => {
  it("gives the GeoNames code of the division of an ISO 3166-2 code", () => {
    expect(geonamesOfRegion({ system: "iso3166", code: "US-KS" })).toEqual([{ system: "geonames", code: "4273857" }]);
    // The admin1 code of GeoNames (UA.27) and the ISO 3166-2 code (UA-18) are different: only the crosswalk joins them.
    expect(geonamesOfRegion({ system: "iso3166", code: "ua-18" })).toEqual([{ system: "geonames", code: "686966" }]);
  });

  it("gives no code for a country, another system or a code with no division", () => {
    expect(geonamesOfRegion({ system: "iso3166", code: "US" })).toEqual([]);
    expect(geonamesOfRegion({ system: "state", code: "KS" })).toEqual([]);
    expect(geonamesOfRegion({ system: "iso3166", code: "XX-YY" })).toEqual([]);
  });

  it("lets a report of a region by its GeoNames id reach a place with the ISO 3166-2 code of the region, and no other place", () => {
    const report = { areas: [{ type: "code" as const, system: "geonames", code: "4273857" }] };
    const place = (id: string, codes: { system: string; code: string }[]) => ({ id: id as PlaceId, codes: placeCodesWithContaining(codes, geonamesOfRegion), bufferKm: 0 });
    const matches = matchPlaces(report, [
      place("in", [{ system: "iso3166", code: "US-KS" }]),
      place("next", [{ system: "iso3166", code: "US-MO" }]),
      place("country", [{ system: "iso3166", code: "US" }]),
    ]);
    expect(matches.map((match) => match.place)).toEqual(["in"]);
  });
});
