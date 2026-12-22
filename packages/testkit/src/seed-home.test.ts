import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE, FOLD_TYPES, openMeasuredRuntime, openRuntimeLog, RUNTIME_METRICS, type RuntimeEvent } from "@mark1russell7/alerts-runtime";
import { wallClock } from "@mark1russell7/algebra/clock";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { DEFAULT_LEVELS, LAB_AMOUNTS, LAB_PASS, LAB_READINGS, LAB_READY, LAB_SNAPSHOT_WRITE, MEASURE_CONFIG, MEASURE_SCORE, measureConfig, readSeedRecord, SEED_RECORD_FILE, seededLine, seedHome } from "./seed-home.ts";
import type { SeedStoreResult } from "./seed-store.ts";

// A small home: approximately 1 hour of the live mix, with small cache files.
const LOG = 2_000_000;
const FILES = { shapes: 1_000_000, transit: 400_000 };
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

// A home with levels: a smaller log, 3 feeds near the place, 2 persons and 2 open incidents (AL-126).
const LEVELS = { feeds: 3, persons: 2, incidents: 2 };

let dir: string;
let seeded: SeedStoreResult;
let leveled: SeedStoreResult;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "seed-home-"));
  seeded = await seedHome(join(dir, "home"), { log: LOG, seed: "al-124", files: FILES });
  leveled = await seedHome(join(dir, "levels"), { log: 300_000, seed: "al-126", files: FILES, levels: LEVELS });
}, 180_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

// A measured start takes approximately 4 to 5 s in CI. Thus these tests get the limit of the tests of `openMeasuredRuntime`.
describe("seedHome", { timeout: 30_000 }, () => {
  it("writes the log, the configuration and the seed record", () => {
    const home = join(dir, "home");
    expect(JSON.parse(readFileSync(join(home, CONFIG_FILE), "utf8"))).toEqual(MEASURE_CONFIG);
    expect(readSeedRecord(home)).toEqual({ seed: "al-124", log: LOG, bytes: seeded.bytes, events: seeded.events, end: seeded.end, levels: DEFAULT_LEVELS });
    expect(seeded.bytes).toBeGreaterThanOrEqual(LOG);
  });

  it("gives a home that a measured runtime opens, at the time of the seeded state", async () => {
    const home = join(dir, "home");
    const record = readSeedRecord(home);
    const measured = await openMeasuredRuntime(home, { wall: wallClock({ start: record.end }), startSnapshot: true });
    try {
      expect(measured.first.at).toBeGreaterThanOrEqual(record.end);
      expect(measured.instance.loop.times.retryCap).toBeGreaterThan(0);
    } finally {
      await measured.close();
    }
  });

  it("refuses a seed record that is not one", async () => {
    const other = join(dir, "other");
    await mkdir(other);
    writeFileSync(join(other, SEED_RECORD_FILE), JSON.stringify({ seed: 7, log: LOG, bytes: "many", events: 1, end: 1 }));
    expect(() => readSeedRecord(other)).toThrow(/The field bytes/u);
    writeFileSync(join(other, SEED_RECORD_FILE), "7");
    expect(() => readSeedRecord(other)).toThrow(/not hold a JSON object/u);
    writeFileSync(join(other, SEED_RECORD_FILE), JSON.stringify({ seed: 7, log: LOG, bytes: 1, events: 1, end: 1 }));
    expect(() => readSeedRecord(other)).toThrow(/has no levels/u);
    writeFileSync(join(other, SEED_RECORD_FILE), JSON.stringify({ seed: 7, log: LOG, bytes: 1, events: 1, end: 1, levels: { ...DEFAULT_LEVELS, persons: 1.5 } }));
    expect(() => readSeedRecord(other)).toThrow(/The level persons/u);
  });
});

