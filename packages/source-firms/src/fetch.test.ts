import { readFileSync } from "node:fs";
import { matchPlaces, type FetchOutcome, type PlaceId, type WatchedPlace } from "@mark1russell7/alerts";
import fc from "fast-check";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { createFirmsFetch, DAY_RANGE, PRODUCTS, readAvailability, readProduct, scanTime, VIIRS_HEADER, WORLD_AREA } from "./fetch.ts";
import { hotspotArea, SOURCE_ID } from "./map.ts";

/** A real answer of the area API for NOAA-21, cut to 7 rows (`fixtures/README.md`). */
const AREA = readFileSync(new URL("../fixtures/viirs-noaa21-area.csv", import.meta.url), "utf8");
/** The real answer of the dates of the data of 2026-11-26. */
const DATES = readFileSync(new URL("../fixtures/availability.csv", import.meta.url), "utf8");
const AT = Date.parse("2026-11-26T13:50:00Z");
const KEY = "0123456789abcdef0123456789abcdef";
const BASE = "https://firms.example.test";

/** This function gives a place of the tests at a position, with a buffer. */
const place = (id: string, lon: number, lat: number, bufferKm = 0): WatchedPlace => ({ id: id as PlaceId, codes: [], at: [lon, lat], bufferKm });
/** A place at the hotspot of the high confidence in the middle of the fire of the fixture, with a buffer of 1 km. */
const NEAR = place("near", 24.75465, 8.53907, 1);
/** A place 1 degree to the north of the fire. */
const FAR = place("far", 24.75465, 9.6, 1);

const csv = (body: string, status = 200): Reply => ({ status, statusText: status === 200 ? "OK" : "Error", headers: { "content-type": "text/plain;charset=UTF-8" }, body });
const EMPTY = csv(`${VIIRS_HEADER}\n`);

/** This function makes a fetch whose transport gives `dates` for the dates, `area` for NOAA-21, and no row for each other product. */
const fetchWith = (area: Reply = csv(AREA), dates: Reply = csv(DATES)) => {
  const sent: Exchange[] = [];
  const transport: Transport = async (exchange) => {
    sent.push(exchange);
    if (exchange.url.includes("/data_availability/")) return dates;
    return exchange.url.includes("/VIIRS_NOAA21_NRT/") ? area : EMPTY;
  };
  let time = AT;
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  const fetch = createFirmsFetch({ pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport, userAgent: "alerts-tests", mapKey: KEY, baseUrl: BASE, minIntervalMs: 0, timeoutMs: 1000 });
  return { fetch, sent };
};
const bodiesOf = (outcome: FetchOutcome) => (outcome.ok ? outcome.observations.map((observation) => JSON.parse(observation.body) as Record<string, unknown>) : []);
const idsOf = (outcome: FetchOutcome) => (outcome.ok ? outcome.observations.map((observation) => observation.id) : []);

describe("scanTime", () => {
  it("gives the time of a scan in UTC from a date and a time with no zero at the start", () => {
    expect(scanTime("2026-11-25", "1223")).toBe("2026-11-25T12:23:00Z");
    expect(scanTime("2026-11-26", "15")).toBe("2026-11-26T00:15:00Z");
    expect(scanTime("2026-11-26", "7")).toBe("2026-11-26T00:07:00Z");
  });

  it("gives undefined for a date or a time that is not valid", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["2026-11-26", "2460"],
      ["2026-02-30", "0100"],
      ["26-11-2026", "0100"],
      ["2026-11-26", "12345"],
      ["2026-11-26", ""],
    ];
    for (const [date, time] of cases) expect(scanTime(date, time), `${date} ${time}`).toBeUndefined();
  });
});

describe("readProduct", () => {
  it("gives each hotspot of the nominal and the high confidence of a real answer, and counts the hotspots of the low confidence", () => {
    const rows = readProduct("VIIRS_NOAA21_NRT", AREA);
    expect(rows?.invalid).toEqual([]);
    expect(rows?.low).toBe(1);
    expect(rows?.hotspots.map((hotspot) => hotspot.confidence)).toEqual(["h", "n", "h", "n", "n", "n"]);
    expect(rows?.hotspots[0]).toEqual({
      type: "hotspot",
      product: "VIIRS_NOAA21_NRT",
      latitude: 8.51397,
      longitude: 24.74526,
      scanned: "2026-11-25T12:23:00Z",
      satellite: "N21",
      instrument: "VIIRS",
      confidence: "h",
      version: "2.0NRT",
      frp: 15.79,
      scanKm: 0.47,
      trackKm: 0.64,
      daynight: "D",
    });
  });

  it("gives no hotspot for an answer with only the header, and undefined for an answer with a different header", () => {
    expect(readProduct("VIIRS_NOAA20_NRT", `${VIIRS_HEADER}\n`)).toEqual({ hotspots: [], low: 0, far: 0, invalid: [] });
    expect(readProduct("VIIRS_NOAA20_NRT", "Invalid MAP_KEY.")).toBeUndefined();
    expect(readProduct("VIIRS_NOAA20_NRT", "")).toBeUndefined();
  });

  it("keeps each row that is not valid as text", () => {
    const rows = readProduct(
      "VIIRS_NOAA21_NRT",
      `${VIIRS_HEADER}\n1,2,3\n95,24,367,0.47,0.64,2026-11-25,1223,N21,VIIRS,h,2.0NRT,301.9,15.79,D\n8,24,367,0.47,0.64,2026-11-25,1223,N21,VIIRS,x,2.0NRT,301.9,15.79,D\n`,
    );
    expect(rows?.hotspots).toEqual([]);
    expect(rows?.invalid).toHaveLength(3);
  });

  it("does not throw for any text", () => {
    fc.assert(fc.property(fc.string(), (text) => void readProduct("VIIRS_NOAA20_NRT", `${VIIRS_HEADER}\n${text}`)));
  });
});

