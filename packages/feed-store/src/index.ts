/**
 * This package keeps the read feed of the alerts (`alerts-feed/1`, AL-293) in a collection storage. A reader that works
 * offline keeps its feed in the storage, for example `IndexedDbStorage` of `@procedures/store/indexeddb` in a browser.
 * After each read, the package writes only the records that changed.
 *
 * The storage has one record for each incident, report and region, and one record of the cursor. The sync writes the
 * cursor last. Thus a sync that stops between two writes reads again from the old cursor, and the next sync repairs the
 * records.
 */
import {
  addFeed,
  compareRegionCodes,
  FEED_FORMAT,
  feedPayloadSchema,
  NO_FEEDS,
  regionCodeKey,
  type FeedIncident,
  type FeedPayload,
  type FeedReport,
  type Feeds,
  type HistoryRegion,
  type Instant,
} from "@mark1russell7/alerts";
import type { CollectionStorage } from "@procedures/collections";
import { compareCodeUnits } from "@mark1russell7/text/order";

/** The id of the record of the cursor. */
export const CURSOR_ID = "cursor";

/** The record of the cursor: the format of the feed, the time of the newest read and the query `since` of the next read. */
export interface FeedCursor {
  readonly kind: "cursor";
  readonly format: typeof FEED_FORMAT;
  readonly at: Instant | null;
  readonly since: Instant | null;
}

/** One record of the storage of a feed. */
export type FeedRecord =
  | { readonly kind: "incident"; readonly incident: FeedIncident }
  | { readonly kind: "report"; readonly report: FeedReport }
  | { readonly kind: "region"; readonly region: HistoryRegion }
  | FeedCursor;

/** This function gives the read of the feed for a query `since`, for example a fetch of `GET /feed?since=<time>`. */
export type FeedRead = (since: Instant | null) => Promise<unknown>;

/** The result of one sync. */
export interface FeedSync {
  /** The feed after the sync. */
  readonly feeds: Feeds;
  /** The number of records that the sync wrote, with the cursor. */
  readonly written: number;
  /** The number of records that the sync removed. */
  readonly removed: number;
}

/** This function gives the id of the record of an incident, a report or a region. */
export function feedRecordId(record: FeedRecord): string {
  switch (record.kind) {
    case "incident":
      return `incident ${record.incident.anchor}`;
    case "report":
      return `report ${record.report.id}`;
    case "region":
      return `region ${regionCodeKey(record.region.code)}`;
    case "cursor":
      return CURSOR_ID;
  }
}

/** This function gives the records of a feed, with the cursor last. */
export function feedRecords(feeds: Feeds): FeedRecord[] {
  return [
    ...feeds.incidents.map((incident): FeedRecord => ({ kind: "incident", incident })),
    ...feeds.reports.map((report): FeedRecord => ({ kind: "report", report })),
    ...feeds.regions.map((region): FeedRecord => ({ kind: "region", region })),
    { kind: "cursor", format: FEED_FORMAT, at: feeds.at, since: feeds.since },
  ];
}

/**
 * This function reads the feed of a storage. A storage with no cursor, or with a cursor of another format, gives
 * `NO_FEEDS`. Then the next sync reads each incident again and replaces each record.
 */
export async function loadFeeds(storage: CollectionStorage<FeedRecord>): Promise<Feeds> {
  return feedsOf(await storage.getAll());
}

/** This function gives the feed of the records of a storage, with the rule of `loadFeeds`. */
export function feedsOf(records: readonly FeedRecord[]): Feeds {
  const cursor = records.find((record): record is FeedCursor => record.kind === "cursor");
  if (cursor?.format !== FEED_FORMAT) return NO_FEEDS;
  const incidents: FeedIncident[] = [];
  const reports: FeedReport[] = [];
  const regions: HistoryRegion[] = [];
  for (const record of records) {
    if (record.kind === "incident") incidents.push(record.incident);
    else if (record.kind === "report") reports.push(record.report);
    else if (record.kind === "region") regions.push(record.region);
  }
  return {
    at: cursor.at,
    since: cursor.since,
    incidents: incidents.sort((a, b) => compareCodeUnits(a.anchor, b.anchor)),
    reports: reports.sort((a, b) => compareCodeUnits(a.id, b.id)),
    regions: regions.sort((a, b) => compareRegionCodes(a.code, b.code)),
  };
}

/**
 * This function does one sync of the feed of a storage. It reads the feed from the query `since` of the cursor, it
 * checks the read with `feedPayloadSchema`, and it adds the read with `addFeed`. Then it writes the changed records,
 * removes the old records and writes the cursor last. A read that fails or that is not a feed changes no record.
 * Give one storage to one sync at a time.
 *
 * With `whole`, the sync reads the whole feed, and it removes each incident that is not in the read. Only this sync
 * removes an incident that left the copy, because a read of the changes does not name it. Do it at intervals.
 */
export async function syncFeed(storage: CollectionStorage<FeedRecord>, read: FeedRead, options: { readonly whole?: boolean } = {}): Promise<FeedSync> {
  const records = await storage.getAll();
  const kept = feedsOf(records);
  const payload: FeedPayload = feedPayloadSchema.parse(await read(options.whole === true ? null : kept.since));
  const feeds = addFeed(kept, payload);

  const before = new Map(records.map((record) => [feedRecordId(record), JSON.stringify(record)]));
  const after = feedRecords(feeds);
  const ids = new Set(after.map(feedRecordId));
  const changed = after.filter((record) => record.kind !== "cursor" && before.get(feedRecordId(record)) !== JSON.stringify(record));
  const old = [...before.keys()].filter((id) => !ids.has(id));

  if (changed.length > 0) await storage.setBatch(changed.map((record) => [feedRecordId(record), record]));
  if (old.length > 0) await storage.deleteBatch(old);
  const cursor = after[after.length - 1];
  if (cursor !== undefined) await storage.set(CURSOR_ID, cursor);
  return { feeds, written: changed.length + 1, removed: old.length };
}
