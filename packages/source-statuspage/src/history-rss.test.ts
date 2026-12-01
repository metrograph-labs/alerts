import { describe, expect, it } from "vitest";
import { feedSpanOf, HISTORY_RSS_PATH, readHistoryFeed } from "./index.ts";

// Each item is made up. It has the markup of an item of a history feed, not the text of a real incident.
function update(month: string, day: string, time: string, zone: string, status: string, text = "Made up."): string {
  return `<p><small>${month} <var data-var='date'>${day}</var>, <var data-var='time'>${time}</var> ${zone}</small><br><strong>${status}</strong> - ${text}</p>`;
}
function escaped(html: string): string {
  return html.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
function item(guid: string | undefined, title: string, pubDate: string, description: string): string {
  return `<item><title>${title}</title><description>${escaped(description)}</description><pubDate>${pubDate}</pubDate>${guid === undefined ? "" : `<guid>${guid}</guid>`}<link>https://status.example.test/incidents/${guid ?? "x"}</link></item>`;
}
function feed(...items: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Made-up status</title>${items.join("")}</channel></rss>`;
}
const at = (text: string): number => Date.parse(text);

describe("readHistoryFeed (AL-271)", () => {
  it("reads the span of each item from the stamps of its updates, the newest first", () => {
    const history = readHistoryFeed(
      feed(
        item("made-up-1", "Made-up service | Zz North (Alpha) | 1", "Thu, 05 Mar 2026 05:12:53 UTC", update("Mar", "05", "05:12", "UTC", "Resolved") + update("Mar", "04", "22:00", "UTC", "Identified") + update("Mar", "04", "20:30", "UTC", "Investigating")),
        item("made-up-2", "Made-up service | Zz South (Beta) | 2", "Fri, 02 Jan 2026 01:00:00 UTC", update("Jan", "2", "01:00", "UTC", "Monitoring") + update("Dec", "31", "23:00", "EST", "Investigating")),
        item(undefined, "No guid", "Fri, 02 Jan 2026 01:00:00 UTC", update("Jan", "2", "01:00", "UTC", "Resolved")),
        item("made-up-4", "No stamp", "Fri, 02 Jan 2026 01:00:00 UTC", "<p>Made up.</p>"),
      ),
    );
    expect(history?.listed).toBe(4);
    // An item with no guid keeps its link as its id. An item with no stamp and no written start is skipped.
    expect(history?.skipped).toBe(1);
    expect(history?.incidents[0]).toEqual({ id: "made-up-1", title: "Made-up service | Zz North (Alpha) | 1", start: at("2026-03-04T20:30Z"), end: at("2026-03-05T05:12Z"), updated: at("2026-03-05T05:12Z") });
    // A stamp of December in an item of January is in the last year. An incident with no resolve has not ended.
    expect(history?.incidents[1]).toMatchObject({ start: at("2026-01-01T04:00Z"), end: undefined });
    expect(history?.incidents[2]?.id).toBe("https://status.example.test/incidents/x");
  });

  it("gives undefined for a body that is not a feed", () => {
    expect(readHistoryFeed("<html><body>An error</body></html>")).toBeUndefined();
    expect(readHistoryFeed(feed())).toEqual({ listed: 0, skipped: 0, incidents: [] });
    expect(HISTORY_RSS_PATH).toBe("/history.rss");
  });
});

describe("feedSpanOf (AL-271)", () => {
  const known = at("2026-03-05T05:12Z");
  const stamps = update("Mar", "05", "05:12", "UTC", "Resolved") + update("Mar", "04", "20:30", "UTC", "Investigating");

  it("prefers a written span, and reads the hour 24 as midnight at the start of the day", () => {
    const written = "<b>Start Time </b>: March 04, 2026 10:10 UTC<br><b>End Time </b>: March 05, 2026 04:40 UTC";
    expect(feedSpanOf(update("Mar", "05", "05:12", "UTC", "Resolved", written), known)).toEqual({ start: at("2026-03-04T10:10Z"), end: at("2026-03-05T04:40Z"), updated: known });
    const midnight = "<b>Start Time </b>: March 04, 2026 24:04 UTC<br><b>End Time </b>: March 04, 2026 11:21 UTC";
    expect(feedSpanOf(midnight, known)).toMatchObject({ start: at("2026-03-04T00:04Z"), end: at("2026-03-04T11:21Z") });
  });

  it("takes each missing or bad written part from the stamps", () => {
    expect(feedSpanOf(stamps + "<b>Start Time </b>: March 04, 2026 18:00 UTC<br><b>End Time </b>: null", known)).toMatchObject({ start: at("2026-03-04T18:00Z"), end: at("2026-03-05T05:12Z") });
    expect(feedSpanOf(stamps + "<b>Start Time </b>: null", known)).toMatchObject({ start: at("2026-03-04T20:30Z"), end: at("2026-03-05T05:12Z") });
    // A written end before the written start is not valid: the end comes from the stamps.
    expect(feedSpanOf(stamps + "<b>Start Time </b>: March 04, 2026 18:00 UTC<br><b>End Time </b>: March 01, 2026 18:00 UTC", known)).toMatchObject({ start: at("2026-03-04T18:00Z"), end: at("2026-03-05T05:12Z") });
    expect(feedSpanOf("<p>Made up.</p>", known)).toBeUndefined();
  });
});

describe("the time of a read of a hostile feed (AL-271)", () => {
  // A probe of the class of slow patterns: long runs of spaces where two runs of a pattern can match the same spaces.
  it("reads a description of long runs of spaces in linear time", () => {
    const spaces = " ".repeat(50_000);
    const hostile = `<small>Mar <var data-var='date'>1</var>${spaces}x ${spaces}<small>Mar <var data-var='date'>1</var>,${spaces}<var data-var='time'>10:00</var> UTC</small>${spaces}x Start Time${spaces}x`;
    const start = performance.now();
    expect(feedSpanOf(hostile, Date.parse("2026-03-05T00:00Z"))).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
