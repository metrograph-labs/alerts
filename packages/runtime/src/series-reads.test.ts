import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_BASELINE, indicatorBreadth, type BaselinePolicy, type IndicatorArea, type IndicatorBreadth, type IndicatorSurprise, type WatchedPlace, type MeasureDeclaration, type ObservationId, type Reading, type SourceDescriptor, type SourceId } from "@mark1russell7/alerts";
import { random, seedsFrom, type Random } from "@mark1russell7/rigor-generators";
import { afterEach, describe, expect, it } from "vitest";
import { openReadingStore, READINGS_FILE, type FileReadingStore, type ReadingStore } from "./readings.ts";
import { indicatorMemo, readSignals, seriesReads, type SeriesReadOptions } from "./series-reads.ts";

const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4, 5, 6, 7, 8]);
const T0 = Date.UTC(2026, 3, 1, 18, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SOURCE_ID = "test-indicators" as SourceId;

// One measure of each baseline. The measure `level` is stale 10 minutes after its latest reading.
const LEVEL: MeasureDeclaration = { id: "level", dimension: "river-levels", title: "River level", unit: "m", area: "point", moves: "rise", baseline: "none", cadence: 5 * MINUTE };
const LOAD: MeasureDeclaration = { id: "load", dimension: "power-demand", title: "Load", unit: "%", area: "point", moves: "both", baseline: "expected" };
const SLOW: MeasureDeclaration = { id: "slow", dimension: "road-traffic", title: "Slow roads", unit: "%", area: "point", moves: "rise", baseline: "flag", cadence: 10 * MINUTE, delay: 5 * MINUTE };
const SOURCE: SourceDescriptor = {
  id: SOURCE_ID,
  title: "Test indicators",
  origins: ["test"],
  dependsOn: ["provider:test"],
  uses: ["internet", "dns", "power"],
  kinds: [],
  coverage: "global",
  transport: "poll",
  interval: MINUTE,
  slowAfter: 10_000,
  auth: "none",
  measures: [LEVEL, LOAD, SLOW],
};
// A short baseline with no season. Thus a few readings give a read.
const POLICY: BaselinePolicy = { ...DEFAULT_BASELINE, window: 60 * MINUTE, season: "none", slack: 0, samples: 3, staleCadences: 2, staleAfter: 30 * MINUTE };

// Two points in Kansas: Topeka and Wichita.
const NEAR: IndicatorArea = { type: "point", at: [-95.68, 39.05] };
const FAR: IndicatorArea = { type: "point", at: [-97.34, 37.69] };

let folders: string[] = [];
const stores: FileReadingStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  folders = [];
});

function openStore(): FileReadingStore {
  const folder = mkdtempSync(join(tmpdir(), "alerts-series-reads-"));
  folders.push(folder);
  const store = openReadingStore(join(folder, READINGS_FILE));
  stores.push(store);
  return store;
}

const level = (series: string, at: number, value: number, observation: string): Reading => ({
  source: SOURCE_ID,
  measure: LEVEL.id,
  series,
  at,
  value,
  area: NEAR,
  observation: observation as ObservationId,
});

// Six readings of one station, 5 minutes apart, with the latest at `T0`.
const history = (series: string): Reading[] => Array.from({ length: 6 }, (_, step) => level(series, T0 - step * 5 * MINUTE, 1 + step / 10, `${series}-${step}`));

// A seeded reading of a measure of the source, or of the measure `ghost` that no descriptor declares. Some readings
// are later than the time of the read.
function seededReading(r: Random, now: number, made: number): Reading {
  const measure = r.pick(["level", "load", "slow", "ghost"]);
  return {
    source: SOURCE_ID,
    measure,
    series: r.pick(["station-1", "station-2", "station-3"]),
    ...(r.chance(0.2) ? { version: "v2" } : {}),
    at: now + r.int(-90 * MINUTE, 20 * MINUTE),
    value: r.chance(0.1) ? 100 : r.range(0, 10),
    area: r.pick([NEAR, FAR]),
    ...(r.chance(0.2) ? { cadence: 2 * MINUTE } : {}),
    ...(measure === "load" && r.chance(0.7) ? { expected: r.range(0, 10) } : {}),
    ...(measure === "slow" ? { flagged: r.chance(0.3) } : {}),
    observation: `obs-${made}` as ObservationId,
  };
}

