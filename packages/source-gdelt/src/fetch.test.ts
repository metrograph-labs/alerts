import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Cursor, FetchOutcome, PlaceId, Watch, WatchedPlace } from "@mark1russell7/alerts";
import { writeZipEntries } from "@mark1russell7/files/archive";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";

import { checkCanary } from "./check.ts";
import { censusBody, watchedCountries, createGdeltFetch, cursorOf, eventFilePath, headBody, LAST_UPDATE_PATH, nearPlaces, readCursor, readEventFile, readLastUpdate, stampsToRead } from "./fetch.ts";
import { mapObservation } from "./map.ts";
import { addedTime, eventOf } from "./row.ts";

/** The 5 real lines of the event file of 2026-11-23 20:00 UTC (`fixtures/README.md`). */
const TEXT = readFileSync(new URL("../fixtures/events-20261123200000.tsv", import.meta.url), "utf8");
const STAMP = "20261123200000";
const START = addedTime(STAMP)! + 5 * 60_000;
const BASE = "https://gdelt.test";
const MIN = 60_000;

/** This function gives a watched place of the tests at a point. The places of the tests are public places. */
const place = (id: string, at?: readonly [number, number], bufferKm = 0): WatchedPlace => ({ id: id as PlaceId, codes: [], ...(at === undefined ? {} : { at: [...at] as [number, number] }), bufferKm });

/** The places of the tests: the cities of the three kept events. The requests hold no place. */
const WATCH: Watch = { places: [place("dhaka", [90.4086, 23.7231]), place("port-au-prince", [-72.335, 18.5392]), place("gaza", [34.3333, 31.4167])] };

/** This function gives a ZIP archive of one text file, stored with no compression. */
const textZip = (name: string, text: string): Uint8Array => writeZipEntries([{ name, bytes: new TextEncoder().encode(text), method: 0 }]);

/** This function gives the time `YYYYMMDDHHMMSS` that is `minutes` after the time of the fixture. */
const stampAfter = (minutes: number): string => new Date(addedTime(STAMP)! + minutes * MIN).toISOString().replace(/\D/g, "").slice(0, 14);

/** This function gives the archive of an event file of the time `stamp`, with the real lines and that time of addition. */
const archiveOf = (stamp: string): Uint8Array => textZip(`${stamp}.export.CSV`, TEXT.replaceAll("\t20261123200000\t", `\t${stamp}\t`));

/** This function gives the text of `lastupdate.txt` for an archive, in the real format. */
const lastUpdateOf = (stamp: string, archive: Uint8Array, md5 = createHash("md5").update(archive).digest("hex")): string =>
  [
    `${archive.byteLength} ${md5} http://data.gdeltproject.org/gdeltv2/${stamp}.export.CSV.zip`,
    `48251 0123456789abcdef0123456789abcdef http://data.gdeltproject.org/gdeltv2/${stamp}.mentions.CSV.zip`,
    `6876277 fedcba9876543210fedcba9876543210 http://data.gdeltproject.org/gdeltv2/${stamp}.gkg.csv.zip`,
  ].join("\n");

const text = (body: string, status = 200): Reply => ({ status, statusText: status === 200 ? "OK" : "Error", headers: { "content-type": "text/plain" }, body });
const bytes = (data: Uint8Array): Reply => ({ status: 200, statusText: "OK", headers: { "content-type": "application/zip" }, body: "", bytes: data });
const missing: Reply = { status: 404, statusText: "Not Found", headers: {}, body: "" };

/**
 * This function makes a fetch whose transport answers from a map of paths. Each test changes the map between fetches.
 * As the runtime, the harness keeps the cursor of each fetch that succeeds and gives it to the next fetch. `start` makes
 * the fetch function again with the kept cursor, as a start of the runtime does.
 */
