import { readFileSync } from "node:fs";
import { observationId, type FetchOutcome, type PlaceId, type Watch } from "@mark1russell7/alerts";
import fc from "fast-check";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { checkCanary } from "./check.ts";
import { createEnergyChartsFetch, cursorOf, isEmptyWindow, MAX_SPAN_MINUTES, NO_CONTENT_BODY, oldestMissing, queryPath, queryStart, readAnswer, readCursor, WINDOW_MINUTES } from "./fetch.ts";
import { ENERGY_CHARTS_LICENSE, mapObservation, minuteBody, minuteText, SECONDS, SOURCE_ID } from "./map.ts";

/** The real bytes of an answer (`fixtures/README.md`). */
const LIVE = readFileSync(new URL("../fixtures/frequency-20261118T0313Z.json", import.meta.url), "utf8");
const LIVE_AT = Date.parse("2026-11-18T03:13:30Z");
/** The body of the 404 of an empty window (`fixtures/README.md`). */
const NO_CONTENT = readFileSync(new URL("../fixtures/no-content-404.txt", import.meta.url), "utf8");

/** A place of the tests. The query holds only the region of the meter and times, so the fetch reads no code and no position of a place. */
const WATCH: Watch = { places: [{ id: "a" as PlaceId, codes: [{ system: "iso3166", code: "PT" }], at: [-9.14, 38.72], bufferKm: 0 }] };

const BASE = "https://api.energy-charts.test";
const SERIES = `${BASE}/v2/frequency?region=DE-Freiburg`;

const json = (body: string, status = 200): Reply => ({ status, statusText: status === 200 ? "OK" : "Error", headers: { "content-type": "application/json" }, body });

interface Answer {
  available_from: string;
  available_until: string;
  data: { timestamp: unknown; values: unknown }[];
  [field: string]: unknown;
}
const live = (): Answer => JSON.parse(LIVE) as Answer;

/** This function makes a fetch at the time `start`, whose transport gives the replies in turn, and then the last reply again. */
const fetchWith = (replies: readonly Reply[], start: number) => {
  const sent: Exchange[] = [];
  let index = 0;
  const transport: Transport = async (exchange) => {
    sent.push(exchange);
    const reply = replies[Math.min(index++, replies.length - 1)];
    if (reply === undefined) throw new Error("no reply");
    return reply;
  };
  let time = start;
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  const fetch = createEnergyChartsFetch({ pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport, userAgent: "alerts-tests", baseUrl: `${BASE}/`, minIntervalMs: 0, timeoutMs: 1000 });
  return { fetch, sent };
};
const observationsOf = (outcome: FetchOutcome) => (outcome.ok ? outcome.observations : []);
const minutesOf = (outcome: FetchOutcome) => observationsOf(outcome).map((observation) => (JSON.parse(observation.body) as { minute: unknown }).minute);

describe("queryPath", () => {
  it("asks for the 10 whole minutes before the current minute and the current minute, with the region and times only", () => {
    expect(queryPath(LIVE_AT)).toBe(`/v2/frequency?region=DE-Freiburg&start=${String(Date.parse("2026-11-18T03:03:00Z") / 1000)}&end=${String(Date.parse("2026-11-18T03:13:30Z") / 1000)}`);
    expect(queryPath(Date.parse("2026-11-18T03:14:00.999Z"))).toBe(`/v2/frequency?region=DE-Freiburg&start=${String(Date.parse("2026-11-18T03:04:00Z") / 1000)}&end=${String(Date.parse("2026-11-18T03:14:00Z") / 1000)}`);
  });
});

