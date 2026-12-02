import { areaMeetsPlace, type Observation, type ObservationId, type PlaceId, type WatchedPlace } from "@mark1russell7/alerts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { countBody, mapObservation, NDW_AREA, provinceArea, publishedOf, SERIES, SOURCE_ID, type GroupCounts, type ProvinceCounts } from "./map.ts";
import { PROVINCE_CODES } from "./province.ts";

const AT = Date.parse("2026-11-25T01:12:00.002Z");
const GROUPS: GroupCounts = { accident: 3, congestion: 4, obstruction: 1, closure: 2, works: 9, conditions: 0, other: 5 };

const observe = (body: string): Observation => ({ id: "o1" as ObservationId, source: SOURCE_ID, fetched: AT + 30_000, contentType: "application/json", body, transport: { latency: 1 } });

describe("countBody", () => {
  it("gives the fields in their order, the groups in the order of RECORD_GROUPS and the sum of the groups", () => {
    const shuffled: GroupCounts = { other: 5, works: 9, accident: 3, closure: 2, congestion: 4, conditions: 0, obstruction: 1 };
    expect(countBody(AT, "nl", shuffled, 1, 2)).toBe(
      '{"published":"2026-11-25T01:12:00.002Z","country":"nl","license":"CC0 1.0","records":24,"groups":{"accident":3,"congestion":4,"obstruction":1,"closure":2,"works":9,"conditions":0,"other":5},"unreal":1,"faults":2}',
    );
    expect(publishedOf(countBody(AT, "nl", GROUPS, 0, 0))).toBe(AT);
  });
});

describe("publishedOf", () => {
  it("gives undefined for a body that is not one publication", () => {
    for (const body of ["", "[]", "{}", '{"published":"yesterday"}', '{"published":"2026-11-25T01:12:00Z"}', '{"published":12}']) expect(publishedOf(body), body).toBeUndefined();
  });
});

describe("mapObservation", () => {
  it("gives one reading of the country for each measure, at the time of the publication, and no report", () => {
    const mapped = mapObservation(observe(countBody(AT, "nl", GROUPS, 0, 0)));
    expect(mapped.reports).toEqual([]);
    expect(mapped.problems).toEqual([]);
    const expected: [string, number][] = [
      ["records", 24],
      ["accidents", 3],
      ["congestion", 4],
      ["obstructions", 1],
      ["closures", 2],
      ["works", 9],
      ["conditions", 0],
    ];
    expect(mapped.readings).toEqual(expected.map(([measure, value]) => ({ source: SOURCE_ID, measure, series: SERIES, at: AT, value, area: NDW_AREA, observation: "o1" })));
  });

  it("gives a problem that is not fatal for records with a fault, and keeps the readings", () => {
    const mapped = mapObservation(observe(countBody(AT, "nl", GROUPS, 0, 3)));
    expect(mapped.problems.map((problem) => [problem.path, problem.fatal])).toEqual([["faults", false]]);
    expect(mapped.problems[0]?.message).toContain("3 records");
    expect(mapped.readings?.length).toBe(7);
  });

  it("gives a fatal problem and no reading for a body of another country, another license, a bad count or a bad sum", () => {
    const good = JSON.parse(countBody(AT, "nl", GROUPS, 0, 0)) as Record<string, unknown>;
    const bodies = [
      "not json",
      "[]",
      JSON.stringify({ ...good, country: "be" }),
      JSON.stringify({ ...good, license: "CC BY 4.0" }),
      JSON.stringify({ ...good, published: "now" }),
      JSON.stringify({ ...good, records: 23 }),
      JSON.stringify({ ...good, groups: { ...GROUPS, accident: -1 } }),
      JSON.stringify({ ...good, groups: { ...GROUPS, works: 1.5 } }),
      JSON.stringify({ ...good, groups: { accident: 3 } }),
    ];
    for (const body of bodies) {
      const mapped = mapObservation(observe(body));
      expect(mapped.readings, body).toBeUndefined();
      expect(mapped.problems.some((problem) => problem.fatal), body).toBe(true);
    }
  });

  it("gives back the counts of each body of countBody, and does not throw for any text", () => {
    const count = fc.nat(10_000);
    fc.assert(
      fc.property(fc.record({ accident: count, congestion: count, obstruction: count, closure: count, works: count, conditions: count, other: count }), (groups) => {
        const values = new Map(mapObservation(observe(countBody(AT, "nl", groups, 0, 0))).readings?.map((reading) => [reading.measure, reading.value]));
        expect(values.get("records")).toBe(Object.values(groups).reduce((a, b) => a + b, 0));
        expect(values.get("closures")).toBe(groups.closure);
      }),
    );
    fc.assert(fc.property(fc.string(), (text) => void expect(() => mapObservation(observe(text))).not.toThrow()));
  });
});

