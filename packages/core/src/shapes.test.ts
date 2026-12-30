import { describe, expect, it } from "vitest";
import type { Position } from "./contracts.ts";
import type { MapRegion, MapShape } from "./map.ts";
import { elementAreas, regionDistanceKm, regionsNear, shapeAreaKm2 } from "./shapes.ts";

// Two squares of one degree with a shared edge at the longitude -95, and a circle to the south.
const square = (west: number): Position[] => [
  [west, 38],
  [west + 1, 38],
  [west + 1, 39],
  [west, 39],
  [west, 38],
];
const county: MapRegion = { code: { system: "ugc", code: "KSC173" }, name: "A county", shapes: [{ type: "polygon", rings: [square(-96)] }] };
const zone: MapRegion = { code: { system: "ugc", code: "KSZ083" }, name: "A zone", shapes: [{ type: "polygon", rings: [square(-95)] }] };
const circle: MapRegion = { code: { system: "ugc", code: "KSZ090" }, name: "A circle", shapes: [{ type: "circle", center: [-95.5, 36], radiusKm: 10 }] };
const empty: MapRegion = { code: { system: "ugc", code: "KSZ001" }, name: "No shape", shapes: [] };
const refused: MapRegion = { code: { system: "ugc", code: "KSZ002" }, name: "A bad ring", shapes: [{ type: "polygon", rings: [[[-95, 38], [-94, 38], [-95, 38]]] }] };
const regions = [zone, county, circle, empty, refused];

describe("regionDistanceKm", () => {
  it("gives 0 in a shape, and the distance to the nearest shape out of it", () => {
    expect(regionDistanceKm(county, [-95.5, 38.5])).toBe(0);
    const distance = regionDistanceKm(zone, [-95.5, 38.5]);
    // Half of a degree of longitude at the latitude 38.5 is 43.6 kilometers.
    expect(distance).toBeGreaterThan(43);
    expect(distance).toBeLessThan(44.2);
  });

  it("takes the nearest of two shapes", () => {
    const both: MapRegion = { ...zone, shapes: [...zone.shapes, ...county.shapes] };
    expect(regionDistanceKm(both, [-95.5, 38.5])).toBe(0);
  });

  it("gives no distance for a region with no shape that geo reads", () => {
    expect(regionDistanceKm(empty, [-95.5, 38.5])).toBeUndefined();
    expect(regionDistanceKm(refused, [-95.5, 38.5])).toBeUndefined();
  });
});

describe("regionsNear", () => {
  it("gives only the regions that contain the position with no buffer", () => {
    expect(regionsNear(regions, [-95.5, 38.5], 0).map((near) => near.region.code.code)).toEqual(["KSC173"]);
  });

  it("gives the nearest region first, with its distance", () => {
    const near = regionsNear(regions, [-95.5, 38.5], 50);
    expect(near.map((entry) => entry.region.code.code)).toEqual(["KSC173", "KSZ083"]);
    expect(near[0]?.distanceKm).toBe(0);
    expect(near[1]?.distanceKm).toBeGreaterThan(43);
  });

  it("gives the regions at one distance in the order of the code", () => {
    // A position on the shared edge is in the two squares.
    expect(regionsNear(regions, [-95, 38.5], 0).map((near) => near.region.code.code)).toEqual(["KSC173", "KSZ083"]);
  });

  it("measures a circle from its edge", () => {
    // The center of the circle is 44.5 kilometers south of the position, and the radius is 10 kilometers.
    expect(regionsNear(regions, [-95.5, 36.4], 40).map((near) => near.region.code.code)).toEqual(["KSZ090"]);
    expect(regionsNear(regions, [-95.5, 36.4], 30)).toEqual([]);
  });

  it("gives more regions, never fewer, for a larger buffer", () => {
    const at: Position = [-95.7, 38.2];
    let before: string[] = [];
    for (const bufferKm of [0, 10, 30, 60, 120, 250]) {
      const near = regionsNear(regions, at, bufferKm);
      for (const entry of near) expect(entry.distanceKm).toBeLessThanOrEqual(bufferKm);
      const codes = near.map((entry) => entry.region.code.code);
      for (const code of before) expect(codes).toContain(code);
      before = codes;
    }
    expect(before).toEqual(["KSC173", "KSZ083", "KSZ090"]);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("refuses the buffer %s", (bufferKm) => {
    expect(() => regionsNear(regions, [-95.5, 38.5], bufferKm)).toThrow(RangeError);
  });
});

describe("shapeAreaKm2", () => {
  it("gives the area of a circle as a cap of the sphere, near PI * r^2 for a small circle", () => {
    const area = shapeAreaKm2({ type: "circle", center: [-97.34, 37.69], radiusKm: 25 })!;
    expect(area).toBeGreaterThan(Math.PI * 625 * 0.999);
    expect(area).toBeLessThan(Math.PI * 625);
  });

  it("gives the area of a polygon on the ellipsoid: one degree square at the equator is near 12309 km2", () => {
    const area = shapeAreaKm2({ type: "polygon", rings: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] })!;
    expect(area).toBeGreaterThan(12_300);
    expect(area).toBeLessThan(12_320);
  });

  it("gives undefined for a shape that geo refuses or a circle with no area", () => {
    expect(shapeAreaKm2({ type: "polygon", rings: [[[0, 0], [1, 0], [0, 0]]] })).toBeUndefined();
    expect(shapeAreaKm2({ type: "circle", center: [0, 0], radiusKm: 0 })).toBeUndefined();
  });
});

describe("elementAreas", () => {
  const [good, bad] = [zone.shapes[0]!, refused.shapes[0]!];
  const sedgwick = { codes: [{ system: "ugc", code: "KSC173" }], readable: true };
  const malformed = { codes: [], readable: false };
  const readable = (shapes: readonly (MapShape | undefined)[], codes: readonly (typeof sedgwick)[], block?: string): boolean => elementAreas({ shapes, codes, block }).readable;

  it("is readable with each code, or with each shape of a block", () => {
    expect(readable([], [sedgwick])).toBe(true);
    expect(readable([undefined], [sedgwick])).toBe(true);
    expect(readable([good], [])).toBe(true);
    expect(readable([good], [malformed], "b")).toBe(true);
    // With no block, the area is the union of its parts, and the lost code can name a place outside the shape.
    expect(readable([good], [malformed])).toBe(false);
  });

  it("is not readable with nothing, with a lost part, or with a shape that geo refuses", () => {
    expect(readable([], [])).toBe(false);
    expect(readable([], [sedgwick, malformed])).toBe(false);
    for (const block of [undefined, "b"]) {
      expect(readable([undefined], [], block)).toBe(false);
      expect(readable([good, undefined], [], block)).toBe(false);
      expect(readable([bad], [], block)).toBe(false);
    }
  });

  it("gives the codes no block when only some shapes of the block are readable", () => {
    const blocks = (shapes: readonly (MapShape | undefined)[]): unknown[] => elementAreas({ shapes, codes: [sedgwick], block: "b" }).areas.map((area) => (area.type === "place" ? undefined : [area.type, area.block]));
    expect(blocks([good])).toEqual([["polygon", "b"], ["code", "b"]]);
    expect(blocks([undefined])).toEqual([["code", "b"]]);
    expect(blocks([good, undefined])).toEqual([["polygon", "b"], ["code", undefined]]);
  });
});
