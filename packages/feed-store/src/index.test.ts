import { EMPTY_STATE, feedPayload, reportId, type FeedPayload, type Instant, type MapShape, type MergeState, type ObservationId, type RegionCode, type Report, type ShapeLookup, type SourceId } from "@mark1russell7/alerts";
import { InMemoryStorage } from "@procedures/collections";
import { describe, expect, it } from "vitest";
import { CURSOR_ID, feedRecords, loadFeeds, syncFeed, type FeedRecord } from "./index.ts";

const MINUTE = 60_000;
const T0 = 1_763_157_600_000;
const zone: RegionCode = { system: "ugc", code: "KSZ083" };
const county: RegionCode = { system: "ugc", code: "KSC173" };
const square = (lon: number, lat: number): MapShape => ({
  type: "polygon",
  rings: [
    [
      [lon, lat],
      [lon + 0.1, lat],
      [lon + 0.1, lat + 0.1],
      [lon, lat + 0.1],
      [lon, lat],
    ],
  ],
});
const SHAPES = new Map<string, readonly MapShape[]>([
  ["ugc KSZ083", [square(-97.5, 37.6)]],
  ["ugc KSC173", [square(-97.4, 37.6)]],
]);
const shape: ShapeLookup = (code) => SHAPES.get(`${code.system} ${code.code}`);

function report(draft: Partial<Omit<Report, "id" | "source">> & { readonly key: string }): Report {
  const sent = draft.sent ?? T0;
  const source = "nws-api" as SourceId;
  return {
    origin: "nws",
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: "met.tornado", significance: "warning", label: "Tornado Warning" },
    categories: ["met"],
    severity: "severe",
    urgency: "immediate",
    certainty: "observed",
    response: ["shelter"],
    received: sent,
    expires: sent + 600 * MINUTE,
    areas: [{ type: "code", ...zone }],
    about: [],
    sender: "NWS Topeka KS",
    headline: "Tornado Warning",
    observation: "0".repeat(64) as ObservationId,
    parameters: {},
    ...draft,
    id: reportId({ source, key: draft.key, sent }),
    source,
    sent,
  };
}

const merge = (reports: readonly Report[]): MergeState => ({ ...EMPTY_STATE, reports });
// The read of a copy with these reports: the feed of the route for each query since.
const copy = (reports: readonly Report[]) => {
  const asked: (Instant | null)[] = [];
  const read = (since: Instant | null): Promise<FeedPayload> => {
    asked.push(since);
    return Promise.resolve(feedPayload({ at: T0 + 120 * MINUTE, since, merge: merge(reports), shape }));
  };
  return { read, asked };
};

const first = report({ key: "w1" });
const flood = report({ key: "f1", sent: T0 + 5 * MINUTE, areas: [{ type: "code", ...county }], kind: { code: "met.flood", label: "Flood Warning" } });
const wind = report({ key: "h1", sent: T0 + 60 * MINUTE, kind: { code: "met.wind", label: "High Wind Warning" } });
const late = report({ key: "w3", sent: T0 + 70 * MINUTE, op: "update", references: ["w1"], severity: "extreme" });

