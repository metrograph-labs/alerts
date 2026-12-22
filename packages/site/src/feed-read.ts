/**
 * The read of the feed from the alert runtime on this computer. The atlas page gives the fetch as a parameter, so the
 * tests give a fake fetch. The path has no host, so the read stays on the origin of the page.
 *
 * The feed has the public incidents with no person and no place (`FeedPayload` of the core). The page keeps the feed with
 * `addFeed` of the core, so a read gives only the changes since the last read.
 */

import { addFeed, FEED_FORMAT, feedPayloadSchema, NO_FEEDS, type FeedPayload, type Feeds, type Instant } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";

/** The path of the feed route of the runtime. */
export const FEED_PATH = "/feed";

/** The time between two reads of the whole feed, in milliseconds. Only a read of the whole feed drops an incident that left the runtime. */
export const WHOLE_FEED_EVERY_MS = 600_000;

const SOURCE_TEXT = "The atlas reads the feed from the alert runtime on this computer.";

/** The words of the page when the runtime does not answer. */
export const NO_FEED_TEXT = `${SOURCE_TEXT} The runtime does not answer. Start the runtime. The page reads it again after a short time.`;

/** The words of the page when the runtime has no feed route. */
export const ABSENT_FEED_TEXT = `${SOURCE_TEXT} The runtime has no feed. Start the runtime of the version of this page.`;

/** The words of the page when the runtime gives a feed of a different format. */
export const OTHER_FEED_TEXT = `${SOURCE_TEXT} The runtime has a different version of the feed. Start the runtime of the version of this page.`;

/** The result of one read: the feed, or the words of the failure. */
export type FeedRead = { readonly ok: true; readonly payload: FeedPayload } | { readonly ok: false; readonly text: string };

/** This function gives the path of a read of the feed: the changes since a time, or the whole feed for `null`. */
export const feedPath = (since: Instant | null): string => (since === null ? FEED_PATH : `${FEED_PATH}?since=${String(since)}`);

/** This function reads the feed from the runtime one time. Each failure gives a text for the reader. */
export async function readFeed(get: (path: string) => Promise<Response>, since: Instant | null): Promise<FeedRead> {
  let response: Response;
  try {
    response = await get(feedPath(since));
  } catch {
    return { ok: false, text: NO_FEED_TEXT };
  }
  if (response.status === 404) return { ok: false, text: ABSENT_FEED_TEXT };
  if (!response.ok) return { ok: false, text: `${SOURCE_TEXT} The runtime answers with the status ${String(response.status)}.` };
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return { ok: false, text: `${SOURCE_TEXT} The answer of the runtime is not JSON.` };
  }
  if (isRecord(data) && typeof data["format"] === "string" && data["format"] !== FEED_FORMAT) return { ok: false, text: OTHER_FEED_TEXT };
  const read = feedPayloadSchema.safeParse(data);
  return read.success ? { ok: true, payload: read.data } : { ok: false, text: `${SOURCE_TEXT} The answer of the runtime is not a feed.` };
}

/** The result of the reads of one refresh of the page. */
export interface FeedsRead {
  /** The feed after the reads. After a failure, it is the feed before the failed read. */
  readonly kept: Feeds;
  /** The words of the failure, when a read failed. */
  readonly text?: string;
}

/**
 * This function reads the changes of the feed since the last read, and adds them to the feed of the page. With `whole`,
 * and before the first read, it reads the whole feed. A step of the clock of the runtime puts the newest change before
 * the query. Then the function reads the whole feed one time more. Thus one refresh makes two reads at most.
 */
export async function readFeeds(get: (path: string) => Promise<Response>, kept: Feeds = NO_FEEDS, whole = false): Promise<FeedsRead> {
  const since = whole ? null : kept.since;
  const first = await readFeed(get, since);
  if (!first.ok) return { kept, text: first.text };
  const added = addFeed(kept, first.payload);
  if (since === null || added.since !== null) return { kept: added };
  const second = await readFeed(get, null);
  return second.ok ? { kept: addFeed(added, second.payload) } : { kept: added, text: second.text };
}
