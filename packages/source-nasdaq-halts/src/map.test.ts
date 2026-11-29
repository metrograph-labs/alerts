import { readFileSync } from "node:fs";
import type { Observation } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";

import { bodiesOf } from "./bodies.ts";
import { readReasonCode } from "./codes.ts";
import { readHaltsFeed, type RawItem } from "./feed.ts";
import { readAnswer } from "./fetch.ts";
import { readHalt } from "./halt.ts";
import { haltKey, mapObservation, severityOf } from "./map.ts";

/** The real feed (`fixtures/README.md`). */
const FEED = readFileSync(new URL("../fixtures/tradehalts-20261129T005142Z.xml", import.meta.url), "utf8");
const URL_OF_FEED = "https://www.nasdaqtrader.com/rss.aspx?feed=tradehalts";
const FETCHED = Date.parse("2026-11-29T00:51:59Z");

/** This function gives the observations of one body of the feed. */
function observationsOf(body: string): readonly Observation[] {
  const read = readAnswer({ status: 200, statusText: "", headers: {}, body }, URL_OF_FEED, FETCHED, 5);
  if (read === undefined) throw new Error("the body is not a feed");
  return read.observations;
}

/** This function gives the reports of the observations of one body. */
function reportsOf(body: string) {
  return observationsOf(body).flatMap((observation) => mapObservation(observation).reports);
}

/** This function makes a feed of items with no copy of the text of Nasdaq. */
function feedOf(items: readonly RawItem[]): string {
  const fields = (item: RawItem) =>
    Object.entries(item)
      .map(([name, value]) => `<ndaq:${name}>${value}</ndaq:${name}>`)
      .join("");
  return `<?xml version="1.0"?><rss version="2.0" xmlns:ndaq="http://www.nasdaqtrader.com/"><channel><title>t</title><ndaq:numItems>${String(items.length)}</ndaq:numItems>${items
    .map((item) => `<item><title>t</title>${fields(item)}</item>`)
    .join("")}</channel></rss>`;
}

describe("the real feed", () => {
  it("gives one report for each of its 27 items, each with its symbol as the subject", () => {
    const feed = readHaltsFeed(FEED);
    expect(feed.ok && feed.items.length).toBe(27);
    expect(feed.ok && feed.declared).toBe(27);
    const reports = reportsOf(FEED);
    expect(reports).toHaveLength(27);
    expect(new Set(reports.map((report) => report.key)).size).toBe(27);
    for (const report of reports) {
      expect(report.areas).toEqual([]);
      expect(report.about).toHaveLength(1);
      expect(report.about[0]!.system).toBe("ticker");
      expect(report.severity).toBe("minor");
      expect(report.expires).toBeUndefined();
    }
  });

  it("reads the halt time as a wall time in the market time zone, in winter and in summer", () => {
    const reports = reportsOf(FEED);
    const of = (symbol: string) => reports.find((report) => report.about[0]?.id === symbol)!;
    expect(new Date(of("CHAI").sent).toISOString()).toBe("2026-11-27T21:50:00.000Z");
    expect(of("CHAI").key).toBe("CHAI/2026-11-27/16:50:00.000");
    expect(new Date(of("HCHL").sent).toISOString()).toBe("2026-06-11T23:50:00.000Z");
    expect(new Date(of("SVA").sent).toISOString()).toBe("2019-02-22T21:02:01.000Z");
  });

  it("gives the kind of each class of code", () => {
    const reports = reportsOf(FEED);
    const of = (symbol: string) => reports.find((report) => report.about[0]?.id === symbol)!;
    expect(of("CHAI").kind.code).toBe("market.halt.security");
    expect(of("BBAI.W").kind.code).toBe("market.halt.suspension");
    expect(of("BBAI.W").parameters).toEqual({ code: ["H11"], market: ["NYSE"] });
    expect(of("CHAI").categories).toEqual(["market"]);
  });

  it("gives the same observation ids and report ids for the same feed", () => {
    expect(observationsOf(FEED).map((observation) => observation.id)).toEqual(observationsOf(FEED).map((observation) => observation.id));
    expect(reportsOf(FEED).map((report) => report.id)).toEqual(reportsOf(FEED).map((report) => report.id));
  });
});

describe("a market-wide circuit breaker", () => {
  const breaker: RawItem[] = [
    { HaltDate: "04/07/2027", HaltTime: "09:34:12.000", IssueSymbol: "AAA", IssueName: "A Corp", Market: "NASDAQ", ReasonCode: "MWC1" },
    { HaltDate: "04/07/2027", HaltTime: "09:34:12.000", IssueSymbol: "BBB", IssueName: "B Corp", Market: "NYSE", ReasonCode: "MWC1" },
    { HaltDate: "04/07/2027", HaltTime: "11:02:00.000", IssueSymbol: "CCC", Market: "NASDAQ", ReasonCode: "MWC3" },
  ];

  it("gives one report for each date and minute, with no symbol", () => {
    const reports = reportsOf(feedOf(breaker));
    expect(reports.map((report) => report.key)).toEqual(["market-wide/2027-04-07 09:34", "market-wide/2027-04-07 11:02"]);
    expect(reports.map((report) => report.severity)).toEqual(["severe", "extreme"]);
    for (const report of reports) {
      expect(report.kind.code).toBe("market.halt.marketwide");
      expect(report.about).toEqual([]);
      expect(JSON.stringify(report)).not.toMatch(/AAA|BBB|CCC|Corp/);
    }
  });

  it("keeps its report id when the list of the securities changes", () => {
    const one = reportsOf(feedOf(breaker.slice(0, 1)))[0]!;
    const two = reportsOf(feedOf(breaker.slice(0, 2)))[0]!;
    expect(two.id).toBe(one.id);
  });

  it("ends only when each item of the group has a resumption trade time", () => {
    const resumed = (item: RawItem): RawItem => ({ ...item, ResumptionDate: "04/07/2027", ResumptionQuoteTime: "09:49:12", ResumptionTradeTime: "09:49:12" });
    const half = reportsOf(feedOf([resumed(breaker[0]!), breaker[1]!]))[0]!;
    expect(half.expires).toBeUndefined();
    const whole = reportsOf(feedOf([resumed(breaker[0]!), resumed(breaker[1]!)]))[0]!;
    expect(new Date(whole.expires!).toISOString()).toBe("2027-04-07T13:49:12.000Z");
    expect(whole.key).toBe(half.key);
    expect(whole.id).not.toBe(half.id);
  });
});

