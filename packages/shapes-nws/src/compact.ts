/**
 * This module holds the compact form of the outlines in memory. A parsed outline has one small array for each point, and
 * such an array takes approximately 64 bytes of the heap. The compact form holds the points of one zone in one
 * `Float64Array`: 16 bytes for each point, outside the heap.
 *
 * - The shape objects stay the same objects, thus a reader compares them by reference as before.
 * - The field `rings` is a getter. It makes the positions at a read. The reads of one step give the same arrays, because the
 *   getter holds a weak reference to the last ones.
 * - The numbers are the numbers of the outline, bit for bit.
 */
import type { MapShape, Position } from "@mark1russell7/alerts";

type Polygon = Extract<MapShape, { readonly type: "polygon" }>;
type Rings = Polygon["rings"];

/** This function tells if each position of the shape is a pair of numbers. Another shape stays in its form. */
const isPlain = (shape: MapShape): shape is Polygon =>
  shape.type === "polygon" && Array.isArray(shape.rings) && shape.rings.every((ring) => Array.isArray(ring) && ring.every((point) => Array.isArray(point) && point.length === 2 && typeof point[0] === "number" && typeof point[1] === "number"));

/** This function gives the shapes of one zone in the compact form. A circle, and a polygon with a position that is not a pair, stay as they are. */
export function compactShapes(shapes: readonly MapShape[]): readonly MapShape[] {
  const plain = new Set(shapes.filter(isPlain));
  const points = [...plain].reduce((sum, shape) => sum + shape.rings.reduce((count, ring) => count + ring.length, 0), 0);
  if (points === 0) return shapes;
  const numbers = new Float64Array(points * 2);
  let at = 0;
  return shapes.map((shape) => {
    if (!plain.has(shape as Polygon)) return shape;
    const { rings, ...rest } = shape as Polygon;
    // The index of the first number of each ring, then the end of the last ring.
    const starts = [at];
    for (const ring of rings) {
      for (const [lon, lat] of ring) {
        numbers[at] = lon;
        numbers[at + 1] = lat;
        at += 2;
      }
      starts.push(at);
    }
    return compactPolygon(rest, numbers, starts);
  });
}

/** This function makes the shape object of a polygon. The object holds the numbers, and no array of its positions. */
function compactPolygon(rest: Omit<Polygon, "rings">, numbers: Float64Array, starts: readonly number[]): Polygon {
  let last: WeakRef<Rings> | undefined;
  return {
    ...rest,
    get rings(): Rings {
      const known = last?.deref();
      if (known !== undefined) return known;
      const rings = starts.slice(1).map((end, index) => ringOf(numbers, starts[index]!, end));
      last = new WeakRef(rings);
      return rings;
    },
  };
}

/** This function gives the positions of the numbers from `start` to `end`. */
function ringOf(numbers: Float64Array, start: number, end: number): Position[] {
  const ring: Position[] = [];
  for (let at = start; at < end; at += 2) ring.push([numbers[at]!, numbers[at + 1]!]);
  return ring;
}
