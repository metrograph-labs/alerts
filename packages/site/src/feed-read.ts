/**
 * The read of the feed from the alert runtime on this computer, with `readRoute`. The atlas and the page of the public
 * feed use it. The feed has the incidents of the public reports. It has no person, no place and no private report.
 * Each page keeps the feed between two reads, so a read gives only the changes since the last read.
 */

import { addFeed, FEED_FORMAT, feedPayloadSchema, NO_FEEDS, type FeedPayload, type Feeds } from "@mark1russell7/alerts";
import { isIncidentPayload, readChanges, readRoute, sincePath, type Get, type KeptRead, type RouteFacts, type RouteRead } from "./route-read.ts";

/** The path of the feed route of the runtime. */
export const FEED_PATH = "/feed";

/** The time between two reads of the whole feed, in milliseconds. Only a read of the whole feed drops an incident that left the runtime. */
export const WHOLE_FEED_EVERY_MS = 600_000;

const SOURCE_TEXT = "The page reads the public feed from the alert runtime on this computer.";

/** The words of the page when the runtime does not answer. */
export const NO_FEED_TEXT = `${SOURCE_TEXT} The runtime does not answer.`;

/** The words of the page when the runtime has no feed route. */
export const ABSENT_FEED_TEXT = `${SOURCE_TEXT} The runtime has no feed. Start the runtime of the version of this page.`;

/** The words of the page when the runtime gives a feed of a different format. */
export const OTHER_FEED_TEXT = `${SOURCE_TEXT} The runtime has a different version of the feed. Start the runtime of the version of this page.`;

/** This function examines the times and the sequence of the changes, and then each field with the schema of the core. */
function feedOf(data: Record<string, unknown>): FeedPayload | undefined {
  if (!isIncidentPayload(data, ["codes", "shapes", "reports"])) return undefined;
  const read = feedPayloadSchema.safeParse(data);
  return read.success ? read.data : undefined;
}

const FACTS: RouteFacts<FeedPayload> = { source: SOURCE_TEXT, format: FEED_FORMAT, other: OTHER_FEED_TEXT, noun: "a feed", check: feedOf };

/** This function gives the path of a read of the feed: the changes since a time, or the whole feed for `null`. */
export const feedPath = (since: number | null): string => sincePath(FEED_PATH, since);

/** This function reads the feed from the runtime once. */
export const readFeed = (get: Get, since: number | null): Promise<RouteRead<FeedPayload>> => readRoute(get, feedPath(since), FACTS);

/** This function reads the changes of the feed since the last read, and adds them to the feed of the page (`readChanges`). */
export const readFeeds = (get: Get, kept: Feeds = NO_FEEDS, whole = false): Promise<KeptRead<Feeds>> => readChanges((since) => readFeed(get, since), addFeed, NO_FEEDS, kept, whole);
