import { beforeEach, describe, expect, it, vi } from "vitest";
import { mapPayload, type MapPayload, type MapRegion, type MapShape, type ShapeLookup } from "./map.ts";
import type { Area, Incident, RegionCode, ReportId } from "./contracts.ts";

// The test counts the canonical texts that a pack makes. The mock gives the real function.
const texts = vi.hoisted(() => ({ count: 0 }));
vi.mock("@mark1russell7/rigor-generators", async (importOriginal) => {
  const real = await importOriginal<typeof import("@mark1russell7/rigor-generators")>();
  return {
    ...real,
    canonicalJson: (...args: Parameters<typeof real.canonicalJson>) => {
      texts.count += 1;
      return real.canonicalJson(...args);
    },
  };
});

const { packMap } = await import("./map-wire.ts");

const square = (lon: number, lat: number): MapShape => ({
  type: "polygon",
  rings: [[[lon, lat], [lon + 0.1, lat], [lon + 0.1, lat + 0.1], [lon, lat]]],
});
const ZONES: readonly RegionCode[] = Array.from({ length: 6 }, (_, at) => ({ system: "ugc", code: `KSZ${String(80 + at).padStart(3, "0")}` }));
const OUTLINES = new Map(ZONES.map((code, at) => [code.code, [square(-98 + 0.3 * at, 38)]]));
const shape: ShapeLookup = (code) => OUTLINES.get(code.code);
const BASEMAP: readonly MapRegion[] = ZONES.map((code) => ({ code, name: `Zone ${code.code}`, shapes: shape(code) ?? [] }));

function incident(anchor: string, areas: readonly Area[]): Incident {
  const id = anchor.padEnd(64, "0") as ReportId;
  return { anchor: id, reports: [id], status: "actual", kind: { code: "met.wind", label: "Wind Advisory" }, severity: "moderate", urgency: "expected", certainty: "likely", areas, about: [], live: true, corroboration: 1 };
}

const payloadOf = (incidents: readonly Incident[]): MapPayload =>
  mapPayload({ at: Date.parse("2026-11-26T18:00:00Z"), incidents, people: [], places: [], coverage: [], shape, basemap: BASEMAP });

describe("the kept text of each shape of the wire form (AL-225)", () => {
  beforeEach(() => {
    texts.count = 0;
  });

  it("makes the text of each shape object one time over many packs", () => {
    const own = square(-97, 37);
    const payload = payloadOf([incident("a", [own, ...ZONES.map((code): Area => ({ type: "code", ...code }))]), incident("b", [own])]);
    texts.count = 0;
    packMap(payload);
    const first = texts.count;
    expect(first).toBeGreaterThan(0);
    for (let at = 0; at < 5; at += 1) packMap(payload);
    expect(texts.count).toBe(first);
  });

  it("makes the text only of the new shape after a change of the incidents", () => {
    const payload = payloadOf([incident("a", ZONES.map((code): Area => ({ type: "code", ...code })))]);
    packMap(payload);
    // The payload makes its own texts. The test counts only the texts of the pack.
    const changed = payloadOf([incident("a", ZONES.map((code): Area => ({ type: "code", ...code }))), incident("b", [square(-96, 36)])]);
    texts.count = 0;
    packMap(changed);
    expect(texts.count).toBe(1);
  });
});