describe("readProduct with near (AL-229)", () => {
  // A world answer: the 7 rows of the fixture and many rows far from the fire, at positions of a fixed rule.
  const [header = "", ...rows] = AREA.split(/\r?\n/u).filter((line) => line !== "");
  const farRows = Array.from({ length: 20_000 }, (_, index) => {
    const lat = -60 + ((index * 7919) % 12_000) / 100;
    const lon = -179 + ((index * 104_729) % 35_800) / 100;
    const cells = (rows[0] ?? "").split(",");
    // Each far row is more than 1 degree from the fire.
    const shifted = Math.abs(lat - (NEAR.at?.[1] ?? 0)) < 1.5 ? lat + 10 : lat;
    return [shifted.toFixed(5), lon.toFixed(5), ...cells.slice(2)].join(",");
  });
  const WORLD = [header, ...farRows.slice(0, 10_000), ...rows, ...farRows.slice(10_000)].join("\n");
  const keep = (areas: Parameters<typeof matchPlaces>[0]["areas"]) => matchPlaces({ areas }, [NEAR]).length > 0;

  it("keeps the same hotspots as a read with no near and a filter after it, and counts the far rows", () => {
    const filtered = readProduct("VIIRS_NOAA21_NRT", WORLD, keep);
    const all = readProduct("VIIRS_NOAA21_NRT", WORLD);
    expect(filtered?.hotspots).toEqual(all?.hotspots.filter((hotspot) => keep([hotspotArea(hotspot)])));
    expect(filtered?.hotspots.length).toBe(2);
    expect(filtered).toMatchObject({ low: all?.low, invalid: [] });
    expect((filtered?.far ?? 0) + (filtered?.hotspots.length ?? 0)).toBe(all?.hotspots.length);
  });

  it("calls near once for each row that is not of the low confidence, and builds a hotspot only for a kept row", () => {
    let calls = 0;
    const read = readProduct("VIIRS_NOAA21_NRT", WORLD, (areas) => {
      calls += 1;
      return keep(areas);
    });
    // The gate of the cost: each row costs one call, and no far row gets a time or an object.
    expect(calls).toBe((read?.far ?? 0) + (read?.hotspots.length ?? 0));
    expect(read?.far).toBeGreaterThanOrEqual(20_000);
  });

  it("reads the lines of a text with CR LF ends and empty lines as the lines of a text with LF ends", () => {
    const crlf = `${AREA.replace(/\n/gu, "\r\n")}\r\n\r\n`;
    expect(readProduct("VIIRS_NOAA21_NRT", crlf)).toEqual(readProduct("VIIRS_NOAA21_NRT", AREA));
  });
});

describe("readAvailability", () => {
  it("gives the newest date of each VIIRS product that the fetch reads", () => {
    expect(readAvailability(DATES)).toEqual({ VIIRS_NOAA20_NRT: "2026-11-26", VIIRS_NOAA21_NRT: "2026-11-26", VIIRS_SNPP_NRT: "2026-11-02" });
    expect(readAvailability("Invalid MAP_KEY.")).toBeUndefined();
  });
});

