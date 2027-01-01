import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newsSpendQuota, NEWS_SPEND_KEY, quotaSpendStore } from "@mark1russell7/alerts-source-news";
import { memoryQuotaStore, quotaGate } from "polite-crawler/api";
import { afterEach, beforeEach, expect, it } from "vitest";
import { envelope, type RuntimeEvent } from "./events.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { NEWS_WEEK, newsMonthSpend, readNewsWeek } from "./news-week.ts";

const T0 = Date.UTC(2026, 3, 10, 12, 0, 0);
const HOUR = 3_600_000;
const WINDOW = { from: T0 - NEWS_WEEK, to: T0 };

let folder: string;
let path: string;
let log: RuntimeLog;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "alerts-news-week-"));
  path = join(folder, "runtime.sqlite");
  log = openRuntimeLog(path);
});
afterEach(() => {
  log.close();
  rmSync(folder, { recursive: true, force: true });
});

const report = (id: string, sent: number, kind: string, probability: number) => ({
  id,
  sent,
  kind: { code: kind, label: "Flood" },
  headline: "Flood in a river valley town",
  description: "Title: secret-title",
  web: "https://example.org/secret-article",
  areas: [{ type: "circle", center: [10, 50], radiusKm: 25 }],
  parameters: { probability: [String(probability)], decider: ["haiku"] },
});
const fetched = (at: number, source: string, reports: readonly object[], failed = false): RuntimeEvent =>
  ({ ...envelope("fetch", `fetch:${source}:${String(at)}`, at), record: { source, at, took: 10, fresh: reports.length, fatal: 0, ...(failed ? { failure: { kind: "network", message: "no route" } } : {}) }, reports, problems: [] }) as unknown as RuntimeEvent;

it("gives the kind, the place and the probability of each report of the news source in the window, and no text of an article", () => {
  log.appendAll(
    [
      fetched(T0 - NEWS_WEEK - HOUR, "news", [report("old", T0 - NEWS_WEEK - HOUR, "met.flood", 0.9)]),
      fetched(T0 - 5 * HOUR, "news", [report("one", T0 - 6 * HOUR, "met.flood", 0.7), report("two", T0 - 6 * HOUR, "met.tornado", 0.6)]),
      fetched(T0 - 4 * HOUR, "other", [report("other", T0 - 4 * HOUR, "met.flood", 0.9)]),
      fetched(T0 - 3 * HOUR, "news", [report("one", T0 - 6 * HOUR, "met.flood", 0.8)]),
      fetched(T0 - 2 * HOUR, "news", [], true),
      fetched(T0, "news", [report("late", T0, "met.flood", 0.9)]),
    ],
    () => undefined,
  );
  const record = readNewsWeek(path, WINDOW, 1.25);
  const common = { at: new Date(T0 - 6 * HOUR).toISOString(), headline: "Flood in a river valley town", center: [10, 50], decider: "haiku" };
  expect(record).toEqual({
    format: "news-week/1",
    from: new Date(WINDOW.from).toISOString(),
    to: new Date(T0).toISOString(),
    fetches: 3,
    failures: 1,
    reports: [
      { ...common, kind: "met.flood", probability: 0.8 },
      { ...common, kind: "met.tornado", probability: 0.6 },
    ],
    kinds: { "met.flood": 1, "met.tornado": 1 },
    monthSpend: 1.25,
  });
  expect(JSON.stringify(record)).not.toContain("secret-");
});

it("tells that a window has no fetch of the news source", () => {
  expect(readNewsWeek(path, WINDOW)).toMatchObject({ fetches: 0, reports: [] });
  expect(readNewsWeek(path, WINDOW)).not.toHaveProperty("monthSpend");
});

it("reads the spend that the news reader wrote to the store of the quotas", () => {
  const store = memoryQuotaStore();
  const spend = quotaSpendStore(quotaGate(newsSpendQuota(5), { key: NEWS_SPEND_KEY, store, now: () => T0 - HOUR }));
  const hold = spend.hold(0.5, T0 - HOUR);
  spend.settle(hold!, 0.125);
  expect(newsMonthSpend(store, 5, T0)).toBe(0.125);
});
