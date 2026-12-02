import { describe, expect, it } from "vitest";

import { observationId, reportId, type Observation } from "@mark1russell7/alerts";
import type { NewsItem, NewsReading } from "@mark1russell7/alerts-news-reader";

import { newsBody } from "./body.ts";
import { NOW } from "./fixtures.ts";
import { certaintyOf, mapObservation, NEWS_CREDIT, NEWS_RADIUS_KM, REPORT_LIFE_MS, SOURCE_ID } from "./map.ts";

const ITEM: NewsItem = { id: "0123456789abcdef", title: "Flash flooding closes roads in a river valley town", url: "https://news.example/flood", published: NOW - 900_000, language: "en", feed: "gdelt-doc" };
const READING: NewsReading = { item: ITEM.id, kind: "met.flood.flash", place: "a river valley town", point: [20.25, 10.5], probability: 0.9, decider: "small", reason: "roads closed by water" };
const TRACE = { mode: "ladder", rules: { action: "flag", kind: "met.flood.flash", score: 4, tone: 0, probability: 0.4 }, steps: [], capped: false, cost: 0 } as const;

function observe(body: string): Observation {
  const contentType = "application/json";
  return { id: observationId({ source: SOURCE_ID, contentType, body }), source: SOURCE_ID, fetched: NOW, contentType, body, transport: { latency: 0 } };
}

const mapReading = (reading: Partial<NewsReading> & Record<string, unknown>) => mapObservation(observe(newsBody({ item: ITEM, reading: { ...READING, ...reading } as NewsReading, trace: TRACE })));

describe("mapObservation", () => {
  it("gives one report in a circle at the point of the reading", () => {
    const result = mapReading({});
    expect(result.problems).toEqual([]);
    const report = result.reports[0]!;
    expect(report).toMatchObject({
      id: reportId({ source: SOURCE_ID, key: ITEM.id, sent: ITEM.published }),
      source: SOURCE_ID,
      origin: "news-media",
      key: ITEM.id,
      kind: { code: "met.flood.flash" },
      categories: ["met"],
      urgency: "past",
      certainty: "likely",
      sent: ITEM.published,
      received: NOW,
      expires: ITEM.published + REPORT_LIFE_MS,
      areas: [{ type: "circle", center: [20.25, 10.5], radiusKm: NEWS_RADIUS_KM }],
      web: ITEM.url,
    });
    expect(report.headline).toMatch(/ in a river valley town$/);
    expect(report.parameters["credit"]).toEqual([NEWS_CREDIT]);
  });

  it("gives the certainty from the probability, and never observed", () => {
    expect(mapReading({ probability: 0.49 }).reports[0]?.certainty).toBe("possible");
    expect(mapReading({ probability: 0.5 }).reports[0]?.certainty).toBe("likely");
    expect([0, 0.3, 0.5, 1].map(certaintyOf)).toEqual(["possible", "possible", "likely", "likely"]);
  });

  it("gives no report and a problem that is not fatal for a reading with no point", () => {
    const { point: _point, ...noPoint } = READING;
    const result = mapObservation(observe(newsBody({ item: ITEM, reading: noPoint, trace: TRACE })));
    expect(result.reports).toEqual([]);
    expect(result.problems).toEqual([{ path: "reading.point", message: "no place: the reading has no point", fatal: false }]);
  });

  it("gives a fatal problem for a bad body, and does not throw", () => {
    expect(mapObservation(observe("not json")).problems).toEqual([{ path: "", message: "the body is not JSON", fatal: true }]);
    const missing = mapObservation(observe(JSON.stringify({ item: ITEM })));
    expect(missing.reports).toEqual([]);
    expect(missing.problems[0]).toMatchObject({ path: "$.reading", fatal: true });
    expect(mapReading({ kind: "met.made-up" }).problems[0]).toMatchObject({ path: "reading.kind", fatal: true });
    expect(mapReading({ point: [400, 10] }).problems[0]).toMatchObject({ path: "reading.point", fatal: true });
  });

  it("gives no report and no problem for a head", () => {
    expect(mapObservation(observe(JSON.stringify({ head: "gdelt-doc", articles: 0, read: 0, kept: 0, newest: null })))).toEqual({ reports: [], problems: [] });
  });
});
