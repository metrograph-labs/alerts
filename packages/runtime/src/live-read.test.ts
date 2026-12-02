import { CONFIG_FORMAT, CONFIG_PART_FORMAT } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { configPlaces } from "./live-read.ts";

// Made-up places with public codes: Sedgwick County KS and Bexar County TX.
const ROOT = {
  format: CONFIG_FORMAT,
  places: [{ id: "place:a", label: "Place A", codes: [{ system: "ugc", code: "KSC173" }], bufferKm: 5 }],
  people: [],
  contacts: [],
  policies: [],
};
const PART = { format: CONFIG_PART_FORMAT, places: [{ id: "place:b", label: "Place B", codes: [{ system: "ugc", code: "TXC029" }], bufferKm: 0 }] };

describe("configPlaces", () => {
  it("gives the watched places of the configuration and of its parts, with no label", () => {
    const result = configPlaces(JSON.stringify(ROOT), [{ name: "extra", text: JSON.stringify(PART) }]);
    expect(result).toEqual({
      tag: "ok",
      value: {
        places: [
          { id: "place:a", codes: [{ system: "ugc", code: "KSC173" }], bufferKm: 5 },
          { id: "place:b", codes: [{ system: "ugc", code: "TXC029" }], bufferKm: 0 },
        ],
        link: undefined,
      },
    });
  });

  it("refuses a text that is not JSON or has a bad schema, and names the part", () => {
    expect(configPlaces("{")).toEqual({ tag: "err", error: ["The configuration is not valid JSON."] });
    const bad = configPlaces(JSON.stringify(ROOT), [{ name: "extra", text: "[" }]);
    expect(bad).toEqual({ tag: "err", error: ["The part extra: It is not valid JSON."] });
    const schema = configPlaces(JSON.stringify({ ...ROOT, format: "no format" }));
    expect(schema.tag).toBe("err");
  });

  it("refuses two places with one id in the configuration and a part", () => {
    const twice = { ...PART, places: [{ ...PART.places[0], id: "place:a" }] };
    expect(configPlaces(JSON.stringify(ROOT), [{ name: "extra", text: JSON.stringify(twice) }]).tag).toBe("err");
  });
});