describe("createEnergyChartsFetch", () => {
  it("asks for the query of the time with no place, and gives each complete minute of a real answer as one observation", async () => {
    const { fetch, sent } = fetchWith([json(LIVE)], LIVE_AT);
    const outcome = await fetch({ watch: WATCH });
    expect(sent.map((exchange) => exchange.url)).toEqual([`${BASE}${queryPath(LIVE_AT)}`]);
    expect(sent[0]?.headers).toMatchObject({ "user-agent": "alerts-tests", accept: "application/json" });
    expect(sent[0]?.headers["if-none-match"]).toBeUndefined();
    expect(outcome).toMatchObject({ ok: true, complete: true });
    expect(outcome.ok && outcome.asOf).toBeUndefined();
    // The answer starts at 03:07:29 and ends at 03:11:51. Thus the minutes 03:07 and 03:11 are parts of minutes.
    // The query starts at 03:03, so the minutes 03:03 to 03:07 are missing, and the cursor keeps the oldest.
    expect(outcome.ok && outcome.cursor).toEqual({ missing: "2026-11-18T03:03:00Z" });
    expect(minutesOf(outcome)).toEqual(["2026-11-18T03:08:00Z", "2026-11-18T03:09:00Z", "2026-11-18T03:10:00Z"]);
    const observations = observationsOf(outcome);
    expect(observations[0]).toMatchObject({
      id: observationId({ source: SOURCE_ID, contentType: "application/json", url: SERIES, body: observations[0]!.body }),
      source: SOURCE_ID,
      fetched: LIVE_AT,
      contentType: "application/json",
      transport: { url: `${BASE}${queryPath(LIVE_AT)}`, status: 200 },
    });
    const readings = observations.flatMap((observation) => mapObservation(observation).readings ?? []);
    expect(readings.map((reading) => [minuteText(reading.at), reading.measure, reading.value])).toEqual([
      ["2026-11-18T03:08:00Z", "frequency-min", 49.9928],
      ["2026-11-18T03:08:00Z", "frequency-max", 50.0185],
      ["2026-11-18T03:09:00Z", "frequency-min", 49.9922],
      ["2026-11-18T03:09:00Z", "frequency-max", 50.0087],
      ["2026-11-18T03:10:00Z", "frequency-min", 49.9941],
      ["2026-11-18T03:10:00Z", "frequency-max", 50.0103],
    ]);
    expect(checkCanary(observations).pass).toBe(true);
  });

  it("gives one minute one id in two answers, so the runtime keeps it one time", async () => {
    const later = live();
    later.available_until = "2026-11-18T03:12:00+00:00";
    const first = observationsOf(await fetchWith([json(LIVE)], LIVE_AT).fetch({ watch: WATCH }));
    const second = observationsOf(await fetchWith([json(JSON.stringify(later))], LIVE_AT + 60_000).fetch({ watch: WATCH }));
    expect(second.map((observation) => observation.id).slice(0, 3)).toEqual(first.map((observation) => observation.id));
    // The second answer ends at the last second of 03:11. Thus 03:11 is complete, with its 8 missing seconds as null.
    expect(second).toHaveLength(4);
    const last = JSON.parse(second[3]!.body) as { minute: string; frequency: (number | null)[] };
    expect(last.minute).toBe("2026-11-18T03:11:00Z");
    expect(last.frequency.filter((value) => value === null)).toHaveLength(8);
  });

  it("keeps the order of the fields and puts each second at its index", () => {
    const answer = {
      endpoint: "frequency",
      unit: "Hz",
      timezone: "UTC",
      license: ENERGY_CHARTS_LICENSE,
      available_from: "2026-11-18T03:08:00+00:00",
      available_until: "2026-11-18T03:08:59+00:00",
      data: [
        { timestamp: "2026-11-18T03:08:59+00:00", values: { frequency: 50.01 } },
        { timestamp: "2026-11-18T03:08:00+00:00", values: { frequency: 49.99 } },
        { timestamp: "2026-11-18T03:08:30+00:00", values: { frequency: null } },
      ],
    };
    const read = readAnswer(json(JSON.stringify(answer)), "u", SERIES, LIVE_AT, 1);
    const values = Array.from({ length: SECONDS }, (): number | null => null);
    values[0] = 49.99;
    values[59] = 50.01;
    expect(read?.observations.map((observation) => observation.body)).toEqual([minuteBody(Date.parse("2026-11-18T03:08:00Z"), values)]);
    expect(read?.complete).toBe(true);
  });

  it("gives each row that is not valid as one observation, and the answer is not complete", async () => {
    const answer = live();
    answer.data.push({ timestamp: "2026-11-18T03:09:00.500+00:00", values: { frequency: 50 } }, { timestamp: "soon", values: { frequency: 50 } }, { timestamp: "2026-11-18T03:09:01+00:00", values: { frequency: "50" } });
    const outcome = await fetchWith([json(JSON.stringify(answer))], LIVE_AT).fetch({ watch: WATCH });
    expect(outcome).toMatchObject({ ok: true, complete: false });
    const observations = observationsOf(outcome);
    expect(observations).toHaveLength(6);
    for (const observation of observations.slice(3)) expect(mapObservation(observation).problems.some((problem) => problem.fatal)).toBe(true);
  });

  it("gives an answer that is not the frequency series with its license as one observation of the whole body, and the map tells of the change", async () => {
    const changes: readonly Partial<Answer>[] = [{ endpoint: "load" }, { unit: "mHz" }, { timezone: "Europe/Berlin" }, { license: "CC BY-SA 4.0" }, { data: undefined as never }, { available_from: "soon" }, { available_until: undefined as never }];
    for (const change of changes) {
      const body = JSON.stringify({ ...live(), ...change });
      const outcome = await fetchWith([json(body)], LIVE_AT).fetch({ watch: WATCH });
      expect(outcome).toMatchObject({ ok: true, complete: false });
      expect(observationsOf(outcome).map((observation) => observation.body)).toEqual([body]);
      expect(mapObservation(observationsOf(outcome)[0]!).problems).toMatchObject([{ path: "", fatal: true }]);
    }
  });

  it("fails for a body that does not parse, and for a failure of the server", async () => {
    const cut = await fetchWith([json(LIVE.slice(0, 4000))], LIVE_AT).fetch({ watch: WATCH });
    // The transport gives the same cut body to the read of the hourly file, so the failure tells of both servers.
    const message = `truncated or malformed body: ${BASE}${queryPath(LIVE_AT)}. The hourly file also failed: `;
    expect(cut).toMatchObject({ ok: false, failure: { kind: "network", message: expect.stringContaining(message) as string } });
    const down = await fetchWith([json("{}", 503)], LIVE_AT).fetch({ watch: WATCH });
    expect(down).toMatchObject({ ok: false, failure: { kind: "server" } });
  });

  it("gives the 404 of an empty window as a passed fetch with no observation, and the canary finds old data (AL-269)", async () => {
    const empty = await fetchWith([{ ...json(NO_CONTENT), status: 404, statusText: "Not Found" }], LIVE_AT).fetch({ watch: WATCH });
    expect(NO_CONTENT).toBe(NO_CONTENT_BODY);
    expect(empty).toEqual({ ok: true, observations: [], complete: true, cursor: { missing: "2026-11-18T03:03:00Z" } });
    expect(checkCanary(observationsOf(empty))).toMatchObject({ pass: false, late: true });
    // Each other 404 is a refusal.
    const gone = await fetchWith([{ ...json("Not Found"), status: 404, statusText: "Not Found" }], LIVE_AT).fetch({ watch: WATCH });
    expect(gone).toMatchObject({ ok: false, failure: { kind: "refused" } });
    expect(isEmptyWindow({ ...json(`${NO_CONTENT}\n`), status: 404 })).toBe(true);
    expect(isEmptyWindow({ ...json(NO_CONTENT), status: 200 })).toBe(false);
    expect(isEmptyWindow(undefined)).toBe(false);
  });

  it("gives at most one observation for each minute, with no minute outside the answer, for each set of rows", () => {
    const second = fc.integer({ min: 0, max: 10 * SECONDS - 1 });
    const row = fc.record({ at: second, value: fc.oneof(fc.constant(null), fc.double({ min: 49, max: 51, noNaN: true })) });
    const start = Date.parse("2026-11-18T03:00:00Z");
    fc.assert(
      fc.property(fc.array(row, { maxLength: 200 }), second, second, (rows, a, b) => {
        const [from, until] = [start + Math.min(a, b) * 1000, start + Math.max(a, b) * 1000];
        const data = rows.map(({ at, value }) => ({ timestamp: new Date(start + at * 1000).toISOString(), values: { frequency: value } }));
        const answer = { ...live(), available_from: new Date(from).toISOString(), available_until: new Date(until).toISOString(), data };
        const read = readAnswer(json(JSON.stringify(answer)), "u", SERIES, LIVE_AT, 1);
        const minutes = (read?.observations ?? []).map((observation) => (JSON.parse(observation.body) as { minute: string }).minute);
        expect(read?.complete).toBe(true);
        expect(new Set(minutes).size).toBe(minutes.length);
        for (const minute of minutes) {
          const time = Date.parse(minute);
          expect(time >= from && time + 59_000 <= until).toBe(true);
          expect(rows.some(({ at }) => Math.floor(at / SECONDS) * 60_000 + start === time)).toBe(true);
        }
      }),
    );
  });
});

