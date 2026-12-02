import { describe, expect, it } from "vitest";
import type { Incident, IncidentLine, PlaceId, ReportId, WatchedPlace } from "./contracts.ts";
import { CERTAINTY_CHANCE, LIVE_CHANCES_SCHEMA, liveChances, liveChancesFile, parseLiveChances } from "./live-chance.ts";

// Public places in Kansas and Texas: Sedgwick County KS and Bexar County TX.
const home = "place-1" as PlaceId;
const other = "place-2" as PlaceId;
const places: readonly WatchedPlace[] = [
  { id: home, codes: [{ system: "ugc", code: "KSC173" }, { system: "same", code: "020173" }], bufferKm: 5 },
  { id: other, codes: [{ system: "ugc", code: "TXC029" }, { system: "same", code: "048029" }], bufferKm: 5 },
];
const atHome = [{ type: "code", system: "ugc", code: "KSC173" }] as const;
const atOther = [{ type: "code", system: "same", code: "048029" }] as const;
const AT = Date.UTC(2026, 11, 2, 12);
const DAY = 86_400_000;
const anchor = "a".repeat(64) as ReportId;

type Draft = Omit<Partial<Incident>, "kind"> & { readonly kind?: string };

function incident({ kind = "met.winter.storm", ...fields }: Draft = {}): Incident {
  return {
    anchor,
    reports: [anchor],
    status: "actual",
    kind: { code: kind, label: kind },
    severity: "severe",
    urgency: "expected",
    certainty: "likely",
    areas: atHome,
    about: [],
    live: true,
    corroboration: 1,
    ...fields,
  };
}

function line(report: string, certainty: IncidentLine["certainty"], areas: IncidentLine["areas"], kind = "met.winter.storm"): IncidentLine {
  return { report: report.repeat(64) as ReportId, kind: { code: kind, label: kind }, severity: "severe", urgency: "expected", certainty, areas };
}

describe("CERTAINTY_CHANCE", () => {
  it("gives a band in [0, 1] for each certainty except unknown, in the order of the certainties", () => {
    const bands = [CERTAINTY_CHANCE.unlikely, CERTAINTY_CHANCE.possible, CERTAINTY_CHANCE.likely, CERTAINTY_CHANCE.observed];
    for (const band of bands) expect(band![0] >= 0 && band![0] <= band![1] && band![1] <= 1).toBe(true);
    for (let index = 1; index < bands.length; index += 1) expect(bands[index]![1] >= bands[index - 1]![1]).toBe(true);
    expect(CERTAINTY_CHANCE.unknown).toBeUndefined();
  });
});

