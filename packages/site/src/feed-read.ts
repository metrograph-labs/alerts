/**
 * The read of the feed from the alert runtime on this computer, with `readRoute`. The feed has the incidents of the
 * public reports. It has no person, no place and no private report. The page keeps the feed between two reads.
 */

import { addFeed, FEED_FORMAT, NO_FEEDS, type FeedPayload, type Feeds } from "@mark1russell7/alerts";
import { isIncidentPayload, readChanges, readRoute, sincePath, type Get, type KeptRead, type RouteFacts, type RouteRead } from "./route-read.ts";

/** The path of the feed route of the runtime. */
export const FEED_PATH = "/feed";

const SOURCE_TEXT = "The atlas reads the public feed from the alert runtime on this computer.";

/** The words of the page when the runtime gives a feed of a different format. */
export const OTHER_FEED_TEXT = `${SOURCE_TEXT} The runtime has a different version of the feed. Start the runtime of the version of this page.`;

const FACTS: RouteFacts<FeedPayload> = {
  source: SOURCE_TEXT,
  format: FEED_FORMAT,
  other: OTHER_FEED_TEXT,
  noun: "a feed",
  check: (data) => (isIncidentPayload(data, ["codes", "shapes", "reports"]) && Array.isArray(data["reports"]) ? (data as unknown as FeedPayload) : undefined),
};

/** This function reads the feed from the runtime once. */
export const readFeed = (get: Get, since: number | null): Promise<RouteRead<FeedPayload>> => readRoute(get, sincePath(FEED_PATH, since), FACTS);

/** This function reads the changes of the feed since the last read, and adds them to the feed of the page (`readChanges`). */
export const readFeeds = (get: Get, kept: Feeds, whole = false): Promise<KeptRead<Feeds>> => readChanges((since) => readFeed(get, since), addFeed, NO_FEEDS, kept, whole);
