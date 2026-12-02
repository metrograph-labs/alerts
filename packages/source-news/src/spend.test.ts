import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SqliteHostStateStore } from "polite-crawler";
import { memoryQuotaStore, quotaGate, type QuotaStore } from "polite-crawler/api";

import { NOW } from "./fixtures.ts";
import { newsSpendQuota, newsSpendUnits, quotaSpendStore, SPEND_UNITS } from "./spend.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** This function gives a spend store on a gate of the cap, the store of records and a clock. */
const storeOn = (cap: number, records: QuotaStore, now: () => number) => quotaSpendStore(quotaGate(newsSpendQuota(cap), { key: "news:test", store: records, now }));

describe("the units of the spend", () => {
  it("rounds a cost up to the next unit, with no error of the float", () => {
    expect(newsSpendUnits(0.07)).toBe(70_000);
    expect(newsSpendUnits(0.0045)).toBe(4500);
    expect(newsSpendUnits(1e-7)).toBe(1);
    expect(newsSpendUnits(0)).toBe(0);
  });

  it("gives a quota of the calendar month in UTC, and refuses a cap that is not above 0", () => {
    expect(newsSpendQuota(20)).toEqual({ name: "news-reader spend", limit: 20 * SPEND_UNITS, window: { kind: "calendar", unit: "month", timeZone: "UTC" } });
    expect(() => newsSpendQuota(0)).toThrow(RangeError);
    expect(() => newsSpendQuota(Number.NaN)).toThrow(RangeError);
  });
});

describe("the spend store on a quota gate", () => {
  it("counts a hold at once, and a settle gives back the units over the real cost", () => {
    const store = storeOn(1, memoryQuotaStore(), () => NOW);
    const hold = store.hold(0.0045, NOW);
    expect(hold).toBeDefined();
    expect(store.total(NOW)).toBe(0.0045);
    store.settle(hold!, 0.0002);
    expect(store.total(NOW)).toBe(0.0002);
  });

  it("refuses a hold over the cap and a cost over the whole quota, and counts nothing for them", () => {
    const store = storeOn(0.01, memoryQuotaStore(), () => NOW);
    expect(store.hold(0.008, NOW)).toBeDefined();
    expect(store.hold(0.004, NOW)).toBeUndefined();
    expect(store.hold(0.5, NOW)).toBeUndefined();
    expect(store.total(NOW)).toBe(0.008);
  });

  it("takes the extra units of a real cost over the worst cost, and a full window refuses the next hold", () => {
    const store = storeOn(0.01, memoryQuotaStore(), () => NOW);
    const first = store.hold(0.002, NOW);
    store.settle(first!, 0.003);
    expect(store.total(NOW)).toBe(0.003);
    const second = store.hold(0.006, NOW);
    // The real cost passes the cap. The gate cannot take the extra units, so it notes a full window.
    store.settle(second!, 0.009);
    expect(store.total(NOW)).toBeGreaterThanOrEqual(0.009);
    expect(store.hold(0.000_001, NOW)).toBeUndefined();
  });

  it("keeps the worst cost of a hold after a crash and a restart on the same file", () => {
    const folder = mkdtempSync(join(tmpdir(), "news-spend-"));
    folders.push(folder);
    const path = join(folder, "quotas.sqlite");
    const before = new SqliteHostStateStore(path);
    const store = storeOn(1, before, () => NOW);
    store.hold(0.0045, NOW);
    // The process stops before the settle. The next process opens the same file.
    before.close();
    const after = new SqliteHostStateStore(path);
    try {
      const again = storeOn(1, after, () => NOW + 60_000);
      expect(again.total(NOW + 60_000)).toBe(0.0045);
    } finally {
      after.close();
    }
  });

  it("starts each month again at 0 in UTC", () => {
    let time = Date.UTC(2026, 10, 30, 23, 30, 0);
    const store = storeOn(1, memoryQuotaStore(), () => time);
    store.hold(0.5, time);
    expect(store.total(time)).toBe(0.5);
    // 02:00 UTC on 1 December is still 30 November in the Eastern time zone. The window of the store is the UTC month.
    time = Date.UTC(2026, 11, 1, 2, 0, 0);
    expect(store.total(time)).toBe(0);
  });
});