// The seeded readings of one fetch for the read of a season: one series and one version. Most readings are near the ends
// of the slot of a whole count of periods before the time of the read. Some readings are fresh, and some are later.
function seasonBatch(r: Random, now: number, policy: BaselinePolicy, made: number): Reading[] {
  const period = policy.season === "week" ? 7 * DAY : DAY;
  const measure = r.pick(["level", "load", "slow", "ghost"]);
  const series = r.pick(["station-1", "station-2"]);
  const version = r.chance(0.2) ? { version: "v2" } : {};
  return Array.from({ length: r.int(1, 12) }, (_, index): Reading => {
    const kind = r.int(0, 9);
    const jitter = r.pick([0, 0, MINUTE]);
    const edge = r.pick([-policy.slack - MINUTE, -policy.slack, 0, policy.slack, policy.slack + MINUTE, r.int(-2 * HOUR, 2 * HOUR)]);
    const at =
      kind <= 2 ? now - jitter
      : kind === 3 ? now + r.int(1, 120) * MINUTE
      : kind <= 7 ? now - r.int(1, Math.floor(policy.window / period)) * period + edge - jitter
      : now - r.int(0, Math.floor(policy.window / (30 * MINUTE))) * 30 * MINUTE;
    return {
      source: SOURCE_ID,
      measure,
      series,
      ...version,
      at,
      value: r.chance(0.1) ? 100 : r.range(0, 10),
      area: r.pick([NEAR, FAR]),
      ...(r.chance(0.2) ? { cadence: 2 * MINUTE } : {}),
      ...(measure === "load" && r.chance(0.7) ? { expected: r.range(0, 10) } : {}),
      ...(measure === "slow" ? { flagged: r.chance(0.3) } : {}),
      observation: `obs-${made + index}` as ObservationId,
    };
  });
}

