import { statSync } from "node:fs";
import type { Position } from "@mark1russell7/alerts";
import { admin1OfIso3166 } from "@mark1russell7/geo/admin1";
import { describe, expect, it } from "vitest";
import { PROVINCE_CODES, PROVINCE_SHAPES, PROVINCE_TOLERANCE_KM, provinceOf } from "./province.ts";

describe("PROVINCE_SHAPES", () => {
  it("has the 12 provinces once each, in the order of their codes, and each code is a province of the Netherlands in GeoNames", () => {
    expect(PROVINCE_CODES).toEqual(["NL-DR", "NL-FL", "NL-FR", "NL-GE", "NL-GR", "NL-LI", "NL-NB", "NL-NH", "NL-OV", "NL-UT", "NL-ZE", "NL-ZH"]);
    for (const code of PROVINCE_CODES) expect(admin1OfIso3166(code).map((division) => division.country), code).toEqual(["NL"]);
    expect(PROVINCE_SHAPES.find((shape) => shape.code === "NL-NB")?.kadaster).toBe("PV30");
  });

  it("keeps the data small, with a tolerance far below the limit of 500 m", () => {
    expect(statSync(new URL("./province-shapes.ts", import.meta.url)).size).toBeLessThan(150_000);
    expect(PROVINCE_TOLERANCE_KM).toBeLessThanOrEqual(0.5);
  });
});

describe("provinceOf", () => {
  it("gives the province of a point in the middle of a city", () => {
    const cities: [Position, string][] = [
      [[4.9003, 52.3728], "NL-NH"],
      [[4.4777, 51.9244], "NL-ZH"],
      [[5.1214, 52.0907], "NL-UT"],
      [[5.6909, 50.8514], "NL-LI"],
      [[6.5665, 53.2194], "NL-GR"],
      [[5.2647, 52.5185], "NL-FL"],
    ];
    for (const [point, code] of cities) expect(provinceOf(point), code).toBe(code);
  });

  it("gives no province for a point at sea, in Belgium or in Germany, or for a point that geo refuses", () => {
    for (const point of [[3.5, 52.5], [4.3517, 50.8503], [6.9603, 50.9375], [4.9, 95], [Number.NaN, 52]] as Position[]) expect(provinceOf(point), String(point)).toBeUndefined();
  });

  it("gives the province of each first ring position of a province, on its boundary", () => {
    for (const shape of PROVINCE_SHAPES) {
      const [lon = "", lat = ""] = (shape.polygons[0]?.[0]?.[0] ?? "").split(" ")[0]!.split(",");
      expect(provinceOf([Number(lon), Number(lat)]), shape.code).toBeDefined();
    }
  });
});