describe("the event of 2025-04-28", () => {
  /** The real bytes of the answer for the minutes of the event (`fixtures/README.md`). */
  const EVENT = readFileSync(new URL("../fixtures/frequency-20250428T1028Z.json", import.meta.url), "utf8");
  const AT = Date.parse("2025-04-28T10:38:30Z");

  it("gives the drop of the frequency at 10:33 UTC as the lowest value of that minute", async () => {
    const outcome = await fetchWith([json(EVENT)], AT).fetch({ watch: WATCH });
    expect(outcome).toMatchObject({ ok: true, complete: true });
    // The answer ends at 10:38:00, so the minute of 10:38 is a part of a minute.
    expect(minutesOf(outcome)).toHaveLength(10);
    const lowest = observationsOf(outcome).flatMap((observation) => (mapObservation(observation).readings ?? []).filter((reading) => reading.measure === "frequency-min"));
    expect(lowest.map((reading) => [minuteText(reading.at), reading.value])).toEqual([
      ["2025-04-28T10:28:00Z", 49.9953],
      ["2025-04-28T10:29:00Z", 50.0021],
      ["2025-04-28T10:30:00Z", 49.9726],
      ["2025-04-28T10:31:00Z", 49.9656],
      ["2025-04-28T10:32:00Z", 49.9753],
      ["2025-04-28T10:33:00Z", 49.844],
      ["2025-04-28T10:34:00Z", 49.8499],
      ["2025-04-28T10:35:00Z", 49.8815],
      ["2025-04-28T10:36:00Z", 49.9139],
      ["2025-04-28T10:37:00Z", 49.9397],
    ]);
    expect(checkCanary(observationsOf(outcome)).pass).toBe(true);
  });
});