describe("createFirmsFetch", () => {
  it("reads the dates, then the hotspots of each product of the whole Earth, with the key only in the path", async () => {
    const { fetch, sent } = fetchWith();
    const outcome = await fetch({ watch: { places: [NEAR] } });
    expect(sent.map((exchange) => exchange.url)).toEqual([
      `${BASE}/api/data_availability/csv/${KEY}/ALL`,
      ...PRODUCTS.map((product) => `${BASE}/api/area/csv/${KEY}/${product}/${WORLD_AREA}/${String(DAY_RANGE)}`),
    ]);
    expect(sent[0]?.headers).toMatchObject({ "user-agent": "alerts-tests", accept: "text/csv" });
    expect(outcome).toMatchObject({ ok: true, complete: true });
    expect(JSON.stringify(outcome)).not.toContain(KEY);
    // The two hotspots at the place: the high confidence at its point and the nominal confidence 0.46 km to the east.
    // The hotspot of the low confidence 0.47 km to the west gives no observation.
    expect(bodiesOf(outcome).map((body) => [body["type"], body["latitude"] ?? null, body["confidence"] ?? null])).toEqual([
      ["availability", null, null],
      ["hotspot", 8.53907, "h"],
      ["hotspot", 8.53961, "n"],
    ]);
    expect(bodiesOf(outcome)[0]).toEqual({ type: "availability", products: { VIIRS_NOAA20_NRT: "2026-11-26", VIIRS_NOAA21_NRT: "2026-11-26", VIIRS_SNPP_NRT: "2026-11-02" } });
    expect(outcome.ok && outcome.observations.every((observation) => observation.source === SOURCE_ID)).toBe(true);
  });

  it("gives only the hotspots that the matcher of the core matches with a place", async () => {
    const rows = readProduct("VIIRS_NOAA21_NRT", AREA)?.hotspots ?? [];
    const kept = bodiesOf(await fetchWith().fetch({ watch: { places: [NEAR] } }))
      .filter((body) => body["type"] === "hotspot")
      .map((body) => body["latitude"]);
    expect(kept).toEqual(rows.filter((hotspot) => matchPlaces({ areas: [hotspotArea(hotspot)] }, [NEAR]).length > 0).map((hotspot) => hotspot.latitude));
  });

  it("gives the same observation ids for the same rows, and only the dates for a far place or a place with no position", async () => {
    const first = idsOf(await fetchWith().fetch({ watch: { places: [NEAR] } }));
    expect(first).toHaveLength(3);
    expect(idsOf(await fetchWith().fetch({ watch: { places: [NEAR] } }))).toEqual(first);
    expect(bodiesOf(await fetchWith().fetch({ watch: { places: [FAR] } }))).toHaveLength(1);
    const { fetch, sent } = fetchWith();
    expect(bodiesOf(await fetch({ watch: { places: [{ id: "none" as PlaceId, codes: [], bufferKm: 100 }] } }))).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  describe("the match on the machine (AL-229)", () => {
    // The near function of the fetch input: the runtime makes it from the places on the machine. The source gets no position.
    const nearOf = (places: readonly WatchedPlace[]) => (areas: Parameters<typeof matchPlaces>[0]["areas"]) => matchPlaces({ areas }, places).length > 0;
    const blind = { id: "near" as PlaceId, codes: [], bufferKm: 1 };

    it("asks for the whole Earth, keeps the hotspots near a place, and no request holds a place", async () => {
      const { fetch, sent } = fetchWith();
      const outcome = await fetch({ watch: { places: [blind] }, near: nearOf([NEAR]) });
      expect(sent.map((exchange) => exchange.url)).toEqual([
        `${BASE}/api/data_availability/csv/${KEY}/ALL`,
        ...PRODUCTS.map((product) => `${BASE}/api/area/csv/${KEY}/${product}/${WORLD_AREA}/${String(DAY_RANGE)}`),
      ]);
      expect(outcome).toMatchObject({ ok: true, complete: true });
      // The same two hotspots as the match with the watched places.
      expect(bodiesOf(outcome)).toEqual(bodiesOf(await fetchWith().fetch({ watch: { places: [NEAR] } })));
      for (const exchange of sent) expect(exchange.url).not.toMatch(/\d+\.\d+|\d+,\d+/u);
    });

    it("gives only the dates when no place is near, and does not read the positions of the places", async () => {
      expect(bodiesOf(await fetchWith().fetch({ watch: { places: [blind] }, near: nearOf([FAR]) }))).toHaveLength(1);
      expect(bodiesOf(await fetchWith().fetch({ watch: { places: [] }, near: () => false }))).toHaveLength(1);
      // A position in the places of the watch does not change the requests: near decides.
      const { fetch, sent } = fetchWith();
      await fetch({ watch: { places: [NEAR] }, near: nearOf([FAR]) });
      expect(sent.every((exchange) => exchange.url.includes("/data_availability/") || exchange.url.includes(`/${WORLD_AREA}/`))).toBe(true);
    });
  });

  it("gives an invalid key as an auth failure, with no key in the message", async () => {
    const outcome = await fetchWith(EMPTY, csv("Invalid MAP_KEY.", 400)).fetch({ watch: { places: [NEAR] } });
    expect(outcome).toMatchObject({ ok: false, failure: { kind: "auth" } });
    expect(JSON.stringify(outcome)).not.toContain(KEY);
  });

  it("gives the answer of the limit as rate-limited, and an answer that is not the CSV as a server failure with no key", async () => {
    const limited = await fetchWith(csv("Exceeding allowed transaction limit.", 429)).fetch({ watch: { places: [NEAR] } });
    expect(limited).toMatchObject({ ok: false, failure: { kind: "rate-limited", retryAfter: 600_000 } });
    const other = await fetchWith(csv(`<html>${KEY}</html>`)).fetch({ watch: { places: [NEAR] } });
    expect(other).toMatchObject({ ok: false, failure: { kind: "server" } });
    expect(JSON.stringify(other)).not.toContain(KEY);
  });

  it("gives a fetch with a row that is not valid as not complete", async () => {
    expect(await fetchWith(csv(`${AREA}1,2,3\n`)).fetch({ watch: { places: [NEAR] } })).toMatchObject({ ok: true, complete: false });
  });
});