describe("a resumption", () => {
  it("gives a new version of the same report that ends when the trades start again", () => {
    const halted: RawItem = { HaltDate: "11/27/2026", HaltTime: "16:50:00.000", IssueSymbol: "AAA", Market: "NASDAQ", ReasonCode: "T1" };
    const resumes: RawItem = { ...halted, ReasonCode: "T3", ResumptionDate: "11/30/2026", ResumptionQuoteTime: "09:30:00", ResumptionTradeTime: "09:35:00" };
    const [before] = reportsOf(feedOf([halted]));
    const [after] = reportsOf(feedOf([resumes]));
    expect(after!.key).toBe(before!.key);
    expect(after!.id).not.toBe(before!.id);
    expect(new Date(after!.expires!).toISOString()).toBe("2026-11-30T14:35:00.000Z");
    expect(after!.ends).toBe(after!.expires);
    expect(after!.response).toEqual(["monitor"]);
  });

  it("keeps the halt open and gives a lossy problem for a resumption time with no valid date", () => {
    const read = readHalt({ HaltDate: "11/27/2026", HaltTime: "16:50:00", IssueSymbol: "AAA", ReasonCode: "T3", ResumptionDate: "13/45/2026", ResumptionTradeTime: "09:35:00" }, "security");
    expect(read.halt?.tradesResume).toBeUndefined();
    expect(read.problems.every((problem) => !problem.fatal && problem.lossy === true)).toBe(true);
    expect(read.problems.map((problem) => problem.path)).toEqual(["ResumptionDate", "ResumptionTradeTime"]);
  });
});

describe("the codes and the severity", () => {
  it("gives the severity of each class of code", () => {
    expect(severityOf(readReasonCode("MWC3"))).toBe("extreme");
    expect(severityOf(readReasonCode("MWC2"))).toBe("severe");
    expect(severityOf(readReasonCode("mwc1"))).toBe("severe");
    expect(severityOf(readReasonCode("MWC0"))).toBe("severe");
    expect(severityOf(readReasonCode("MWCQ"))).toBe("minor");
    expect(severityOf(readReasonCode("H10"))).toBe("minor");
    expect(severityOf(readReasonCode("ZZ9"))).toBe("minor");
    expect(severityOf(readReasonCode(" "))).toBe("minor");
  });

  it("keeps an unknown code with its text and a problem that is not fatal", () => {
    const [observation] = observationsOf(feedOf([{ HaltDate: "11/27/2026", HaltTime: "16:50:00", IssueSymbol: "AAA", ReasonCode: "ZZ9" }]));
    const result = mapObservation(observation!);
    expect(result.reports).toHaveLength(1);
    expect(result.reports[0]!.kind.code).toBe("market.halt.security");
    expect(result.reports[0]!.headline).toBe("Trading halt of AAA: code ZZ9");
    expect(result.problems).toEqual([{ path: "ReasonCode", message: 'the reason code "ZZ9" is not on the page of the halt codes', fatal: false }]);
  });
});

describe("the bad items", () => {
  it("gives a fatal problem and no report for a security with no symbol or a bad date", () => {
    const bodies = bodiesOf([{ HaltDate: "11/27/2026", HaltTime: "16:50:00", ReasonCode: "T1" }]);
    expect(bodies[0]!.scope).toBe("security");
    const [noSymbol, badDate] = observationsOf(
      feedOf([
        { HaltDate: "11/27/2026", HaltTime: "16:50:00", ReasonCode: "T1" },
        { HaltDate: "2026-11-27", HaltTime: "16:50:00", IssueSymbol: "AAA", ReasonCode: "T1" },
      ]),
    );
    for (const observation of [noSymbol!, badDate!]) {
      const result = mapObservation(observation);
      expect(result.reports).toEqual([]);
      expect(result.problems.some((problem) => problem.fatal)).toBe(true);
    }
  });

  it("gives a fatal problem for a body that is not a halt", () => {
    const [observation] = observationsOf(FEED);
    expect(mapObservation({ ...observation!, body: "{}" }).problems[0]!.fatal).toBe(true);
    expect(mapObservation({ ...observation!, body: "<rss/>" }).problems[0]!.message).toBe("the body is not JSON");
  });

  it("gives a key with no symbol for a market-wide halt", () => {
    const read = readHalt({ HaltDate: "04/07/2027", HaltTime: "09:34:12", IssueSymbol: "AAA", ReasonCode: "MWC1" }, "market-wide");
    expect(read.halt?.symbol).toBeUndefined();
    expect(haltKey(read.halt!, "market-wide")).toBe("market-wide/2027-04-07 09:34");
  });
});