describe("the reads of the series between the passes", () => {
  it("give the list of a read of each series at each time (seeded)", () => {
    for (const seed of SEEDS) {
      const r = random(`series-reads:${seed}`);
      const store = openStore();
      const options: SeriesReadOptions = { store, sources: [SOURCE], policy: POLICY };
      const reads = seriesReads(options);
      let now = T0;
      let made = 0;
      for (let step = 0; step < 80; step += 1) {
        const action = r.int(0, 9);
        if (action <= 3) {
          const readings = Array.from({ length: r.int(1, 6) }, () => seededReading(r, now, made++));
          store.add(readings);
          reads.note(readings);
        } else if (action <= 6) {
          now += r.int(0, 40 * MINUTE);
        } else if (action <= 8) {
          const before = now - r.int(20 * MINUTE, 120 * MINUTE);
          store.prune(before);
          reads.pruned(before);
        } else {
          now -= r.int(1, 30 * MINUTE);
        }
        if (r.chance(0.7)) expect(reads.signals(now), `seed ${r.seed}, step ${step}`).toEqual(readSignals(options, now));
      }
    }
  });

  it("give the list of a read of each series with a season, two versions and each baseline (seeded, AL-300)", () => {
    for (const seed of SEEDS) {
      const r = random(`series-reads-season:${seed}`);
      // Each seed has one season. A week season needs a window of more than one week. A slack of 4 days joins the slots.
      const season = (["day", "week", "none"] as const)[seed % 3] ?? "none";
      const slack = r.pick([0, 30 * MINUTE, 2 * HOUR, 12 * HOUR, 4 * DAY]);
      const policy: BaselinePolicy = { ...DEFAULT_BASELINE, season, window: (season === "week" ? 15 : 3) * DAY, slack, samples: r.int(1, 2), staleCadences: 2, staleAfter: 6 * HOUR };
      const store = openStore();
      const options: SeriesReadOptions = { store, sources: [SOURCE], policy };
      const reads = seriesReads(options);
      let now = T0;
      let made = 0;
      for (let step = 0; step < 60; step += 1) {
        const action = r.int(0, 9);
        if (action <= 4) {
          const readings = seasonBatch(r, now, policy, made);
          made += readings.length;
          store.add(readings);
          reads.note(readings);
        } else if (action <= 6) {
          // The time moves on a grid of 30 minutes. Thus the slot of a later read can hold the readings of earlier fetches.
          now += r.int(0, 12) * 30 * MINUTE;
        } else if (action <= 7) {
          const before = now - policy.window + r.int(-DAY, DAY);
          store.prune(before);
          reads.pruned(before);
        } else {
          now -= r.int(1, 4) * 30 * MINUTE;
        }
        if (r.chance(0.7)) {
          const signals = reads.signals(now);
          expect(signals, `seed ${r.seed}, step ${step}`).toEqual(readSignals(options, now));
        }
      }
      // A last fetch gives a fresh reading and one value in each of two slots. Thus each seed reads the history of a season.
      const period = season === "week" ? 7 * DAY : DAY;
      const last = [0, 1, 2].map((periods) => level("station-3", now - periods * period, 1 + periods, `last-${periods}`));
      store.add(last);
      reads.note(last);
      const signals = reads.signals(now);
      expect(signals, `seed ${r.seed}, last`).toEqual(readSignals(options, now));
      expect(signals.find((signal) => signal.series === JSON.stringify([SOURCE_ID, LEVEL.id, "station-3"]))?.read.kind, `seed ${r.seed}`).toBe("score");
    }
  });

  it("read only the readings that a read needs, not each reading of the history (AL-300)", () => {
    const store = openStore();
    // 28 days of readings 5 minutes apart: 8,064 readings of one station.
    store.add(Array.from({ length: 28 * 288 }, (_, step) => level("station-1", T0 - step * 5 * MINUTE, 1 + (step % 7) / 10, `station-1-${step}`)));
    let read = 0;
    const counted: ReadingStore = {
      ...store,
      scan: function* (ref, version, from, to, order) {
        for (const reading of store.scan(ref, version, from, to, order)) {
          read += 1;
          yield reading;
        }
      },
    };
    const options: SeriesReadOptions = { store: counted, sources: [SOURCE], policy: DEFAULT_BASELINE };
    const signals = seriesReads(options).signals(T0);
    expect(signals).toEqual(readSignals({ ...options, store }, T0));
    expect(signals.map((signal) => signal.read.kind)).toEqual(["score"]);
    // The week season of the default baseline has 4 slots of 2 h in its window: approximately 100 readings.
    expect(read).toBeLessThan(150);
  });

  it("read from the store only the changed series", () => {
    const store = openStore();
    const seen: string[] = [];
    // Each read of a series starts with the read of its versions.
    const counted: ReadingStore = {
      ...store,
      versions: (ref) => {
        seen.push(ref.series);
        return store.versions(ref);
      },
    };
    store.add([...history("station-1"), ...history("station-2"), level("station-2", T0 - 3 * 60 * MINUTE, 1, "station-2-old")]);
    const reads = seriesReads({ store: counted, sources: [SOURCE], policy: POLICY });
    const kinds = (now: number): string[] => reads.signals(now).map((signal) => signal.read.kind);

    expect(kinds(T0)).toEqual(["score", "score"]);
    expect(seen).toEqual(["station-1", "station-2"]);
    // The stale time of the latest reading is 10 minutes. The reads change only after it.
    expect(kinds(T0 + 10 * MINUTE)).toEqual(["score", "score"]);
    expect(seen).toHaveLength(2);
    expect(kinds(T0 + 10 * MINUTE + 1)).toEqual(["no-read", "no-read"]);
    expect(seen).toHaveLength(4);
    // A new reading changes the read of its series only. A stale read stays stale with no new reading.
    const late = level("station-1", T0 + 11 * MINUTE, 1.2, "station-1-late");
    store.add([late]);
    reads.note([late]);
    expect(kinds(T0 + 12 * MINUTE)).toEqual(["score", "no-read"]);
    expect(seen.slice(4)).toEqual(["station-1"]);
    // A delete before the window of each read changes no read. A delete in the window of a read reads its series again.
    store.prune(T0 - 2 * 60 * MINUTE);
    reads.pruned(T0 - 2 * 60 * MINUTE);
    expect(kinds(T0 + 12 * MINUTE)).toEqual(["score", "no-read"]);
    expect(seen).toHaveLength(5);
    store.prune(T0 - 12 * MINUTE);
    reads.pruned(T0 - 12 * MINUTE);
    expect(kinds(T0 + 12 * MINUTE)).toEqual(["score", "no-read"]);
    expect(seen.slice(5)).toEqual(["station-1", "station-2"]);
    // A time before the time of the last read reads each series again: the wall clock moved back. After the deletes,
    // each history at T0 has too few samples.
    expect(kinds(T0)).toEqual(["no-read", "no-read"]);
    expect(seen.slice(7)).toEqual(["station-1", "station-2"]);
  });

  it("give the key, the dimension and the area of the latest reading, and no read of an undeclared measure", () => {
    const store = openStore();
    store.add([...history("station-1"), { ...level("station-1", T0 - MINUTE, 1, "station-1-far"), area: FAR }, { ...level("station-1", T0, 9, "ghost-0"), measure: "ghost" }]);
    const signals = seriesReads({ store, sources: [SOURCE], policy: POLICY }).signals(T0 - MINUTE);
    expect(signals).toEqual([{ series: JSON.stringify([SOURCE_ID, "level", "station-1"]), dimension: "river-levels", area: FAR, read: expect.objectContaining({ kind: "score" }) }]);
    expect(readSignals({ store, sources: [], policy: POLICY }, T0)).toEqual([]);
  });

  it("stop a call after the series that passes the budget, and read the rest at the next call (AL-222)", () => {
    const store = openStore();
    store.add([...history("station-1"), ...history("station-2"), ...history("station-3")]);
    // Each read of the clock moves it 10 ms. Thus each series of a call passes the budget of 10 ms.
    let tick = 0;
    const options: SeriesReadOptions = { store, sources: [SOURCE], policy: POLICY };
    const reads = seriesReads({ ...options, budget: 10, clock: () => (tick += 10) });
    expect(reads.pending()).toBe(0);
    expect(reads.signals(T0)).toHaveLength(1);
    expect(reads.pending()).toBe(2);
    expect(reads.signals(T0)).toHaveLength(2);
    expect(reads.pending()).toBe(1);
    expect(reads.signals(T0)).toEqual(readSignals(options, T0));
    expect(reads.pending()).toBe(0);
    // With no budget, one call reads each series.
    const all = seriesReads({ ...options, clock: () => (tick += 10) });
    expect(all.signals(T0)).toEqual(readSignals(options, T0));
    expect(all.pending()).toBe(0);
  });

  it("throw when the store throws, and read the series again at the next call", () => {
    const store = openStore();
    store.add(history("station-1"));
    let broken = true;
    const failing: ReadingStore = {
      ...store,
      scan: (ref, version, from, to, order) => {
        if (broken) throw new Error("The disk is full.");
        return store.scan(ref, version, from, to, order);
      },
    };
    const reads = seriesReads({ store: failing, sources: [SOURCE], policy: POLICY });
    expect(() => reads.signals(T0)).toThrow("The disk is full.");
    broken = false;
    expect(reads.signals(T0).map((signal) => signal.read.kind)).toEqual(["score"]);
  });
});

