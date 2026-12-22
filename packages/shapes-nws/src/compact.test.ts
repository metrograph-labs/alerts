import type { MapShape } from "@mark1russell7/alerts";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compactShapes } from "./compact.ts";

const point = fc.tuple(fc.double({ min: -180, max: 180, noNaN: true }), fc.double({ min: -90, max: 90, noNaN: true }));
const polygon = fc.record({ type: fc.constant("polygon" as const), rings: fc.array(fc.array(point, { maxLength: 12 }), { maxLength: 4 }) });
const circle = fc.record({ type: fc.constant("circle" as const), center: point, radiusKm: fc.double({ min: 1, max: 100, noNaN: true }) });
const shapes = fc.array(fc.oneof(polygon, circle), { maxLength: 5 }) as fc.Arbitrary<readonly MapShape[]>;

const SQUARE: MapShape = { type: "polygon", rings: [[[-97, 37], [-96, 37], [-96, 38], [-97, 37]], [[-96.6, 37.1], [-96.5, 37.1], [-96.5, 37.2], [-96.6, 37.1]]] };

describe("the compact form of the outlines", () => {
  it("gives each number again, bit for bit, in the same order and with the same text", () => {
    fc.assert(
      fc.property(shapes, (input) => {
        const compact = compactShapes(input);
        expect(compact).toEqual(input);
        expect(JSON.stringify(compact)).toBe(JSON.stringify(input));
        expect(compact.map((shape) => Object.keys(shape))).toEqual(input.map((shape) => Object.keys(shape)));
        expect(structuredClone(compact)).toEqual(input);
      }),
      { seed: 281, numRuns: 200 },
    );
  });

  it("holds no array of the positions: the rings come from a getter, and the parsed arrays are free", () => {
    const [shape] = compactShapes([SQUARE]);
    expect(typeof Object.getOwnPropertyDescriptor(shape!, "rings")?.get).toBe("function");
    expect(shape).not.toBe(SQUARE);
    expect((shape as Extract<MapShape, { type: "polygon" }>).rings).not.toBe((SQUARE as Extract<MapShape, { type: "polygon" }>).rings);
  });

  it("gives the same arrays to the reads of one step", () => {
    const [shape] = compactShapes([SQUARE]) as [Extract<MapShape, { type: "polygon" }>];
    expect(shape.rings).toBe(shape.rings);
  });

  it("keeps a shape with a position that is not a pair, and a list with no point", () => {
    const odd = { type: "polygon", rings: [[[-97, 37, 400]]] } as unknown as MapShape;
    const mixed = compactShapes([odd, SQUARE]);
    expect(mixed[0]).toBe(odd);
    expect(mixed[1]).toEqual(SQUARE);
    const empty: readonly MapShape[] = [{ type: "polygon", rings: [] }];
    expect(compactShapes(empty)).toBe(empty);
  });
});
