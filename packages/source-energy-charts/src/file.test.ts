import { type FetchOutcome, type Instant, type PlaceId, type Watch } from "@mark1russell7/alerts";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { checkCanary, NEWEST_MAX_AGE_MS } from "./check.ts";
import { createEnergyChartsFetch, cursorOf } from "./fetch.ts";
import { filePath, readFile } from "./file.ts";
import { ENERGY_CHARTS_FILE_LICENSE, ENERGY_CHARTS_LICENSE, mapObservation, minuteText, SOURCE_ID } from "./map.ts";

const API = "https://api.energy-charts.test";
const WEB = "https://www.energy-charts.test";
const NOW = Date.parse("2027-01-01T12:43:38Z");
const WATCH: Watch = { places: [{ id: "a" as PlaceId, codes: [{ system: "iso3166", code: "PT" }], at: [-9.14, 38.72], bufferKm: 0 }] };

/** This function gives a file with the form of a real file (`fixtures/README.md`) and made values: 50 Hz, and 49.9 Hz at second 30. */
function fileOf(from: Instant, until: Instant, change: Readonly<Record<string, unknown>> = {}): string {
  const times: number[] = [];
  for (let at = from; at <= until; at += 1000) times.push(at);
  const data = times.map((at) => ((at / 1000) % 60 === 30 ? 49.9 : 50));
  return JSON.stringify([{ name: [{ en: "Frequency (Zinkmattenstraße, 400 V)", de: "Frequenz" }], data, xAxisValues: times, format: "Highcharts", xAxisFormat: "unixTime", timeZone: "UTC", datasource: "Fraunhofer ISE", ...change }]);
}
const at = (time: string): Instant => Date.parse(`2027-01-01T${time}Z`);
/** The file at `NOW`: its seconds start at 12:15:00 and end at 12:42:54. */
const FILE = fileOf(at("12:15:00"), at("12:42:54"));

const reply = (status: number, body: string, headers: Readonly<Record<string, string>> = { "content-type": "application/json" }): Reply => ({ status, statusText: String(status), headers, body });
const GATEWAY = reply(504, "<html><body><h1>504 Gateway Time-out</h1></body></html>", { "content-type": "text/html" });

/** This function makes a fetch whose transport gives each server its own replies in turn, and then the last one again. */
function fetchOf(api: readonly (Reply | Error)[], web: readonly (Reply | Error)[]) {
  const sent: Exchange[] = [];
  const counts = { api: 0, web: 0 };
  const transport: Transport = async (exchange) => {
    sent.push(exchange);
    const [name, replies] = new URL(exchange.url).origin === API ? (["api", api] as const) : (["web", web] as const);
    const next = replies[Math.min(counts[name]++, replies.length - 1)];
    if (next === undefined || next instanceof Error) throw next ?? new Error("no reply");
    return next;
  };
  let time = NOW;
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  const fetch = createEnergyChartsFetch({ pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport, userAgent: "alerts-tests", baseUrl: API, fileBaseUrl: WEB, minIntervalMs: 0, timeoutMs: 1000 });
  return { fetch, sent, move: (ms: number) => void (time += ms) };
}
const observationsOf = (outcome: FetchOutcome) => (outcome.ok ? outcome.observations : []);
const minutesOf = (outcome: FetchOutcome) => observationsOf(outcome).map((observation) => (JSON.parse(observation.body) as { minute: string }).minute.slice(11, 16));

describe("filePath", () => {
  it("names the file of the hour that ends after the time, with the day of that hour", () => {
    expect(filePath(at("12:29:59"))).toBe("/charts/frequency/data/de/day_2027_01_01_12.json");
    expect(filePath(at("12:30:00"))).toBe("/charts/frequency/data/de/day_2027_01_01_13.json");
    expect(filePath(at("23:45:00"))).toBe("/charts/frequency/data/de/day_2027_01_02_00.json");
  });
});

describe("readFile", () => {
  it("gives each complete minute, and no minute after the last value", () => {
    const read = readFile(FILE);
    const minutes = read.ok ? read.value.map(([start]) => minuteText(start).slice(11, 16)) : [];
    expect([minutes.length, minutes[0], minutes.at(-1)]).toEqual([27, "12:15", "12:41"]);
    // A file with its full length has `null` for each second that has no value yet.
    const times = Array.from({ length: 180 }, (_, second) => at("12:15:00") + second * 1000);
    const padded = readFile(fileOf(0, 0, { xAxisValues: times, data: times.map((_, second) => (second < 120 ? 50 : null)) }));
    expect(padded.ok && padded.value.map(([start]) => start)).toEqual([at("12:15:00"), at("12:16:00")]);
  });

  it("gives no minute for a gap in the middle of the file, and keeps a minute with some values", () => {
    const times = Array.from({ length: 240 }, (_, second) => at("12:15:00") + second * 1000);
    const gap = readFile(fileOf(0, 0, { xAxisValues: times, data: times.map((_, second) => (second >= 60 && second < 150 ? null : 50)) }));
    expect(gap.ok && gap.value.map(([start]) => start)).toEqual([at("12:15:00"), at("12:17:00"), at("12:18:00")]);
  });

  it("refuses a body of a different form", () => {
    const changes = [{ name: [{ en: "Voltage" }] }, { name: "Frequency" }, { xAxisFormat: "text" }, { timeZone: "CET" }, { xAxisValues: [0] }, { data: "50" }, { data: ["50"], xAxisValues: [0] }, { data: [50], xAxisValues: [500] }, { data: [50], xAxisValues: ["0"] }];
    for (const change of changes) expect(readFile(fileOf(at("12:15:00"), at("12:16:00"), change)), JSON.stringify(change)).toMatchObject({ ok: false, kind: "server" });
    expect(readFile("{}")).toMatchObject({ ok: false, kind: "server" });
    expect(readFile(FILE.slice(0, -5))).toMatchObject({ ok: false, kind: "network" });
  });
});