describe("the cursor of the oldest missing minute (AL-270)", () => {
  const MINUTE = 60_000;
  const at = (text: string) => Date.parse(text);

  it("starts the query at the window, at an older missing minute, and never before the longest span", () => {
    const now = at("2026-12-01T21:30:30Z");
    const window = at("2026-12-01T21:20:00Z");
    expect(WINDOW_MINUTES).toBe(10);
    expect(queryStart(now)).toBe(window);
    expect(queryStart(now, at("2026-12-01T21:27:00Z"))).toBe(window);
    expect(queryStart(now, at("2026-12-01T20:01:00Z"))).toBe(at("2026-12-01T20:01:00Z"));
    expect(queryStart(now, at("2026-11-30T09:00:00Z"))).toBe(at("2026-12-01T21:30:00Z") - MAX_SPAN_MINUTES * MINUTE);
    expect(queryPath(now, at("2026-12-01T20:01:00Z"))).toBe(`/v2/frequency?region=DE-Freiburg&start=${String(at("2026-12-01T20:01:00Z") / 1000)}&end=${String(Math.floor(now / 1000))}`);
  });

  it("writes and reads the minute of a cursor, and reads no value that is not the start of a minute", () => {
    expect(readCursor(cursorOf(at("2026-12-01T20:01:00Z")))).toBe(at("2026-12-01T20:01:00Z"));
    for (const missing of ["2026-12-01T20:01:30Z", "soon", ""]) expect(readCursor({ missing })).toBeUndefined();
    expect(readCursor({})).toBeUndefined();
    expect(readCursor(undefined)).toBeUndefined();
  });

  it("gives the first minute with no complete minute, or the minute after the newest", () => {
    const start = at("2026-12-01T20:00:00Z");
    const minutes = (...offsets: number[]) => offsets.map((offset) => start + offset * MINUTE);
    expect(oldestMissing(start, minutes(0, 1, 2))).toBe(start + 3 * MINUTE);
    expect(oldestMissing(start, minutes(0, 1, 57, 58))).toBe(start + 2 * MINUTE);
    expect(oldestMissing(start, minutes(3, 4))).toBe(start);
    expect(oldestMissing(start, [])).toBe(start);
  });

  it("asks again from the missing minute, and gets a gap that fills 56 minutes late", async () => {
    // At 21:00 the meter gives the minutes after 20:57, but the minutes 20:01 to 20:56 are missing (2026-12-01).
    const answer = (from: string, until: string): string => {
      const data: { timestamp: string; values: { frequency: number } }[] = [];
      for (let time = at(from); time <= at(until); time += 1000) data.push({ timestamp: new Date(time).toISOString(), values: { frequency: 50 } });
      return JSON.stringify({ ...live(), available_from: from, available_until: until, data });
    };
    const before = await fetchWith([json(answer("2026-12-01T20:57:00Z", "2026-12-01T20:59:59Z"))], at("2026-12-01T21:00:10Z")).fetch({ watch: WATCH, cursor: cursorOf(at("2026-12-01T20:01:00Z")) });
    expect(minutesOf(before)).toEqual(["2026-12-01T20:57:00Z", "2026-12-01T20:58:00Z", "2026-12-01T20:59:00Z"]);
    expect(before.ok && before.cursor).toEqual({ missing: "2026-12-01T20:01:00Z" });
    // At 21:40 the gap has filled. The query starts at 20:01, 99 minutes before, and the cursor moves past the newest minute.
    const now = at("2026-12-01T21:40:10Z");
    const { fetch, sent } = fetchWith([json(answer("2026-12-01T20:01:00Z", "2026-12-01T21:38:59Z"))], now);
    const after = await fetch({ watch: WATCH, ...(before.ok && before.cursor !== undefined ? { cursor: before.cursor } : {}) });
    expect(sent[0]?.url).toBe(`${BASE}${queryPath(now, at("2026-12-01T20:01:00Z"))}`);
    expect(minutesOf(after)).toHaveLength(98);
    expect(minutesOf(after)[0]).toBe("2026-12-01T20:01:00Z");
    expect(after.ok && after.cursor).toEqual({ missing: "2026-12-01T21:39:00Z" });
  });

  it("keeps the cursor of an answer that is not the frequency series, and moves the cursor of an empty window to the start of its query", async () => {
    const changed = await fetchWith([json(JSON.stringify({ ...live(), endpoint: "load" }))], LIVE_AT).fetch({ watch: WATCH, cursor: cursorOf(at("2026-11-18T02:00:00Z")) });
    expect(changed.ok && changed.cursor).toBeUndefined();
    const old = cursorOf(LIVE_AT - (MAX_SPAN_MINUTES + 60) * MINUTE - 30_000);
    const empty = await fetchWith([{ ...json(NO_CONTENT), status: 404, statusText: "Not Found" }], LIVE_AT).fetch({ watch: WATCH, cursor: old });
    expect(empty.ok && empty.cursor).toEqual(cursorOf(at("2026-11-18T03:13:00Z") - MAX_SPAN_MINUTES * MINUTE));
  });
});