describe("syncFeed", () => {
  it("keeps the feed of a copy in the storage, and a load gives the same feed", async () => {
    const storage = new InMemoryStorage<FeedRecord>();
    const source = copy([first, flood, wind]);
    const sync = await syncFeed(storage, source.read);
    expect(source.asked).toEqual([null]);
    expect(sync.feeds.incidents).toHaveLength(3);
    expect(sync.removed).toBe(0);
    expect(await storage.size()).toBe(sync.written);
    expect(await loadFeeds(storage)).toEqual(sync.feeds);
    expect((await storage.get(CURSOR_ID))?.kind).toBe("cursor");
  });

  it("reads from the since of the cursor and writes only the changed records", async () => {
    const storage = new InMemoryStorage<FeedRecord>();
    const before = await syncFeed(storage, copy([first, flood, wind]).read);
    const source = copy([first, flood, wind, late]);
    const after = await syncFeed(storage, source.read);
    expect(source.asked).toEqual([before.feeds.since]);
    // The incident of the warning and the report of the update change. The flood and the wind stay as they are.
    expect(after.written).toBeLessThan(before.written);
    expect(after.feeds.reports.map((one) => one.id)).toContain(late.id);
    expect(await loadFeeds(storage)).toEqual(after.feeds);
    expect(await storage.size()).toBe(feedRecords(after.feeds).length);
  });

  it("removes the records of an incident that merged into another incident", async () => {
    const storage = new InMemoryStorage<FeedRecord>();
    const alone = report({ key: "w2", sent: T0 + 10 * MINUTE });
    await syncFeed(storage, copy([first, alone]).read);
    expect((await loadFeeds(storage)).incidents).toHaveLength(2);
    const joined = report({ key: "w4", sent: T0 + 80 * MINUTE, op: "update", references: ["w1", "w2"] });
    const after = await syncFeed(storage, copy([first, alone, joined]).read);
    expect(after.feeds.incidents).toHaveLength(1);
    expect(after.removed).toBeGreaterThan(0);
    expect(await storage.has(`incident ${alone.id}`)).toBe(false);
    expect(await loadFeeds(storage)).toEqual(after.feeds);
  });

  it("removes an incident that left the copy, only with a sync of the whole feed", async () => {
    const storage = new InMemoryStorage<FeedRecord>();
    await syncFeed(storage, copy([first, flood, wind]).read);
    // The copy retired the flood. A read of the changes cannot tell it.
    const changes = await syncFeed(storage, copy([first, wind]).read);
    expect(changes.feeds.incidents).toHaveLength(3);
    const source = copy([first, wind]);
    const whole = await syncFeed(storage, source.read, { whole: true });
    expect(source.asked).toEqual([null]);
    expect(whole.feeds.incidents).toHaveLength(2);
    expect(await storage.has(`incident ${flood.id}`)).toBe(false);
    expect(await loadFeeds(storage)).toEqual(whole.feeds);
  });

  it("changes no record when the read fails or is not a feed", async () => {
    const storage = new InMemoryStorage<FeedRecord>();
    const kept = await syncFeed(storage, copy([first]).read);
    await expect(syncFeed(storage, () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    await expect(syncFeed(storage, () => Promise.resolve({ format: "another/1" }))).rejects.toThrow();
    expect(await loadFeeds(storage)).toEqual(kept.feeds);
  });

  it("repairs the records after a sync that stopped before its cursor", async () => {
    const storage = new InMemoryStorage<FeedRecord>();
    await syncFeed(storage, copy([first, flood]).read);
    const stopping = new InMemoryStorage<FeedRecord>();
    for (const [id, record] of (await storage.getEntries?.()) ?? []) await stopping.set(id, record);
    const set = stopping.set.bind(stopping);
    stopping.set = (id, value, options) => (id === CURSOR_ID ? Promise.reject(new Error("stopped")) : set(id, value, options));
    await expect(syncFeed(stopping, copy([first, flood, late]).read)).rejects.toThrow("stopped");
    stopping.set = set;
    const repaired = await syncFeed(stopping, copy([first, flood, late]).read);
    expect(repaired.feeds).toEqual((await syncFeed(new InMemoryStorage<FeedRecord>(), copy([first, flood, late]).read)).feeds);
  });

  it("reads each incident again when the cursor has another format", async () => {
    const storage = new InMemoryStorage<FeedRecord>();
    await syncFeed(storage, copy([first]).read);
    await storage.set(CURSOR_ID, { kind: "cursor", format: "alerts-feed/0", at: T0, since: T0 } as unknown as FeedRecord);
    const source = copy([first]);
    await syncFeed(storage, source.read);
    expect(source.asked).toEqual([null]);
  });
});
