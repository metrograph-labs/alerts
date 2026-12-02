import { describe, expect, it } from "vitest";

import { itemIdOf, itemOf, NEWS_FEED, readArticles, seenTime } from "./article.ts";
import { ARTLIST } from "./fixtures.ts";

describe("readArticles", () => {
  it("reads the synthetic list and counts the bad entry", () => {
    const list = readArticles(ARTLIST);
    if (typeof list === "string") throw new Error(list);
    expect(list.bad).toBe(1);
    expect(list.articles.map((article) => article.domain)).toEqual(["news.example", "daily.example", "daily.example", "wire.example"]);
    expect(list.articles[0]).toMatchObject({ seen: Date.UTC(2026, 11, 2, 11, 45, 0), language: "English" });
  });

  it("gives an empty list for an empty body and for a record with no articles", () => {
    expect(readArticles("")).toEqual({ articles: [], bad: 0 });
    expect(readArticles("{}")).toEqual({ articles: [], bad: 0 });
  });

  it("gives the fault of a body that is not a list, and does not throw", () => {
    expect(readArticles("Please limit requests to one every 5 seconds")).toMatch(/^the answer is not JSON/);
    expect(readArticles("[1, 2]")).toBe("the answer is not a record of articles");
    expect(readArticles('{"articles": 3}')).toBe("the field articles is not a list");
  });
});

describe("seenTime", () => {
  it("reads a valid time and refuses a day that its month does not have", () => {
    expect(seenTime("20261202T114500Z")).toBe(Date.UTC(2026, 11, 2, 11, 45, 0));
    expect(seenTime("20260230T000000Z")).toBeUndefined();
    expect(seenTime("2026-12-02T11:45:00Z")).toBeUndefined();
  });
});

describe("itemOf", () => {
  it("gives an item with the id of its URL, the title only and the tag of its language", () => {
    const list = readArticles(ARTLIST);
    if (typeof list === "string") throw new Error(list);
    const article = list.articles[0]!;
    const item = itemOf(article);
    expect(item).toEqual({ id: itemIdOf(article.url), title: article.title, url: article.url, published: article.seen, language: "en", feed: NEWS_FEED });
    expect(item.id).toMatch(/^[0-9a-f]{16}$/);
  });
});
