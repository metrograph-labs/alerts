// This script writes `src/province-shapes.ts`: the simplified boundaries of the 12 provinces of the Netherlands.
// The input is the GeoJSON answer of the layer `provinciegebied` of the Kadaster (BRK Bestuurlijke Gebieden, CC BY 4.0) in
// CRS84, from the OGC API of PDOK. The source, the date and the license are in `fixtures/README.md`.
// Usage: node scripts/province-shapes.ts <path of the GeoJSON file> <date of the read, YYYY-MM-DD>
import { readFileSync, writeFileSync } from "node:fs";
import { pointLocator, simplifyRegions, type MultiPolygon, type Polygon, type Position } from "@mark1russell7/geo";

const [path, read] = process.argv.slice(2);
if (path === undefined || read === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(read)) {
  throw new Error("usage: node scripts/province-shapes.ts <path of the GeoJSON file> <date of the read, YYYY-MM-DD>");
}

/** The largest distance from a removed position to the simplified boundary, in kilometres. */
const TOLERANCE_KM = 0.1;

/** The count of the decimals of each coordinate: 5 decimals are approximately 1 m. */
const DECIMALS = 5;

/** The count of the positions on one line of the written file. */
const POSITIONS_PER_LINE = 8;

/** The ISO 3166-2 code of each province, by its code at the Kadaster (`PV` and the CBS code). */
const ISO_CODES: Readonly<Record<string, string>> = {
  PV20: "NL-GR",
  PV21: "NL-FR",
  PV22: "NL-DR",
  PV23: "NL-OV",
  PV24: "NL-FL",
  PV25: "NL-GE",
  PV26: "NL-UT",
  PV27: "NL-NH",
  PV28: "NL-ZH",
  PV29: "NL-ZE",
  PV30: "NL-NB",
  PV31: "NL-LI",
};

interface Feature {
  readonly properties: { readonly identificatie: string; readonly naam: string };
  readonly geometry: Polygon | MultiPolygon;
}

const collection = JSON.parse(readFileSync(path, "utf8")) as { readonly features: readonly Feature[] };
const features = [...collection.features].sort((a, b) => (ISO_CODES[a.properties.identificatie] ?? "").localeCompare(ISO_CODES[b.properties.identificatie] ?? ""));
const codes = features.map((feature) => ISO_CODES[feature.properties.identificatie]);
if (features.length !== 12 || new Set(codes).size !== 12 || codes.includes(undefined)) {
  throw new Error(`the file must have the 12 provinces once each: ${features.map((feature) => feature.properties.identificatie).join(", ")}`);
}

/** This function rounds a position, and removes a position that is equal to the position before it. */
function rounded(ring: readonly Position[]): Position[] {
  const scale = 10 ** DECIMALS;
  const out: Position[] = [];
  for (const position of ring) {
    const next: Position = [Math.round(position[0] * scale) / scale, Math.round(position[1] * scale) / scale];
    const last = out[out.length - 1];
    if (last === undefined || last[0] !== next[0] || last[1] !== next[1]) out.push(next);
  }
  return out;
}

const simplified = simplifyRegions(
  features.map((feature) => feature.geometry),
  TOLERANCE_KM,
);
let positions = 0;
const entries = features.map((feature, index) => {
  const region = simplified[index]!;
  const polygons = (region.type === "Polygon" ? [region.coordinates] : region.coordinates).map((rings) => rings.map(rounded));
  // The locator refuses a ring that is not closed or has too few positions: the written shapes must load.
  pointLocator({ type: "MultiPolygon", coordinates: polygons });
  const text = polygons.map((rings) =>
    rings.map((ring) => {
      positions += ring.length;
      const lines: string[] = [];
      for (let at = 0; at < ring.length; at += POSITIONS_PER_LINE) {
        lines.push(
          ring
            .slice(at, at + POSITIONS_PER_LINE)
            .map(([lon, lat]) => `${String(lon)},${String(lat)}`)
            .join(" "),
        );
      }
      return lines;
    }),
  );
  const polygonText = text
    .map((rings) => `      [\n${rings.map((lines) => `        [\n${lines.map((line) => `          "${line}",`).join("\n")}\n        ],`).join("\n")}\n      ],`)
    .join("\n");
  return `  {\n    code: "${codes[index]!}",\n    kadaster: "${feature.properties.identificatie}",\n    name: ${JSON.stringify(feature.properties.naam)},\n    polygons: [\n${polygonText}\n    ],\n  },`;
});

writeFileSync(
  new URL("../src/province-shapes.ts", import.meta.url),
  `/**
 * The simplified boundaries of the 12 provinces of the Netherlands. The script \`scripts/province-shapes.ts\` writes this
 * file from the layer \`provinciegebied\` of the Kadaster (BRK Bestuurlijke Gebieden), under the license CC BY 4.0. Do not
 * edit this file by hand. The source, the date and the license are in \`fixtures/README.md\`.
 */

/** The text of one ring: lines of positions. Each position is \`lon,lat\` in degrees, and a space separates two positions. */
export type RingText = readonly string[];

/** One province: its ISO 3166-2 code, its code at the Kadaster, its name and its polygons. */
export interface ProvinceShape {
  /** The ISO 3166-2 code, for example \`NL-ZH\`. */
  readonly code: string;
  /** The code at the Kadaster: \`PV\` and the CBS code of the province, for example \`PV28\`. */
  readonly kadaster: string;
  readonly name: string;
  /** The polygons. The first ring of each polygon is the outside. Each ring closes on its first position. */
  readonly polygons: readonly (readonly RingText[])[];
}

/** The largest distance in kilometres from a removed position of the source to the simplified boundary. */
export const PROVINCE_TOLERANCE_KM = ${String(TOLERANCE_KM)};

/** The date of the read of the source. */
export const PROVINCE_READ = "${read}";

/** The provinces, in the order of their ISO 3166-2 codes. The shapes have ${String(positions)} positions. */
export const PROVINCE_SHAPES: readonly ProvinceShape[] = [
${entries.join("\n")}
];
`,
);
console.log(`provinces: ${String(features.length)}, positions: ${String(positions)}`);
