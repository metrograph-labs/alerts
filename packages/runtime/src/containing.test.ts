import { matchPlaces, placeCodesWithContaining, type PlaceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { placeContaining, regionAliases, withRegionAliases } from "./containing.ts";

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

  it("gives each place only the GeoNames codes of its regions, for the live match", () => {
    expect(regionAliases([{ system: "state", code: "KS" }])).toEqual([{ system: "geonames", code: "4273857" }]);
    expect(regionAliases([{ system: "iso3166", code: "US" }])).toEqual([]);
    expect(regionAliases([{ system: "state", code: "KS" }, { system: "geonames", code: "4273857" }])).toEqual([]);
    const config = withRegionAliases({ places: [{ id: "a", codes: [{ system: "state", code: "KS" }] }, { id: "b", codes: [{ system: "iso3166", code: "US" }] }] });
    expect(config.places.map((place) => place.codes)).toEqual([
      [{ system: "state", code: "KS" }, { system: "geonames", code: "4273857" }],
      [{ system: "iso3166", code: "US" }],
    ]);
  });

  it("lets a report of a state by its GeoNames id reach a place of that state in the live match, and no other place", () => {
    const report = { areas: [{ type: "code" as const, system: "geonames", code: "4273857" }] };
    const config = withRegionAliases({
      places: [
        { id: "in" as PlaceId, codes: [{ system: "state", code: "KS" }], bufferKm: 0 },
        { id: "next" as PlaceId, codes: [{ system: "state", code: "MO" }], bufferKm: 0 },
        { id: "country" as PlaceId, codes: [{ system: "iso3166", code: "US" }], bufferKm: 0 },
      ],
    });
    expect(matchPlaces(report, config.places).map((match) => match.place)).toEqual(["in"]);
  });
});