const fetchWith = (routes: Map<string, Reply>, watch: Watch = WATCH) => {
  const sent: Exchange[] = [];
  // The count of the requests that give a measured time. An optional request gives none.
  const measured = { count: 0 };
  const transport: Transport = async (exchange) => {
    sent.push(exchange);
    const path = new URL(exchange.url).pathname;
    return routes.get(path) ?? missing;
  };
  let time = START;
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  const make = () => createGdeltFetch({ pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport, userAgent: "alerts-tests", baseUrl: BASE, minIntervalMs: 0, timeoutMs: 1000, limits: { limit: (_source, hand) => hand, note: () => void (measured.count += 1) } });
  let fetch = make();
  let cursor: Cursor | undefined;
  const fetchOnce = async (): Promise<FetchOutcome> => {
    const outcome = await fetch({ watch, ...(cursor === undefined ? {} : { cursor }) });
    if (outcome.ok && outcome.cursor !== undefined) cursor = outcome.cursor;
    return outcome;
  };
  return { fetch: fetchOnce, sent, move: (ms: number) => void (time += ms), start: () => void (fetch = make()), cursor: () => cursor, measured };
};

/** This function puts the event file of `stamp` in the routes, and names it in `lastupdate.txt`. */
const publish = (routes: Map<string, Reply>, stamp: string): void => {
  const archive = archiveOf(stamp);
  routes.set(eventFilePath(stamp), bytes(archive));
  routes.set(LAST_UPDATE_PATH, text(lastUpdateOf(stamp, archive)));
};

/**
 * This function gives the text of the fixture with its line 2, a fight with the place of a country, moved to a US state
 * (AL-142). The state and the region are public places.
 */
const stateText = (stamp: string, adm1 = "USTX"): string =>
  TEXT.replaceAll("	20261123200000	", `	${stamp}	`)
    .split(String.fromCharCode(10))
    .map((line, index) => {
      if (index !== 1) return line;
      const fields = line.split("	");
      fields[51] = "2";
      fields[53] = "US";
      fields[54] = adm1;
      return fields.join("	");
    })
    .join(String.fromCharCode(10));

/** This function gives a watched place of the tests with the codes of a US state. */
const statePlace = (id: string, state: string): WatchedPlace => ({ id: id as PlaceId, codes: [{ system: "state", code: state }, { system: "iso3166", code: "US" }, { system: "iso3166", code: `US-${state}` }], bufferKm: 0 });

const eventOfLine = (index: number) => eventOf(TEXT.trim().split(String.fromCharCode(10))[index]!)!;
const bodiesOf = (outcome: FetchOutcome): Record<string, unknown>[] => (outcome.ok ? outcome.observations.map((observation) => JSON.parse(observation.body) as Record<string, unknown>) : []);
const pathsOf = (sent: readonly Exchange[]): string[] => sent.map((exchange) => new URL(exchange.url).pathname);

describe("readLastUpdate", () => {
  it("reads the line of the event file in the real format", () => {
    const archive = archiveOf(STAMP);
    expect(readLastUpdate(lastUpdateOf(STAMP, archive))).toEqual({ stamp: STAMP, size: archive.byteLength, md5: createHash("md5").update(archive).digest("hex") });
  });

  it("gives undefined for a text with no event file", () => {
    expect(readLastUpdate("")).toBeUndefined();
    expect(readLastUpdate("<html>moved</html>")).toBeUndefined();
    expect(readLastUpdate("1 0123456789abcdef0123456789abcdef http://data.gdeltproject.org/gdeltv2/20261131000000.export.CSV.zip")).toBeUndefined();
  });
});

