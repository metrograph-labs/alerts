import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envelope, openRuntimeLog, type RuntimeEvent } from "@mark1russell7/alerts-runtime";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readLiveTypes, typeRatios } from "./live-types.ts";
import { seedStore, type SeedStoreResult } from "./seed-store.ts";

const DAY = 86_400_000;
let dir: string;
let seeded: SeedStoreResult;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "live-types-"));
  seeded = await seedStore(join(dir, "a"), { log: 1_000_000, seed: "live-types" });
}, 120_000);

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

function logOf(name: string, times: readonly number[]): string {
  const path = join(dir, name);
  const log = openRuntimeLog(path);
  try {
    log.appendAll(times.map((time) => envelope("started", `started:${String(time)}`, time) as RuntimeEvent), () => undefined);
  } finally {
    log.close();
  }
  return path;
}

describe("readLiveTypes", () => {
  it("gives the counts and the bytes that the seed wrote", () => {
    const read = readLiveTypes(seeded.path);
    expect(read.types).toEqual(seeded.types);
    expect(read.short).toBe(true);
  });

  it("reads only the events of the window, which ends at the last event", () => {
    const path = logOf("window.sqlite", [1 * DAY, 5 * DAY, 8 * DAY, 10 * DAY]);
    const read = readLiveTypes(path, 5);
    expect(read).toMatchObject({ start: 5 * DAY, end: 10 * DAY, short: false });
    expect(read.types["started"]?.count).toBe(2);
    expect(readLiveTypes(path, 30)).toMatchObject({ short: true, types: { started: { count: 4 } } });
  });

  it("refuses a log with no event and a window that is not above 0", () => {
    expect(() => readLiveTypes(logOf("empty.sqlite", []))).toThrow(/no event/u);
    expect(() => readLiveTypes(seeded.path, 0)).toThrow(RangeError);
  });
});

describe("typeRatios", () => {
  it("gives 0 for a type that the read does not have, and no ratio for a new type", () => {
    const count = (value: number) => ({ count: value, bytes: 0 });
    expect(typeRatios({ hold: count(11), mode: count(1) }, { hold: count(44), back: count(2) })).toEqual({ hold: 0.25, back: 0 });
  });
});
