import { matchPlaces, placeCodesWithContaining, sourceRegion, type PlaceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { placeContaining, regionAliases, sourceRegions, withRegionAliases, withSourceRegions } from "./containing.ts";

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
      [{ system: "state", code: "KS" }, { system: "geonames", code: "4273857" }, { system: "source-region", code: "US" }, { system: "source-region", code: "US-KS" }],
      [{ system: "iso3166", code: "US" }, { system: "source-region", code: "US" }],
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

describe("the region of a source for an alert with an area that has no readable form", () => {
  it("gives a place the regions that hold it, from each code of the place", () => {
    const codes = (system: string, code: string): string[] => sourceRegions([{ system, code }]).map((one) => `${one.system}:${one.code}`);
    expect(codes("ugc", "KSZ083")).toEqual(["source-region:US", "source-region:US-KS"]);
    expect(codes("same", "020173")).toEqual(["source-region:US", "source-region:US-KS"]);
    expect(codes("iso3166", "CA-ON")).toEqual(["source-region:CA-ON", "source-region:CA"]);
    expect(codes("other", "1")).toEqual([]);
    expect(sourceRegions([{ system: "iso3166", code: "US" }, { system: "source-region", code: "US" }])).toEqual([]);
  });

  it("gives a moving place the regions of its fix, and not the regions of its last position", () => {
    expect(withSourceRegions([{ system: "source-region", code: "US-KS" }, { system: "source-region", code: "US" }, { system: "ugc", code: "TXC029" }])).toEqual([
      { system: "ugc", code: "TXC029" },
      { system: "source-region", code: "US" },
      { system: "source-region", code: "US-TX" },
    ]);
  });

  it("matches the places of the region only, and a usual report of a country does not match a place with a zone code", () => {
    const place = (id: string, system: string, code: string) => ({ id: id as PlaceId, codes: [{ system, code }], bufferKm: 0 });
    const { places } = withRegionAliases({ places: [place("zone", "ugc", "KSZ083"), place("country", "iso3166", "US"), place("other", "iso3166", "CA-ON")] });
    const reached = (areas: Parameters<typeof matchPlaces>[0]["areas"]): string[] => matchPlaces({ areas }, places).map((match) => match.place);
    expect(reached(sourceRegion(["US"]))).toEqual(["zone", "country"]);
    expect(reached(sourceRegion(["CA"]))).toEqual(["other"]);
    expect(reached([{ type: "code", system: "iso3166", code: "US" }])).toEqual(["country"]);
  });
});