describe("stampsToRead", () => {
  it("reads only the newest file at the first fetch, and the files after the last one later", () => {
    expect(stampsToRead(undefined, STAMP)).toEqual({ stamps: [STAMP], dropped: 0 });
    expect(stampsToRead(STAMP, STAMP)).toEqual({ stamps: [], dropped: 0 });
    expect(stampsToRead(STAMP, stampAfter(30))).toEqual({ stamps: [stampAfter(15), stampAfter(30)], dropped: 0 });
  });

  it("reads at most the newest 4 files after a gap, and counts the files that it drops", () => {
    expect(stampsToRead(STAMP, stampAfter(120))).toEqual({ stamps: [stampAfter(75), stampAfter(90), stampAfter(105), stampAfter(120)], dropped: 4 });
  });
});

describe("readEventFile", () => {
  it("reads the kept events of a real file, and examines the size and the digest", () => {
    const archive = archiveOf(STAMP);
    const expected = readLastUpdate(lastUpdateOf(STAMP, archive))!;
    const file = readEventFile(archive, STAMP, expected);
    expect(typeof file).toBe("object");
    expect(file).toMatchObject({ lines: 5, parsed: 5, reported: 3 });
    expect(typeof file === "object" ? file.bodies.map((body) => (JSON.parse(body) as { id: string }).id) : []).toEqual(["1334657047", "1334657169", "1334657442"]);
    expect(readEventFile(archive, STAMP, { ...expected, size: expected.size + 1 })).toMatch(/bytes/);
    expect(readEventFile(archive, STAMP, { ...expected, md5: "0".repeat(32) })).toMatch(/MD5/);
  });

  it("reads a compressed archive with the method deflate, as GDELT gives", () => {
    const archive = new Uint8Array(readFileSync(new URL(`../fixtures/${STAMP}.export.CSV.zip`, import.meta.url)));
    expect(archive[8]).toBe(8);
    expect(readEventFile(archive, STAMP)).toMatchObject({ lines: 5, parsed: 5, reported: 3 });
  });

  it("gives the text of the fault for bytes that are not one event file", () => {
    expect(readEventFile(new Uint8Array([1, 2, 3]), STAMP)).toMatch(/not valid/);
    expect(readEventFile(archiveOf(STAMP), stampAfter(15))).toMatch(/no file/);
  });
});

describe("the census of the regions (AL-142)", () => {
  it("counts the events of a state with the place of the state only, and gives 0 to a region with no event", () => {
    const archive = textZip(`${STAMP}.export.CSV`, stateText(STAMP));
    const file = readEventFile(archive, STAMP, undefined, () => true, ["CA", "TX"]);
    expect(typeof file === "object" ? file.census : file).toEqual({ CA: 0, TX: 1 });
    expect(typeof file === "object" ? file.reported : file).toBe(3);
    const none = readEventFile(archive, STAMP);
    expect(typeof none === "object" ? none.census : none).toEqual({});
  });

  it("writes the census body with the regions in order", () => {
    expect(censusBody(STAMP, { TX: 1, CA: 0 })).toBe(`{"census":"${STAMP}","regions":{"CA":0,"TX":1}}`);
  });

  it("gives one census for each file that a fetch reads, only for a watch with a US state", async () => {
    const routes = new Map<string, Reply>();
    const archive = textZip(`${STAMP}.export.CSV`, stateText(STAMP));
    routes.set(eventFilePath(STAMP), bytes(archive));
    routes.set(LAST_UPDATE_PATH, text(lastUpdateOf(STAMP, archive)));
    const { fetch, sent } = fetchWith(routes, { places: [statePlace("austin", "TX")] });
    const outcome = await fetch();
    expect(outcome.ok && outcome.complete).toBe(true);
    expect(sent.every((exchange) => !/TX/.test(exchange.url))).toBe(true);
    expect(bodiesOf(outcome)).toEqual([{ census: STAMP, regions: { TX: 1 } }, { file: STAMP, lines: 5, parsed: 5, reported: 3, near: 0 }]);
    const readings = outcome.ok ? mapObservation(outcome.observations[0]!) : undefined;
    expect(readings?.problems).toEqual([]);
    expect(readings?.readings?.map((reading) => [reading.series, reading.value, reading.at])).toEqual([["TX", 1, addedTime(STAMP)]]);
  });
});

