import { describe, expect, it } from "vitest";
import { historyPagePath, readReviewPage, regionSlug, regionsIn, spanOfReview, stopsHost } from "./index.ts";

// Each page is made up. It has the structure of a page of the history, not the text of a real review.
function item(date: string, title: string, id: string, text: string): string {
  return [
    '<div class="row"><h2 class="col-sm-1 incident-history-day">1</h2><div class="col-sm-11 incident-history-item">',
    `<button class="row incident-history-header" type="button" data-toggle="collapse"><span class="hide-text">${date}</span>`,
    `<div class="col-md-8 incident-history-title"> Post Incident Review (PIR) &#8211; ${title} </div>`,
    `<div class="col-md-3 incident-history-tracking-id"> Tracking ID: ${id} </div></button>`,
    `<div class="row"><div class="collapse incident-history-collapse"><div class="card-body"><p><em>A made-up video link.</em></p>`,
    `<p><strong>What happened?&nbsp;</strong></p><p>${text}</p><p><strong>What went wrong and why?</strong></p><p>Made up.</p></div></div></div></div></div>`,
  ].join("\n");
}

const PAGE = [
  '<div class="row col-12 margin-top-bottom-40 month-title-container"><h2>March 2026</h2></div>',
  item("03/02/2026", "Network Connectivity – Made-up loss of links in West US 2", "AAA1-111", "Between 22:30 UTC on 1 March 2026 and 01:15 UTC on 2 March 2026, made-up customers saw failures."),
  item("02/10/2026", "Multiple services – Made-up power event", "BBB2-222", "Between 10:00 and 12:00 UTC on 10 February 2026, customers of the North Central US region saw errors. Made up."),
  item("01/05/2026", "Made-up service – Made-up errors in multiple regions", "CCC3-333", "Between 23:00 UTC on 31 December and 02:00 UTC on 1 January 2026, made-up errors."),
  item("01/03/2026", "Made-up service – Made-up errors in China East", "DDD4-444", "Between 16:00 CST on 3 January 2026 and 18:00 CST on 3 January 2026 (made up), errors."),
  item("01/02/2026", "Made-up service – No span", "EEE5-555", "No span here."),
].join("\n");

describe("readReviewPage (AL-271)", () => {
  it("reads the span and the regions of each review, and counts the items that it skips", () => {
    const page = readReviewPage(PAGE);
    expect(page?.listed).toBe(5);
    expect(page?.skipped).toBe(2);
    expect(page?.incidents).toEqual([
      { id: "AAA1-111", title: "Network Connectivity – Made-up loss of links in West US 2", start: Date.parse("2026-03-01T22:30:00Z"), end: Date.parse("2026-03-02T01:15:00Z"), regions: ["West US 2"] },
      { id: "BBB2-222", title: "Multiple services – Made-up power event", start: Date.parse("2026-02-10T10:00:00Z"), end: Date.parse("2026-02-10T12:00:00Z"), regions: ["North Central US"] },
      { id: "CCC3-333", title: "Made-up service – Made-up errors in multiple regions", start: Date.parse("2025-12-31T23:00:00Z"), end: Date.parse("2026-01-01T02:00:00Z"), regions: [] },
    ]);
  });

  it("gives an empty page after the end of the history, and undefined for a body of another kind", () => {
    expect(readReviewPage("<div> There is no status history information available for your selection </div>")).toEqual({ listed: 0, skipped: 0, incidents: [] });
    expect(readReviewPage("<html>An error</html>")).toBeUndefined();
    expect(historyPagePath(2)).toBe("/en-us/statushistoryapi/?serviceSlug=all&regionSlug=all&startDate=all&page=2");
  });
});

describe("spanOfReview (AL-271)", () => {
  const date = { year: 2026, month: 2, day: 18 };
  it("reads each form of the sentence of a span, with the parts that it does not give from the other end and the date of the item", () => {
    expect(spanOfReview("Between 10:03 UTC and 15:58 UTC on 29 September 2026, made up.", date)).toEqual({ start: Date.parse("2026-09-29T10:03:00Z"), end: Date.parse("2026-09-29T15:58:00Z") });
    expect(spanOfReview("Between 04:24 UTC on 29 May and 02:30 UTC on 30 May 2026, made up.", date)).toEqual({ start: Date.parse("2026-05-29T04:24:00Z"), end: Date.parse("2026-05-30T02:30:00Z") });
    expect(spanOfReview("Between approximately 16:53 UTC on 5 November 2025 and approximately 02:25 UTC on 6 November 2025, made up.", date)).toEqual({ start: Date.parse("2025-11-05T16:53:00Z"), end: Date.parse("2025-11-06T02:25:00Z") });
    expect(spanOfReview("Between 11:04 and 14:13 EST on 08 December 2025, made up.", date)).toEqual({ start: Date.parse("2025-12-08T16:04:00Z"), end: Date.parse("2025-12-08T19:13:00Z") });
    expect(spanOfReview("Between 13:37 and 16:52 UTC on 18 March, and again later, made up.", date)).toEqual({ start: Date.parse("2026-03-18T13:37:00Z"), end: Date.parse("2026-03-18T16:52:00Z") });
    expect(spanOfReview("Between 23:00 and 01:00 UTC, made up.", date)).toEqual({ start: Date.parse("2026-03-17T23:00:00Z"), end: Date.parse("2026-03-18T01:00:00Z") });
  });

  it("gives no span for a zone that can be two zones, an unknown month or another form", () => {
    expect(spanOfReview("Between 16:50 CST on 8 December 2025 and 02:00 CST on 9 December 2025, made up.", date)).toBeUndefined();
    expect(spanOfReview("Between 10:00 UTC on 1 Foo 2026 and 11:00 UTC on 1 Foo 2026, made up.", date)).toBeUndefined();
    expect(spanOfReview("On 1 March 2026, made up.", date)).toBeUndefined();
  });
});

describe("the regions and the kind of a review (AL-271)", () => {
  it("finds each region name once, and a name in a longer name does not count", () => {
    expect(regionsIn("Made up in North Central US, East US 2 and Southeast Asia, then again in East US 2")).toEqual(["North Central US", "East US 2", "Southeast Asia"]);
    expect(regionsIn("Made up in East US and Central US")).toEqual(["East US", "Central US"]);
    expect(regionsIn("Made up in multiple regions")).toEqual([]);
    expect(regionSlug("East US 2")).toBe("eastus2");
  });

  it("counts an incident of the network, the power or many services, and not of the management, a product or a separate cloud", () => {
    const stops = (title: string): boolean => stopsHost({ title });
    expect(stops("Network connectivity – Made-up loss in West US")).toBe(true);
    expect(stops("Multiple services – Made-up power/cooling fault in West US 2")).toBe(true);
    expect(stops("Made-up thermal event impacting multiple services – West Europe")).toBe(true);
    expect(stops("Multiple services – Made-up control plane fault in East US")).toBe(false);
    expect(stops("Virtual Machines and dependent services – Made-up service management fault")).toBe(false);
    expect(stops("Made-up AI service – Made-up errors in Sweden Central")).toBe(false);
    expect(stops("Network Connectivity – Made-up fault affecting Azure Government")).toBe(false);
  });
});

describe("the time of a read of a hostile page (AL-271)", () => {
  // A probe of the class of slow patterns: many marks with no close. A lazy pattern took a time of the square of the length.
  it("reads a page of many title marks with no close in linear time", () => {
    const page = 'class="row incident-history-header"' + 'incident-history-title">'.repeat(50_000);
    const start = performance.now();
    expect(readReviewPage(page)).toEqual({ listed: 1, skipped: 1, incidents: [] });
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
