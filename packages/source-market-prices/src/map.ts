/**
 * The map function of the price sources. One observation is one series with its past points. Each point of the past 28 days gives a reading.
 * A sharp move that reaches the newest point gives one report. The key of the report is the series and the first day of the move. Thus each new
 * point of the same move updates the same event.
 */

import { ageCanary, categoryOf, guardMap, kindLabel, reportId, type CanaryResult, type MapResult, type Observation, type Report } from "@mark1russell7/alerts";
import { isRecord, textOf } from "@mark1russell7/optional/read";

import { HISTORY_MS, type PriceProvider } from "./provider.ts";
import { episodeOf, type Episode, type Point } from "./rule.ts";
import { DAY_MS, type PriceSeries } from "./series.ts";

/** This function gives the start of a day in UTC. */
function dayStart(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

/** This function gives true for a point: a real day and a number. */
function isPoint(value: unknown): value is Point {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && Number.isFinite(dayStart(value[0])) && Number.isFinite(value[1]);
}

/** This function reads the body of one observation. A body in a different format gives `undefined`. */
export function readSeries(provider: PriceProvider, body: string): { readonly series: PriceSeries; readonly points: readonly Point[] } | undefined {
  const parsed: unknown = JSON.parse(body);
  const id = textOf(parsed, "series");
  const series = provider
    .requests(0)
    .flatMap((request) => request.series)
    .find((candidate) => candidate.id === id);
  const points = isRecord(parsed) ? parsed["points"] : undefined;
  return series !== undefined && Array.isArray(points) && points.length > 0 && points.every(isPoint) ? { series, points } : undefined;
}

/** This function maps one observation of a provider. It does not throw. A body that it does not understand gives a fatal problem. */
export const mapPrices: (provider: PriceProvider, observation: Observation) => MapResult = guardMap((provider, observation) => {
  const read = readSeries(provider, observation.body);
  if (read === undefined) return { reports: [], problems: [{ path: "", message: "the observation is not one price series of the source: the format changed", fatal: true }] };
  const { series, points } = read;
  const newest = points.at(-1) as Point;
  const since = dayStart(newest[0]) - HISTORY_MS;
  const readings = points
    .filter(([day]) => dayStart(day) > since)
    .map(([day, value]) => ({ source: provider.descriptor.id, measure: series.measure, series: series.id, at: dayStart(day), value, area: series.area, observation: observation.id }));
  const episode = episodeOf(points, series.rule);
  if (episode === "none") return { reports: [], problems: [], readings };
  if (episode === "no-start") return { reports: [], problems: [{ path: "points", message: "the sharp move is older than the history, so it gives no report", fatal: false, skipped: true }], readings };
  return { reports: [reportOf(provider, observation, series, newest, episode)], problems: [], readings };
});

/** This function gives the headline of a move, for example `Diesel in the United States: 4.10 USD a gallon, +9.3% in 4 weeks`. */
export function headlineOf(series: PriceSeries, value: number, change: number): string {
  const percent = change * 100;
  return `${series.title}: ${value.toFixed(series.digits)}${series.suffix}, ${percent < 0 ? "" : "+"}${percent.toFixed(1)}% in ${series.span}`;
}

/** This function gives the report of one sharp move. A move is minor, and a strong move is moderate: a price is not a danger to a life. */
function reportOf(provider: PriceProvider, observation: Observation, series: PriceSeries, [day, value]: Point, episode: Episode): Report {
  const key = `${series.id}/${episode.first}`;
  // The provider publishes the price after its day starts. The report has no time later than its fetch.
  const sent = Math.min(dayStart(day) + DAY_MS, observation.fetched);
  return {
    id: reportId({ source: provider.descriptor.id, key, version: observation.id }),
    source: provider.descriptor.id,
    origin: provider.descriptor.origins[0] as string,
    key,
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: series.kind, label: kindLabel(series.kind) },
    categories: [categoryOf(series.kind)],
    severity: episode.strong ? "moderate" : "minor",
    urgency: "unknown",
    certainty: "observed",
    response: ["monitor"],
    sent,
    received: observation.fetched,
    effective: sent,
    onset: dayStart(episode.first),
    expires: dayStart(day) + series.life,
    areas: series.areas,
    about: series.about,
    sender: provider.sender,
    headline: headlineOf(series, value, episode.change),
    web: provider.page,
    observation: observation.id,
    parameters: { series: [series.id], day: [day], since: [episode.first] },
  };
}

/** This function checks the age of the newest price. A provider that repeats old prices fails the check. No observation gives no result. */
export function checkPrices(provider: PriceProvider, observations: readonly Observation[]): CanaryResult | undefined {
  let oldest: { readonly day: number; readonly fetched: number; readonly age: number } | undefined;
  for (const observation of observations) {
    const text = readSeries(provider, observation.body)?.points.at(-1)?.[0];
    if (text === undefined) continue;
    const day = dayStart(text);
    const age = observation.fetched - day;
    if (oldest === undefined || age > oldest.age) oldest = { day, fetched: observation.fetched, age };
  }
  if (oldest === undefined) return undefined;
  return ageCanary({ item: `the oldest of the newest prices is of ${new Date(oldest.day).toISOString().slice(0, 10)}`, newest: oldest.day, fetched: oldest.fetched, limit: provider.maxAge });
}