describe("the census of the countries (AL-162)", () => {
  // Neutral places: a country code and a subdivision code, with no position.
  const countryPlace = (id: string, ...codes: string[]): WatchedPlace => ({ id: id as PlaceId, codes: codes.map((code) => ({ system: "iso3166", code })), bufferKm: 0 });
  // The count of the events of `countEvent` in Haiti (FIPS HA, ISO HT) in the fixture.
  const COUNTED = 1;

  it("gives the ISO 3166-1 countries of the places, also of a subdivision, with no United States", () => {
    expect(watchedCountries([countryPlace("b", "HT"), countryPlace("a", "UA-18"), countryPlace("c", "HT", "FR"), statePlace("austin", "TX")])).toEqual(["FR", "HT", "UA"]);
    expect(watchedCountries([statePlace("austin", "TX"), countryPlace("x", "USA", "U"), countryPlace("y", "us")])).toEqual([]);
  });

  it("counts the events of a country by the ISO code of its FIPS 10-4 code, and gives 0 to a country with no event", () => {
    const archive = archiveOf(STAMP);
    const file = readEventFile(archive, STAMP, undefined, () => true, [], ["FR", "HT"]);
    expect(typeof file === "object" ? file.countries : file).toEqual({ FR: 0, HT: COUNTED });
    const none = readEventFile(archive, STAMP);
    expect(typeof none === "object" ? none.countries : none).toEqual({});
  });

  it("writes the countries in order, and no field for a census with no country", () => {
    expect(censusBody(STAMP, { TX: 1 }, { HT: 2, FR: 0 })).toBe(`{"census":"${STAMP}","regions":{"TX":1},"countries":{"FR":0,"HT":2}}`);
    expect(censusBody(STAMP, {}, {})).toBe(`{"census":"${STAMP}","regions":{}}`);
  });

  it("gives one census for a watch with a country only, and its readings meet the place of the country", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    const { fetch } = fetchWith(routes, { places: [countryPlace("abroad", "HT")] });
    const outcome = await fetch();
    expect(bodiesOf(outcome)[0]).toEqual({ census: STAMP, regions: {}, countries: { HT: COUNTED } });
    const readings = outcome.ok ? mapObservation(outcome.observations[0]!) : undefined;
    expect(readings?.problems).toEqual([]);
    expect(readings?.readings?.map((reading) => [reading.series, reading.value, reading.area])).toEqual([["iso3166:HT", COUNTED, { type: "code", system: "iso3166", code: "HT" }]]);
  });
});

describe("nearPlaces", () => {
  const haiti = eventOfLine(3);
  it("passes an event whose circle of 25 km reaches a place within its buffer", () => {
    // 0.27 degrees of latitude is 30 km: the circle reaches 25 km, and a buffer of 10 km covers the other 5 km.
    expect(nearPlaces([place("north", [-72.335, 18.5392 + 0.27], 10)])(haiti)).toBe(true);
    expect(nearPlaces([place("north", [-72.335, 18.5392 + 0.27], 0)])(haiti)).toBe(false);
    expect(nearPlaces([place("far", [-72.335, 18.5392 + 0.36], 10)])(haiti)).toBe(false);
  });

  it("passes no event for places with no position", () => {
    expect(nearPlaces([place("no-position")])(haiti)).toBe(false);
    expect(nearPlaces([])(haiti)).toBe(false);
  });
});