describe("liveChances", () => {
  it("gives the band of the certainty for each place that the incident covers, with the kind code as the case", () => {
    const result = liveChances([incident()], places, { at: AT, days: 7 });
    expect(result).toEqual({ chances: [{ case: "met.winter.storm", place: home, low: 0.5, high: 1, source: anchor, certainty: "likely" }], unread: [] });
    const both = liveChances([incident({ certainty: "observed", areas: [...atHome, ...atOther] })], places, { at: AT, days: 7 });
    expect(both.chances.map((item) => [item.place, item.low, item.high])).toEqual([[home, 1, 1], [other, 1, 1]]);
  });

  it("leaves out an incident that is not actual, not live, starts after the window or expired before it", () => {
    const skipped = [
      incident({ status: "exercise" }),
      incident({ status: "test" }),
      incident({ live: false }),
      incident({ onset: AT + 8 * DAY }),
      incident({ expires: AT - 1 }),
    ];
    expect(liveChances(skipped, places, { at: AT, days: 7 }).chances).toEqual([]);
    const kept = [incident({ onset: AT + 7 * DAY }), incident({ onset: AT - DAY, expires: AT })];
    expect(liveChances(kept, places, { at: AT, days: 7 }).chances).toHaveLength(2);
  });

  it("takes the kind and the certainty from the lines that hold the place, and keeps the highest band of a case", () => {
    const lines = [line("b", "possible", atHome), line("c", "likely", atHome), line("d", "observed", atOther), line("e", "observed", atHome, "infra.power.outage")];
    const result = liveChances([incident({ certainty: "unlikely", areas: [...atHome, ...atOther], lines })], places, { at: AT, days: 7 });
    expect(result.chances.map((item) => [item.place, item.case, item.certainty])).toEqual([
      [home, "met.winter.storm", "likely"],
      [home, "infra.power.outage", "observed"],
      [other, "met.winter.storm", "observed"],
    ]);
  });

  it("gives an incident with the certainty unknown as no read, unless a line of the same case at the place has a band", () => {
    expect(liveChances([incident({ certainty: "unknown" })], places, { at: AT, days: 7 })).toEqual({ chances: [], unread: [{ case: "met.winter.storm", place: home, source: anchor }] });
    const lines = [line("b", "unknown", atHome), line("c", "possible", atHome)];
    expect(liveChances([incident({ lines })], places, { at: AT, days: 7 }).unread).toEqual([]);
  });

  it("gives the area of the smallest shape that reaches a place with a position, and no area for a match by codes", () => {
    // A public point in Sedgwick County KS. A circle of 25 km holds it, and a larger circle 40 km away reaches it in no buffer.
    const at = [-97.34, 37.69] as const;
    const placed: readonly WatchedPlace[] = [{ id: home, at, codes: [], bufferKm: 5 }];
    const small = { type: "circle", center: at, radiusKm: 25 } as const;
    const large = { type: "circle", center: at, radiusKm: 50 } as const;
    const far = { type: "circle", center: [-96.8, 37.69], radiusKm: 1 } as const;
    const [chance] = liveChances([incident({ areas: [large, small, far] })], placed, { at: AT, days: 7 }).chances;
    expect(chance!.areaKm2).toBeGreaterThan(Math.PI * 625 * 0.999);
    expect(chance!.areaKm2).toBeLessThan(Math.PI * 625);
    // A place with no position matches by its codes, so its chance has no area.
    expect(liveChances([incident({ areas: [...atHome, small] })], places, { at: AT, days: 7 }).chances[0]).not.toHaveProperty("areaKm2");
  });

  it("gives no chance for an incident that covers no watched place", () => {
    expect(liveChances([incident({ areas: [{ type: "code", system: "ugc", code: "OKC109" }] })], places, { at: AT, days: 7 }).chances).toEqual([]);
  });

  it("refuses a window that is not a finite number of days more than 0", () => {
    expect(() => liveChances([], places, { at: AT, days: 0 })).toThrow(RangeError);
    expect(() => liveChances([], places, { at: AT, days: Number.NaN })).toThrow(RangeError);
  });
});

describe("liveChancesFile and parseLiveChances", () => {
  it("writes the window with the chances, and reads the same file back", () => {
    const file = liveChancesFile([incident(), incident({ anchor: "b".repeat(64) as ReportId, certainty: "unknown" })], places, { at: AT, days: 7 });
    expect(file).toMatchObject({ schema: LIVE_CHANCES_SCHEMA, at: "2026-12-02T12:00:00.000Z", days: 7 });
    expect(file.chances).toHaveLength(1);
    expect(file.unread).toHaveLength(1);
    expect(parseLiveChances(JSON.parse(JSON.stringify(file)))).toEqual({ tag: "ok", value: file });
  });

  it("refuses a file with a bad schema, window or chance, and names each field", () => {
    const file = liveChancesFile([incident()], places, { at: AT, days: 7 });
    const problems = (value: unknown): readonly string[] => {
      const result = parseLiveChances(value);
      return result.tag === "err" ? result.error : [];
    };
    expect(problems(null)).toEqual(["The file of the live chances is not an object."]);
    expect(problems({ ...file, schema: "live-chances/2", at: "no time", days: 0 })).toEqual([
      `The field schema is not ${LIVE_CHANCES_SCHEMA}.`,
      "The field at is not an ISO time.",
      "The field days is not a finite number of days more than 0.",
    ]);
    // A band that is not the band of its certainty, and an item with no place.
    expect(problems({ ...file, chances: [{ ...file.chances[0], high: 0.7 }] })).toEqual(["The item 0 of chances is not valid."]);
    expect(problems({ ...file, unread: [{ case: "met.winter.storm", source: anchor }] })).toEqual(["The item 0 of unread is not valid."]);
    expect(problems({ ...file, chances: "none" })).toEqual(["The field chances is not a list."]);
    expect(problems({ ...file, chances: [{ ...file.chances[0], areaKm2: 0 }] })).toEqual(["The item 0 of chances is not valid."]);
    expect(problems({ ...file, chances: [{ ...file.chances[0], areaKm2: 12.5 }] })).toEqual([]);
  });
});