describe("seedHome with levels", { timeout: 30_000 }, () => {
  it("writes the levels in the seed record, and a person for each level of the persons", () => {
    const home = join(dir, "levels");
    expect(readSeedRecord(home).levels).toEqual({ ...DEFAULT_LEVELS, ...LEVELS });
    expect(JSON.parse(readFileSync(join(home, CONFIG_FILE), "utf8"))).toEqual(measureConfig(LEVELS.persons));
    expect(leveled.open).toBe(LEVELS.incidents);
    expect(leveled.transit?.near).toBe(LEVELS.feeds);
    expect(measureConfig(1)).toEqual(MEASURE_CONFIG);
    expect(() => measureConfig(0)).toThrow(RangeError);
  });

  it("gives the score rules the risk of the parts, and refuses a risk that is not above 0 (AL-168)", () => {
    const risks = (config: ReturnType<typeof measureConfig>) => config.people.map((person) => person.watch.score?.risk);
    expect(risks(measureConfig(3, { score: 2 }))).toEqual([MEASURE_SCORE.risk, MEASURE_SCORE.risk, undefined]);
    expect(risks(measureConfig(3, { score: 2, scoreRisk: 1_000_000 }))).toEqual([1_000_000, 1_000_000, undefined]);
    for (const scoreRisk of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => measureConfig(2, { score: 1, scoreRisk })).toThrow(RangeError);
  });

  it("gives a start with a polled source for each feed, a route for each incident and person, and the levels in the live metrics", async () => {
    const home = join(dir, "levels");
    const record = readSeedRecord(home);
    const reader = new PullMetricReader();
    const meter = new MeterProvider({ readers: [reader] }).getMeter("alerts-runtime");
    const measured = await openMeasuredRuntime(home, { wall: wallClock({ start: record.end }), startSnapshot: true, transitLimit: record.levels.feeds, meter });
    try {
      expect(measured.instance.transit?.chosen.feeds).toHaveLength(LEVELS.feeds);
      // The start also has the incidents of the system, for example the health of the sources of a start with no network.
      // Each one reaches each person. Thus the routes of the hazards are persons times incidents.
      const routes = measured.first.delivery?.routes ?? [];
      const hazards = routes.filter((route) => !route.incident.kind.code.startsWith("system."));
      expect(hazards).toHaveLength(LEVELS.persons * LEVELS.incidents);
      expect(new Set(hazards.map((route) => route.person)).size).toBe(LEVELS.persons);
      expect(new Set(hazards.map((route) => route.incident.anchor)).size).toBe(LEVELS.incidents);
      const system = routes.filter((route) => route.incident.kind.code.startsWith("system."));
      const each = new Set(Array.from({ length: LEVELS.persons }, (_, index) => system.filter((route) => route.person === `person-${String(index + 1)}`).length));
      expect(each.size).toBe(1);
      // The gauges of the live metrics give the levels of the seed (AL-132). The start fetches nothing, thus no report is new.
      const read = new Map((await collectReadings(reader, record.end, { attributes: "sum" })).readings.map((reading) => [reading.series, reading.value]));
      expect([RUNTIME_METRICS.feeds, RUNTIME_METRICS.persons, RUNTIME_METRICS.incidents].map((series) => read.get(series))).toEqual([LEVELS.feeds, LEVELS.persons, LEVELS.incidents]);
      expect([RUNTIME_METRICS.event, RUNTIME_METRICS.update].map((series) => read.get(series))).toEqual([0, 0]);
    } finally {
      await measured.close();
    }
  });
});

// CAP-111: a home with an old snapshot. The start reads the snapshot and folds the tail after it, as the cloud copy after a stop (AL-222).
describe("seedHome with a tail", { timeout: 60_000 }, () => {
  const TAIL = 200;

  it("gives a log with the events of the seed and one started event, and a start that folds only the tail after the snapshot", async () => {
    const home = join(dir, "tail");
    const tailed = await seedHome(home, { log: 300_000, seed: "al-126", files: FILES, levels: { ...LEVELS, tail: TAIL } });
    expect(tailed.events).toBe(leveled.events + 1);
    expect(readSeedRecord(home)).toMatchObject({ events: leveled.events + 1, levels: { ...DEFAULT_LEVELS, ...LEVELS, tail: TAIL } });
    const eventsOf = (path: string): RuntimeEvent[] => {
      const log = openRuntimeLog(path);
      try {
        return [...log.read()];
      } finally {
        log.close();
      }
    };
    // The log of the tail is the log of the same levels with no tail, and one started event before the last TAIL events.
    // The start of the levels home in a test before this one appended its events. The seed wrote the first ones.
    const events = eventsOf(join(dir, "levels", "runtime.sqlite")).slice(0, leveled.events);
    const full = events.map((event) => event.id);
    const log = eventsOf(join(home, "runtime.sqlite")).map((event) => event.id);
    expect(log.slice(0, full.length - TAIL)).toEqual(full.slice(0, full.length - TAIL));
    expect(log[full.length - TAIL]).toMatch(/^started:/u);
    expect(log.slice(full.length - TAIL + 1)).toEqual(full.slice(full.length - TAIL));
    // The start does not fold an observation (FOLD_TYPES). Thus it folds the events of the tail with the other types.
    const folded = events.slice(full.length - TAIL).filter((event) => FOLD_TYPES.includes(event.type)).length;
    expect(folded).toBeGreaterThan(0);
    const record = readSeedRecord(home);
    const measured = await openMeasuredRuntime(home, { wall: wallClock({ start: record.end }), startSnapshot: true, transitLimit: record.levels.feeds });
    try {
      expect(measured.instance.runtime.start.snapshot?.seq).toBe(full.length - TAIL + 1);
      expect(measured.instance.runtime.start.events).toBe(folded);
      // The state of the snapshot and the tail gives the routes of the full fold.
      const hazards = (measured.first.delivery?.routes ?? []).filter((route) => !route.incident.kind.code.startsWith("system."));
      expect(hazards).toHaveLength(LEVELS.persons * LEVELS.incidents);
    } finally {
      await measured.close();
    }
  });

  it("refuses a tail that is not fewer than the events of the log", async () => {
    await expect(seedHome(join(dir, "tail-long"), { log: 300_000, seed: "al-126", files: FILES, levels: { tail: 10_000_000 } })).rejects.toThrow(/not fewer than the/u);
    await expect(seedHome(join(dir, "tail-part"), { log: 300_000, seed: "al-126", files: FILES, levels: { tail: 1.5 } })).rejects.toThrow(/The level tail/u);
  });
});

