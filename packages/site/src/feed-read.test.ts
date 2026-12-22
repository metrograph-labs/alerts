import { NO_FEEDS } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { feedOf, FEED_AT } from "./atlas.fixture.ts";
import { FEED_PATH, OTHER_FEED_TEXT, readFeed, readFeeds } from "./feed-read.ts";
import { MAP_FIXTURE } from "./map-view.fixture.ts";

const FEED = feedOf(MAP_FIXTURE.view.incidents);
const answer = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });

describe("the read of the feed", () => {
  it("reads the whole feed first, and then only the changes", async () => {
    const asked: string[] = [];
    const get = async (path: string): Promise<Response> => {
      asked.push(path);
      return answer(asked.length === 1 ? FEED : { ...FEED, since: FEED.next, incidents: [], reports: [] });
    };
    const first = await readFeeds(get, NO_FEEDS);
    expect(first.kept.incidents).toHaveLength(FEED.incidents.length);
    const second = await readFeeds(get, first.kept);
    // A read with no change keeps each incident and each report.
    expect(second.kept).toEqual(first.kept);
    expect(asked).toEqual([FEED_PATH, `${FEED_PATH}?since=${String(FEED.next)}`]);
  });

  it("reads the whole feed again after a step of the clock moved the times back", async () => {
    const asked: string[] = [];
    const get = async (path: string): Promise<Response> => {
      asked.push(path);
      return answer(path.includes("since") ? { ...FEED, since: FEED_AT, next: FEED_AT - 1000, incidents: [], reports: [] } : FEED);
    };
    const kept = (await readFeeds(get, NO_FEEDS)).kept;
    const again = await readFeeds(get, { ...kept, since: FEED_AT });
    expect(again.kept.incidents).toHaveLength(FEED.incidents.length);
    expect(asked).toEqual([FEED_PATH, `${FEED_PATH}?since=${String(FEED_AT)}`, FEED_PATH]);
  });

  it("keeps the last feed after a failure, and tells the failure", async () => {
    const kept = (await readFeeds(async () => answer(FEED), NO_FEEDS)).kept;
    const failed = await readFeeds(async () => answer({}, 503), kept);
    expect(failed).toEqual({ kept, absent: false, text: "The atlas reads the public feed from the alert runtime on this computer. The runtime answers with the status 503." });
  });

  it("tells that an older runtime has no feed, and drops the kept feed", async () => {
    const kept = (await readFeeds(async () => answer(FEED), NO_FEEDS)).kept;
    expect(await readFeeds(async () => answer({}, 404), kept)).toEqual({ kept: NO_FEEDS, absent: true });
  });

  it("refuses a different format, and an answer that is not a feed", async () => {
    expect(await readFeed(async () => answer({ ...FEED, format: "alerts-feed/2" }), null)).toEqual({ ok: false, absent: false, text: OTHER_FEED_TEXT });
    const { reports: _reports, ...noReports } = FEED;
    const broken = [noReports, { ...FEED, at: "now" }, { ...FEED, incidents: [{ ...FEED.incidents[0], changes: [{ at: 1 }] }] }, { ...FEED, regions: [{}] }];
    for (const body of broken) expect(await readFeed(async () => answer(body), null)).toMatchObject({ ok: false, absent: false, text: expect.stringContaining("is not a feed.") as string });
  });
});