describe("the readings of the provinces", () => {
  const none: GroupCounts = { accident: 0, congestion: 0, obstruction: 0, closure: 0, works: 0, conditions: 0, other: 0 };
  // The groups of GROUPS: 3 + 4 + 1 + 2 + 9 + 0 + 5 records, in two provinces and in no province.
  const REGIONS: ProvinceCounts = {
    provinces: { "NL-ZH": { ...none, accident: 2, congestion: 4, works: 9 }, "NL-UT": { ...none, accident: 1, closure: 2 } },
    unplaced: { ...none, obstruction: 1, other: 5 },
  };

  it("gives the province lists in the order of PROVINCE_CODES, with 0 for each province with no count", () => {
    const body = JSON.parse(countBody(AT, "nl", GROUPS, 0, 0, REGIONS)) as { provinces: Record<string, number[]>; unplaced: number[] };
    expect(Object.keys(body.provinces)).toEqual(PROVINCE_CODES);
    expect(body.provinces["NL-ZH"]).toEqual([2, 4, 0, 0, 9, 0, 0]);
    expect(body.provinces["NL-LI"]).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(body.unplaced).toEqual([0, 0, 1, 0, 0, 0, 5]);
  });

  it("gives the readings of the country first, then one reading of each measure for each province, with the code of the province as the series and the area", () => {
    const mapped = mapObservation(observe(countBody(AT, "nl", GROUPS, 0, 0, REGIONS)));
    expect(mapped.problems).toEqual([]);
    expect(mapped.readings?.slice(0, 7).every((reading) => reading.series === SERIES && reading.area === NDW_AREA)).toBe(true);
    expect(mapped.readings?.length).toBe(7 * 13);
    const utrecht = mapped.readings?.filter((reading) => reading.series === "NL-UT");
    expect(utrecht?.map((reading) => [reading.measure, reading.value])).toEqual([
      ["records", 3],
      ["accidents", 1],
      ["congestion", 0],
      ["obstructions", 0],
      ["closures", 2],
      ["works", 0],
      ["conditions", 0],
    ]);
    expect(utrecht?.every((reading) => JSON.stringify(reading.area) === JSON.stringify(provinceArea("NL-UT")))).toBe(true);
    expect(provinceArea("NL-UT")).toEqual({ type: "code", system: "iso3166", code: "NL-UT" });
  });

  it("keeps the readings of the country, and gives a problem that is not fatal and no reading of a province, for bad counts of the provinces", () => {
    const good = JSON.parse(countBody(AT, "nl", GROUPS, 0, 0, REGIONS)) as Record<string, unknown> & { provinces: Record<string, number[]> };
    const bodies = [
      { ...good, provinces: [] },
      { ...good, provinces: { ...good.provinces, "BE-VAN": [0, 0, 0, 0, 0, 0, 0] } },
      { ...good, provinces: { ...good.provinces, "NL-ZH": [2, 4, 0, 0, 9, 0] } },
      { ...good, provinces: { ...good.provinces, "NL-ZH": [2, 4, 0, 0, 9, 0, -1] } },
      { ...good, provinces: Object.fromEntries(Object.entries(good.provinces).filter(([code]) => code !== "NL-GR")) },
      { ...good, unplaced: [0, 0, 1, 0, 0, 0] },
      { ...good, unplaced: [0, 0, 1, 0, 0, 0, 4] },
      { ...good, unplaced: undefined },
    ];
    for (const body of bodies) {
      const text = JSON.stringify(body);
      const mapped = mapObservation(observe(text));
      expect(mapped.problems.map((problem) => [problem.path, problem.fatal]), text).toEqual([["provinces", false]]);
      expect(mapped.readings?.length, text).toBe(7);
    }
  });

  it("gives back the counts of each province of each body of countBody", () => {
    const count = fc.nat(1_000);
    const groups = fc.record({ accident: count, congestion: count, obstruction: count, closure: count, works: count, conditions: count, other: count });
    fc.assert(
      fc.property(fc.dictionary(fc.constantFrom(...PROVINCE_CODES), groups), groups, (provinces, unplaced) => {
        const country = Object.fromEntries(Object.keys(none).map((group) => [group, Object.values(provinces).reduce((total, counts) => total + counts[group as keyof GroupCounts], unplaced[group as keyof GroupCounts])])) as unknown as GroupCounts;
        const mapped = mapObservation(observe(countBody(AT, "nl", country, 0, 0, { provinces, unplaced })));
        expect(mapped.problems).toEqual([]);
        for (const code of PROVINCE_CODES) {
          const closures = mapped.readings?.find((reading) => reading.series === code && reading.measure === "closures");
          expect(closures?.value).toBe(provinces[code]?.closure ?? 0);
        }
      }),
      { numRuns: 50 },
    );
  });
});

describe("the area of the national readings (AL-282)", () => {
  it("meets a place with the code of the Netherlands, and a place of a province, in the system of the places", () => {
    const country: WatchedPlace = { id: "country" as PlaceId, codes: [{ system: "iso3166", code: "NL" }], bufferKm: 0 };
    const province: WatchedPlace = { id: "province" as PlaceId, codes: [{ system: "iso3166", code: "NL-ZH" }], bufferKm: 0 };
    expect(areaMeetsPlace(NDW_AREA, country)).toBe(true);
    expect(areaMeetsPlace(NDW_AREA, province)).toBe(true);
    expect(areaMeetsPlace(provinceArea("NL-ZH"), province)).toBe(true);
  });
});