describe("the cover of an outage of the API", () => {
  it("reads the minutes of the query from the hourly file, with the terms of the file", async () => {
    for (const failure of [GATEWAY, reply(503, ""), reply(429, ""), new TypeError("fetch failed")]) {
      const { fetch, sent } = fetchOf([failure], [reply(200, FILE)]);
      const outcome = await fetch({ watch: WATCH });
      expect(sent.map(({ url }) => new URL(url).origin)).toEqual([API, WEB]);
      expect(sent[1]?.url).toBe(`${WEB}/charts/frequency/data/de/day_2027_01_01_13.json`);
      expect(outcome).toMatchObject({ ok: true, complete: true, cursor: { missing: "2027-01-01T12:42:00Z" } });
      expect(minutesOf(outcome)).toEqual(["12:33", "12:34", "12:35", "12:36", "12:37", "12:38", "12:39", "12:40", "12:41"]);
      const first = observationsOf(outcome)[0]!;
      expect(first).toMatchObject({ source: SOURCE_ID, transport: { url: sent[1]?.url, status: 200 } });
      expect(JSON.parse(first.body)).toMatchObject({ license: ENERGY_CHARTS_FILE_LICENSE, region: "DE-Freiburg" });
      const { readings, problems } = mapObservation(first);
      expect(problems).toEqual([]);
      expect(readings?.map(({ measure, value }) => [measure, value])).toEqual([["frequency-min", 49.9], ["frequency-max", 50]]);
    }
  });

  it("does not read the file when the API answers, or when its answer tells of a change of the API", async () => {
    const answer = { endpoint: "frequency", unit: "Hz", timezone: "UTC", license: ENERGY_CHARTS_LICENSE, available_from: minuteText(at("12:33:00")), available_until: minuteText(at("12:42:00")), data: [] };
    for (const [api, ok] of [[reply(200, JSON.stringify(answer)), true], [reply(200, "<html>A new page</html>"), false], [reply(400, "no such region"), false], [reply(403, ""), false]] as const) {
      const { fetch, sent } = fetchOf([api], [reply(200, FILE)]);
      expect((await fetch({ watch: WATCH })).ok).toBe(ok);
      expect(sent).toHaveLength(1);
    }
  });

  it("gives the minutes again after a 304, and keeps an older missing minute for the API", async () => {
    const { fetch, sent, move } = fetchOf([new TypeError("fetch failed")], [reply(200, FILE, { "content-type": "application/json", etag: '"a"' }), reply(304, "", { etag: '"a"' })]);
    const cursor = cursorOf(at("10:00:00"));
    const first = await fetch({ watch: WATCH, cursor });
    // The file starts at 12:15, so the API must still give the minutes from 10:00.
    expect(first.ok && first.cursor).toEqual(cursor);
    expect(minutesOf(first)[0]).toBe("12:15");
    move(120_000);
    const second = await fetch({ watch: WATCH, cursor });
    expect(sent.at(-1)?.headers["if-none-match"]).toBe('"a"');
    expect(observationsOf(second).map(({ id }) => id)).toEqual(observationsOf(first).map(({ id }) => id));
  });

  it("tells of both servers when both fail, with the kind of the failure of the API", async () => {
    const { fetch } = fetchOf([GATEWAY], [reply(404, "")]);
    const outcome = await fetch({ watch: WATCH });
    expect(outcome).toMatchObject({ ok: false, failure: { kind: "server" } });
    const message = outcome.ok ? "" : outcome.failure.message;
    expect(message).toContain("504");
    expect(message).toMatch(/The hourly file also failed: .*404/);
    // A file that the server wrote last at 12:16 has no minute of the query, which starts at 12:33.
    const old = await fetchOf([GATEWAY], [reply(200, fileOf(at("11:15:00"), at("12:16:54")))]).fetch({ watch: WATCH });
    expect(old).toMatchObject({ ok: false, failure: { kind: "server", message: expect.stringContaining("The hourly file also failed: it has no complete minute from 2027-01-01T12:33:00Z") as string } });
  });

  it("passes the canary with the age limit of the API, because the server writes the file each minute", async () => {
    const observations = observationsOf(await fetchOf([GATEWAY], [reply(200, FILE)]).fetch({ watch: WATCH }));
    const newest = at("12:41:00");
    const aged = (age: number) => checkCanary(observations.map((observation) => ({ ...observation, fetched: newest + age })));
    expect(checkCanary(observations)).toMatchObject({ pass: true });
    expect(aged(NEWEST_MAX_AGE_MS + 1).reason).toContain("in the hourly file, because the API did not answer");
    expect(aged(NEWEST_MAX_AGE_MS)).toMatchObject({ pass: true, limit: NEWEST_MAX_AGE_MS });
    expect(aged(NEWEST_MAX_AGE_MS + 1)).toMatchObject({ pass: false, late: true });
  });
});
