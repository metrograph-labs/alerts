import { NO_FEEDS } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { ABSENT_FEED_TEXT, feedPath, NO_FEED_TEXT, OTHER_FEED_TEXT, readFeed, readFeeds } from "./feed-read.ts";
import { FEED_FIXTURE, feedOf, FLOOD, QUAKE, TORNADO, TORNADO_UPDATE } from "./feed.fixture.ts";

const answer = (data: unknown, status = 200): Response => new Response(typeof data === "string" ? data : JSON.stringify(data), { status });
/** A fake runtime: it keeps the asked paths and gives the next answer. */
const runtime = (...answers: (Response | Error)[]) => {
  const asked: string[] = [];
  const get = (path: string): Promise<Response> => {
    asked.push(path);
    const next = answers.shift();
    return next === undefined || next instanceof Error ? Promise.reject(next ?? new Error("no answer")) : Promise.resolve(next);
  };
  return { asked, get };
};
const sinceOf = (path: string): number | null => (path.includes("=") ? Number(path.split("=")[1]) : null);

describe("readFeed with the feed of made-up reports", () => {
  it("reads the whole feed, or the changes since a time", async () => {
    const { asked, get } = runtime(answer(FEED_FIXTURE), answer(FEED_FIXTURE));
    expect(await readFeed(get, null)).toEqual({ ok: true, payload: FEED_FIXTURE });
    await readFeed(get, 1000);
    expect(asked).toEqual(["/feed", "/feed?since=1000"]);
    expect(feedPath(null)).toBe("/feed");
  });

  it("gives a text for each failure", async () => {
    const text = async (next: Response | Error): Promise<string> => {
      const read = await readFeed(runtime(next).get, null);
      return read.ok ? "" : read.absent ? ABSENT_FEED_TEXT : read.text;
    };
    expect(await text(new Error("down"))).toBe(NO_FEED_TEXT);
    expect(await text(answer({}, 404))).toBe(ABSENT_FEED_TEXT);
    expect(await text(answer({}, 500))).toContain("the status 500");
    expect(await text(answer("<html>"))).toContain("not JSON");
    expect(await text(answer({ ...FEED_FIXTURE, format: "alerts-feed/9" }))).toBe(OTHER_FEED_TEXT);
    expect(await text(answer({ ...FEED_FIXTURE, incidents: [{}] }))).toContain("not a feed");
  });
});

describe("readFeeds with the feed of made-up reports", () => {
  it("reads the changes after the first read, and keeps the other incidents", async () => {
    const first = await readFeeds(runtime(answer(feedOf([TORNADO, QUAKE]))).get);
    expect(first.kept.incidents).toHaveLength(2);
    const asked: string[] = [];
    const second = await readFeeds((path) => {
      asked.push(path);
      return Promise.resolve(answer(feedOf([TORNADO, TORNADO_UPDATE, QUAKE], sinceOf(path))));
    }, first.kept);
    expect(asked).toEqual([`/feed?since=${String(first.kept.since)}`]);
    expect(second.kept.incidents).toHaveLength(2);
    expect(second.kept.reports.map((report) => report.id)).toContain(TORNADO_UPDATE.id);
  });

  it("drops an incident that left the runtime only with a read of the whole feed", async () => {
    const { kept } = await readFeeds(runtime(answer(feedOf([TORNADO, TORNADO_UPDATE, FLOOD]))).get);
    const get = (path: string): Promise<Response> => Promise.resolve(answer(feedOf([TORNADO, TORNADO_UPDATE], sinceOf(path))));
    expect((await readFeeds(get, kept)).kept.incidents).toHaveLength(2);
    expect((await readFeeds(get, kept, true)).kept.incidents).toHaveLength(1);
  });

  it("reads the whole feed one time more after a step of the clock", async () => {
    const { kept } = await readFeeds(runtime(answer(FEED_FIXTURE)).get);
    const back = { ...feedOf([QUAKE]), since: kept.since, next: 5 };
    const { asked, get } = runtime(answer(back), answer(feedOf([QUAKE])));
    const read = await readFeeds(get, kept);
    expect(asked).toEqual([`/feed?since=${String(kept.since)}`, "/feed"]);
    expect(read.kept.incidents).toHaveLength(1);
  });

  it("keeps the feed after a failed read", async () => {
    const { kept } = await readFeeds(runtime(answer(FEED_FIXTURE)).get);
    expect(await readFeeds(runtime(new Error("down")).get, kept)).toEqual({ kept, absent: false, text: NO_FEED_TEXT });
    expect(await readFeeds(runtime(new Error("down")).get)).toEqual({ kept: NO_FEEDS, absent: false, text: NO_FEED_TEXT });
  });
});