describe("capacity-app.json", () => {
  const app = JSON.parse(readFileSync(join(ROOT, "capacity-app.json"), "utf8")) as {
    readonly variables: readonly { readonly id: string; readonly kind: string; readonly max: number }[];
    readonly start: Readonly<Record<"seed" | "run", { readonly argv: readonly string[]; readonly cwd: string; readonly ready?: { readonly text: string }; readonly lines?: readonly { readonly kind: string; readonly ev: string; readonly title: string }[] }>>;
    readonly metrics: readonly { readonly id: string }[];
  };

  it("names the seed and the run scripts of this package", () => {
    for (const command of [app.start.seed, app.start.run]) {
      expect(existsSync(join(ROOT, command.cwd, command.argv[1] ?? ""))).toBe(true);
    }
  });

  it("gives the bytes that the seed wrote for each store variable in the field amounts of the seed line", () => {
    const line = seededLine(readSeedRecord(join(dir, "home")));
    expect(line).toMatchObject({ ev: "seeded", seed: "al-124", amounts: { log: seeded.bytes } });
    for (const variable of app.variables.filter((each) => each.kind === "store")) {
      expect(line.amounts, variable.id).toHaveProperty(variable.id);
    }
  });

  it("names the pass, snapshot write, amounts and readings lines of the lab run, each kind and each event one time (CAP-65, AL-154, AL-135)", () => {
    const lines = app.start.run.lines ?? [];
    expect(lines.map(({ kind, ev }) => ({ kind, ev }))).toEqual([
      { kind: "pass", ev: LAB_PASS },
      { kind: "write", ev: LAB_SNAPSHOT_WRITE },
      { kind: "amounts", ev: LAB_AMOUNTS },
      { kind: "readings", ev: LAB_READINGS },
    ]);
    for (const each of lines) expect(each.title.length, each.ev).toBeGreaterThan(0);
    expect(app.start.seed.lines).toBeUndefined();
  });

  it("waits for the ready line of the lab run, and the seed sets each store variable", () => {
    expect(JSON.stringify({ ev: LAB_READY, opened: 1 })).toContain(app.start.run.ready?.text ?? "none");
    for (const variable of app.variables.filter((each) => each.kind === "store")) {
      expect(app.start.seed.argv).toContain(`{variable.${variable.id}}`);
    }
  });

  it("names each instrument of the live metrics of the runtime in one series (AL-132)", () => {
    const sorted = (ids: readonly string[]): readonly string[] => [...ids].sort();
    expect(sorted(app.metrics.map((series) => series.id))).toEqual(sorted(Object.values(RUNTIME_METRICS)));
  });

  // The laws of the lab ended at 1000 incidents. A place in a wide storm area can have more.
  it("lets the lab open up to 3000 incidents, and the seed writes each one", { timeout: 60_000 }, async () => {
    const max = app.variables.find((each) => each.id === "incidents")?.max ?? 0;
    expect(max).toBe(3000);
    const home = join(dir, "incidents-max");
    const result = await seedHome(home, { log: 300_000, seed: "incidents-max", files: FILES, levels: { incidents: max } });
    expect(result.open).toBe(max);
    expect(readSeedRecord(home).levels.incidents).toBe(max);
  });

  it("has a level variable for each level of a home, in the order of the arguments of the seed script", () => {
    const levels = app.variables.filter((each) => each.kind === "level").map((each) => each.id);
    expect(levels).toEqual(Object.keys(DEFAULT_LEVELS));
    expect(app.start.seed.argv.slice(4)).toEqual(levels.map((id) => `{variable.${id}}`));
    expect(app.start.run.argv.join(" ")).not.toContain("{variable.");
  });
});