describe("createGdeltFetch", () => {
  it("reads lastupdate.txt and the newest file, with no place, and gives the kept events and a head", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    const { fetch, sent, measured } = fetchWith(routes);
    const outcome = await fetch();
    expect(measured.count).toBe(1);
    expect(outcome.ok && outcome.complete).toBe(true);
    expect(outcome.ok ? outcome.asOf : undefined).toBe(addedTime(STAMP));
    expect(pathsOf(sent)).toEqual([LAST_UPDATE_PATH, eventFilePath(STAMP)]);
    expect(sent.every((exchange) => !exchange.url.includes("?") && !/dhaka|haiti|gaza|18\.5|-72|90\.4|34\.3/i.test(exchange.url))).toBe(true);
    expect(bodiesOf(outcome).map((body) => body["id"] ?? body["file"])).toEqual(["1334657047", "1334657169", "1334657442", STAMP]);
    expect(bodiesOf(outcome).at(-1)).toEqual({ file: STAMP, lines: 5, parsed: 5, reported: 3, near: 3 });
  });

  it("gives only the head for a watch with no place near an event, or with no position", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    for (const watch of [{ places: [place("oslo", [10.75, 59.91], 50)] }, { places: [place("no-position")] }, { places: [] }]) {
      const outcome = await fetchWith(routes, watch).fetch();
      expect(outcome.ok && outcome.complete).toBe(true);
      expect(bodiesOf(outcome)).toEqual([{ file: STAMP, lines: 5, parsed: 5, reported: 3, near: 0 }]);
    }
  });

  it("gives the head again when no new file is there, and reads each new file after it", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    const { fetch, sent, move } = fetchWith(routes);
    const first = await fetch();
    move(10 * MIN);
    const again = await fetch();
    expect(pathsOf(sent).slice(2)).toEqual([LAST_UPDATE_PATH]);
    expect(again.ok ? again.observations.map((observation) => observation.id) : []).toEqual(first.ok ? first.observations.slice(-1).map((observation) => observation.id) : ["x"]);
    publish(routes, stampAfter(15));
    publish(routes, stampAfter(30));
    move(20 * MIN);
    const next = await fetch();
    expect(pathsOf(sent).slice(3)).toEqual([LAST_UPDATE_PATH, eventFilePath(stampAfter(15)), eventFilePath(stampAfter(30))]);
    expect(next.ok && next.complete).toBe(true);
    expect(bodiesOf(next).filter((body) => body["id"] !== undefined)).toHaveLength(6);
    expect(bodiesOf(next).at(-1)?.["file"]).toBe(stampAfter(30));
  });

  it("is not complete after a gap of more than 4 files", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    const { fetch, sent, move } = fetchWith(routes);
    await fetch();
    for (let minutes = 15; minutes <= 120; minutes += 15) publish(routes, stampAfter(minutes));
    move(120 * MIN);
    const outcome = await fetch();
    expect(outcome.ok && !outcome.complete).toBe(true);
    expect(pathsOf(sent).slice(2)).toEqual([LAST_UPDATE_PATH, ...[75, 90, 105, 120].map((minutes) => eventFilePath(stampAfter(minutes)))]);
  });

  it("passes a missing older file, and reads a missing newest file at the next fetch", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    const { fetch, sent, move } = fetchWith(routes);
    await fetch();
    publish(routes, stampAfter(30));
    routes.delete(eventFilePath(stampAfter(30)));
    move(30 * MIN);
    const early = await fetch();
    // The older file of +15 is not there: it is lost. The newest file of +30 is not there yet: the head stays.
    expect(early.ok && !early.complete).toBe(true);
    expect(bodiesOf(early).map((body) => body["file"])).toEqual([STAMP]);
    publish(routes, stampAfter(30));
    move(5 * MIN);
    const late = await fetch();
    expect(pathsOf(sent).slice(-2)).toEqual([LAST_UPDATE_PATH, eventFilePath(stampAfter(30))]);
    expect(late.ok && late.complete).toBe(true);
    expect(bodiesOf(late).at(-1)?.["file"]).toBe(stampAfter(30));
  });

  it("gives the same last head after a start as a copy that runs, while GDELT does not have its newest files (AL-166)", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    const { fetch, move, start, cursor } = fetchWith(routes);
    const first = await fetch();
    // GDELT names four new files one after the other, and has none of them.
    for (const minutes of [15, 30, 45, 60]) {
      publish(routes, stampAfter(minutes));
      routes.delete(eventFilePath(stampAfter(minutes)));
    }
    move(60 * MIN);
    const running = await fetch();
    start();
    const started = await fetch();
    const heads = (outcome: FetchOutcome): readonly unknown[] => bodiesOf(outcome).map((body) => body["file"]);
    expect(heads(running)).toEqual([STAMP]);
    expect(started).toEqual(running);
    expect(started.ok && !started.complete && started.observations.at(-1)?.id).toBe(first.ok ? first.observations.at(-1)?.id : "x");
    expect(readCursor(cursor()).head?.stamp).toBe(STAMP);
    // When GDELT has the newest file again, the copy after the start reads it.
    publish(routes, stampAfter(60));
    move(MIN);
    const back = await fetch();
    expect(back.ok && back.complete).toBe(true);
    expect(heads(back).at(-1)).toBe(stampAfter(60));
  });

  it("gives a server failure, not a refusal, when the first newest file is missing (AL-166)", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    routes.delete(eventFilePath(STAMP));
    const outcome = await fetchWith(routes).fetch();
    expect(outcome.ok ? undefined : outcome.failure).toEqual({ kind: "server", message: `lastupdate.txt names the file, but GDELT does not have it (404): ${BASE}${eventFilePath(STAMP)}` });
  });

  it("reads the state of its own cursor, and leaves out each value that is not valid", () => {
    const head = { stamp: STAMP, body: headBody(STAMP, { lines: 5, parsed: 5, reported: 3, bodies: [] }) };
    expect(readCursor(cursorOf(stampAfter(15), head))).toEqual({ stamp: stampAfter(15), head });
    expect(readCursor(undefined)).toEqual({});
    expect(readCursor({ stamp: "soon", head: "{}" })).toEqual({});
    expect(readCursor({ head: head.body })).toEqual({ head });
  });

  it("fails when the first newest file is missing, has a wrong digest, or lastupdate.txt names no file", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    routes.delete(eventFilePath(STAMP));
    expect((await fetchWith(routes).fetch()).ok).toBe(false);
    const archive = archiveOf(STAMP);
    routes.set(eventFilePath(STAMP), bytes(archive));
    routes.set(LAST_UPDATE_PATH, text(lastUpdateOf(STAMP, archive, "0".repeat(32))));
    const digest = await fetchWith(routes).fetch();
    expect(digest.ok ? "" : digest.failure.message).toMatch(/MD5/);
    routes.set(LAST_UPDATE_PATH, text("moved"));
    const named = await fetchWith(routes).fetch();
    expect(named.ok ? "" : named.failure.message).toMatch(/names no event file/);
  });
});

describe("checkCanary and the head", () => {
  it("passes when the newest file is at most one hour old, and fails after", async () => {
    const routes = new Map<string, Reply>();
    publish(routes, STAMP);
    const { fetch, move } = fetchWith(routes);
    const outcome = await fetch();
    expect(checkCanary(outcome.ok ? outcome.observations : []).pass).toBe(true);
    move(60 * MIN);
    const old = await fetch();
    const result = checkCanary(old.ok ? old.observations : []);
    expect(result).toMatchObject({ pass: false, late: true });
    expect(result.reason).toMatch(/limit is 60 minutes/);
    expect(checkCanary([]).pass).toBe(false);
  });

  it("maps a head to no report and no problem", () => {
    const body = headBody(STAMP, { lines: 5, parsed: 5, reported: 0, bodies: [] });
    const observation = { id: "o", source: "gdelt", fetched: START, contentType: "application/json", body, transport: { latency: 0 } };
    expect(mapObservation(observation as Parameters<typeof mapObservation>[0])).toEqual({ reports: [], problems: [] });
  });
});