describe("the list of the reads and the memo of the indicator reads (AL-222)", () => {
  it("gives the same list when a call reads no series, and a new list after a change", () => {
    const store = openStore();
    store.add([...history("station-1"), ...history("station-2")]);
    const options: SeriesReadOptions = { store, sources: [SOURCE], policy: POLICY };
    const reads = seriesReads(options);
    const first = reads.signals(T0);
    expect(reads.signals(T0 + MINUTE)).toBe(first);
    const late = level("station-1", T0 + 2 * MINUTE, 1.3, "station-1-late");
    store.add([late]);
    reads.note([late]);
    const second = reads.signals(T0 + 3 * MINUTE);
    expect(second).not.toBe(first);
    expect(second).toEqual(readSignals(options, T0 + 3 * MINUTE));
    expect(reads.signals(T0 + 3 * MINUTE)).toBe(second);
  });

  it("calculates the breadth again only for a new list, new zones or places with a new text, and the surprise only for a new breadth or history", () => {
    const counts = { breadth: 0, surprise: 0 };
    const memo = indicatorMemo({
      breadth: (series, places, zones) => {
        counts.breadth += 1;
        return indicatorBreadth(series, places, zones);
      },
      surprise: (): IndicatorSurprise => {
        counts.surprise += 1;
        return { world: { units: [], rate: undefined }, places: [] } as unknown as IndicatorSurprise;
      },
    });
    const store = openStore();
    store.add(history("station-1"));
    const list = seriesReads({ store, sources: [SOURCE], policy: POLICY }).signals(T0);
    const place: WatchedPlace = { id: "place-a", label: "Topeka", codes: [], at: [-95.68, 39.05], bufferKm: 10 } as unknown as WatchedPlace;
    const places = [place];
    const zones: never[] = [];
    const breadth: IndicatorBreadth = memo.breadth(list, places, zones);
    expect(breadth).toEqual(indicatorBreadth(list, places, zones));
    expect(memo.breadth(list, places, zones)).toBe(breadth);
    // A moving place gets a new object at each pass. The same text keeps the breadth.
    expect(memo.breadth(list, [{ ...place }], zones)).toBe(breadth);
    expect(counts.breadth).toBe(1);
    expect(memo.breadth(list, [{ ...place, bufferKm: 20 }], zones)).not.toBe(breadth);
    memo.breadth([...list], [{ ...place, bufferKm: 20 }], zones);
    memo.breadth(list, places, []);
    expect(counts.breadth).toBe(4);
    const histories: never[] = [];
    const pairs: never[] = [];
    const surprise = memo.surprise(breadth, histories, pairs);
    expect(memo.surprise(breadth, histories, pairs)).toBe(surprise);
    expect(counts.surprise).toBe(1);
    memo.surprise(breadth, [], pairs);
    memo.surprise(breadth, histories, []);
    memo.surprise({ ...breadth }, histories, pairs);
    expect(counts.surprise).toBe(4);
  });
});
