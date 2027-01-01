import { Problems, type Position } from "@mark1russell7/alerts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { capCircle, capPolygon, capPosition } from "./geometry.ts";

const sink = (): Problems => new Problems();

/** This function writes a ring as a CAP polygon: `lat,lon` with spaces between the points. */
const capText = (ring: readonly Position[]): string => ring.map(([lon, lat]) => `${String(lat)},${String(lon)}`).join(" ");

/** Closed rings of 4 to 20 points, with 3 or more different points, that do not go over the date line: each longitude is from -90 to 90. */
const ring = fc
  .uniqueArray(fc.tuple(fc.integer({ min: -90_000_000, max: 90_000_000 }), fc.integer({ min: -90_000_000, max: 90_000_000 })).map(([lon, lat]): Position => [lon / 1e6, lat / 1e6]), { minLength: 3, maxLength: 19, selector: ([lon, lat]) => `${String(lon)} ${String(lat)}` })
  .map((points): Position[] => [...points, points[0] as Position]);

describe("the areas of a CAP message", () => {
  it("changes a CAP point lat,lon into a position [lon, lat]", () => {
    expect(capPosition("30.29,-100.79")).toEqual([-100.79, 30.29]);
    expect(capPosition(" -33.5 , 151.25 ")).toEqual([151.25, -33.5]);
  });

  it("refuses a point out of range or not a plain decimal", () => {
    for (const text of ["91,0", "0,361", "0,-360.5", "1e2,3", "30.29", "30.29,-100.79,5", "a,b", "", "0x10,1"]) {
      expect(capPosition(text), text).toBeUndefined();
    }
  });

  it("gives back each closed ring that a CAP text holds, in the order of the core", () => {
    fc.assert(
      fc.property(ring, (points) => {
        const problems = sink();
        expect(capPolygon(capText(points), "polygon", problems)).toEqual({ type: "polygon", rings: [points] });
        expect(problems.list).toEqual([]);
      }),
    );
  });

  it("reads the polygon of the IPAWS fixture: the first point is lon -100.79, lat 30.29", () => {
    const text = "30.29,-100.79 30.29,-99.55 30.28,-99.54 29.84,-99.18 29.63,-99.36 30.29,-100.79";
    const area = capPolygon(text, "polygon", sink());
    expect(area?.type === "polygon" && area.rings[0]?.[0]).toEqual([-100.79, 30.29]);
  });

  it("closes a ring that does not close, with a problem", () => {
    const problems = sink();
    const area = capPolygon("1,1 1,2 2,2 2,1", "p", problems);
    expect(area).toEqual({ type: "polygon", rings: [[[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]] });
    expect(problems.list).toEqual([{ path: "p", message: "the polygon does not close: the map adds its first point at the end", fatal: false }]);
    expect(problems.lossy).toBe(0);
  });

  it("gives no area for a bad point or for fewer than 4 points", () => {
    for (const text of ["1,1 1,2 1,1", "1,1 1,2 x,y 1,1", "", "1,1 200,2 2,2 1,1", "1,1 1,2 1,1 1,1", "1,1 1,1 1,1 1,1"]) {
      const problems = sink();
      expect(capPolygon(text, "p", problems), text).toBeUndefined();
      expect(problems.lossy, text).toBeGreaterThan(0);
    }
  });

  it("reads a circle with a radius in kilometers", () => {
    expect(capCircle("32.9,-97.0 10", "c", sink())).toEqual({ type: "circle", center: [-97, 32.9], radiusKm: 10 });
    expect(capCircle("32.9,-97.0 0", "c", sink())).toEqual({ type: "circle", center: [-97, 32.9], radiusKm: 0 });
  });

  it("gives no area for a bad circle", () => {
    for (const text of ["32.9,-97.0", "32.9,-97.0 -1", "32.9,-97.0 ten", "100,0 5", "0,0 20100", `0,0 ${"9".repeat(400)}`]) {
      const problems = sink();
      expect(capCircle(text, "c", problems), text).toBeUndefined();
      expect([problems.list.length, problems.lossy]).toEqual([1, 1]);
    }
  });
});

describe("the date line", () => {
  const ringOf = (text: string) => capPolygon(text, "p", sink())?.rings[0];

  it("reads a longitude from 180 to 360 as the same place west of Greenwich", () => {
    expect(capPosition("-17.5,181")).toEqual([-179, -17.5]);
    expect(capPosition("10,-181")).toEqual([179, 10]);
    expect(capCircle("-17.5,190 5", "c", sink())).toEqual({ type: "circle", center: [-170, -17.5], radiusKm: 5 });
    expect(ringOf("0,190 0,200 10,200 0,190")).toEqual([[-170, 0], [-160, 0], [-160, 10], [-170, 0]]);
  });

  it("closes a ring that ends at its first point with a different turn", () => {
    const problems = sink();
    expect(capPolygon("0,-170 0,-160 10,-160 0,190", "p", problems)?.rings[0]).toEqual([[-170, 0], [-160, 0], [-160, 10], [-170, 0]]);
    expect(problems.list).toEqual([]);
  });

  it("gives no area for a ring over the date line, because its points without the line have the other side of the Earth", () => {
    for (const text of ["-16,178 -16,-178 -18,-178 -18,178 -16,178", "-16,178 -16,182 -18,182 -18,178 -16,178", "-17,179.95 -17,-179.95 -17.1,-179.95 -17.1,179.95 -17,179.95"]) {
      const problems = sink();
      expect(capPolygon(text, "p", problems), text).toBeUndefined();
      expect(problems.list).toEqual([{ path: "p", message: "the polygon goes over the date line: the map does not read such a polygon", fatal: false, lossy: true }]);
    }
  });

  it("keeps a ring of the whole Earth", () => {
    const whole = [[-179.99, -90], [179.99, -90], [179.99, 90], [-179.99, 90], [-179.99, -90]];
    expect(ringOf("-90,-179.99 -90,179.99 90,179.99 90,-179.99 -90,-179.99")).toEqual(whole);
  });

  it("keeps a small ring with each point on one side of the date line", () => {
    expect(ringOf("-17,179.91 -17,179.99 -17.1,179.99 -17,179.91")).toEqual([[179.91, -17], [179.99, -17], [179.99, -17.1], [179.91, -17]]);
  });

  it("gives one area for a ring and for the same ring after a turn of 360 degrees", () => {
    fc.assert(
      fc.property(ring, (points) => {
        // A point with a longitude of more than 0 has no second name in the range of CAP, so the ring moves to the west first.
        const west = points.map(([lon, lat]): Position => [lon - 90, lat]);
        const turned = ringOf(capText(west.map(([lon, lat]) => [lon + 360, lat])));
        expect(turned).toHaveLength(west.length);
        for (const [index, [lon, lat]] of west.entries()) {
          expect(turned?.[index]?.[0]).toBeCloseTo(lon, 6);
          expect(turned?.[index]?.[1]).toBe(lat);
        }
      }),
    );
  });
});

it("cuts a long text of the sender in a problem, and tells its full length", () => {
  const problems = sink();
  capCircle("x".repeat(50_000), "c", problems);
  capPolygon("y".repeat(50_000), "p", problems);
  for (const { message } of problems.list) {
    expect(message.length).toBeLessThan(400);
    expect(message).toContain("(50002 characters)");
  }
  expect(problems.list).toHaveLength(2);
});
