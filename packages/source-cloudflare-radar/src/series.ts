/**
 * The series of Cloudflare Radar. Two series give the volume of the attacks: on the application layer and on the network
 * layers. One series gives the share of the DNS answers with the code `SERVFAIL`. Each series has one value for each hour of
 * the last 7 days, for the whole Earth.
 *
 * A burst is a run of hours above a multiple of the normal level, and the run holds the last whole hour. The normal level
 * is the median of the series. A burst of attacks gives one report of `cyber.ddos`. A rise of the DNS failures gives one
 * report of `infra.internet.dns-cdn`. A series with no burst gives no report. The report has no area and no subject: the
 * series names no target. A person gets it when the person names its kind.
 *
 * Radar scales the volume of the attacks to the highest value of the answer. Thus two answers have different scales, and
 * the map compares only the values of one answer.
 */

import { Problems, type Duration, type Instant, type MapResult, type Observation, type Severity, type SourceId } from "@mark1russell7/alerts";
import { isRecord, timeOf, type Fields } from "@mark1russell7/optional/read";
import { median } from "@mark1russell7/rigor-statistics";
import { errorMessage } from "@mark1russell7/text";

import { ATTACKS_L3_SOURCE, ATTACKS_L7_SOURCE, ATTACKS_PAGE, DDOS_KIND, DNS_KIND, DNS_PAGE, DNS_SOURCE } from "./feed.ts";
import { reportOf } from "./map.ts";

/** The field of the values of a series with one value for each time. */
export const VOLUME_FIELD = "values";

/** The field of the share of the DNS answers that tell of a failure of a name server. */
export const FAILURE_FIELD = "SERVFAIL";

/** The step of each series. */
export const HOUR: Duration = 3_600_000;

/** The fewest whole hours that give a normal level. */
export const SERIES_SAMPLES = 72;

/** The longest age of the last whole hour. An older series tells nothing of the present. */
export const SERIES_STALE: Duration = 12 * HOUR;

/** The normalizations whose values keep their ratios. The values of `MIN_MAX` and of the changes do not keep them. */
export const RATIO_NORMALIZATIONS: readonly string[] = ["MIN0_MAX", "RAW_VALUES", "PERCENTAGE"];

/** The rule of the burst of one series. */
export interface BurstRule {
  readonly source: SourceId;
  readonly kind: string;
  /** The multiple of the normal level that starts a burst. */
  readonly ratio: number;
  /** The multiple of the normal level that makes a burst moderate. */
  readonly large: number;
  /** The smallest rise above the normal level, in the unit of the series. */
  readonly rise: number;
  /** The words of the burst in a headline. */
  readonly words: string;
  readonly web: string;
}

/** The rule of each series. The first values are a choice, and the observe mode of a new source gives their measure. */
export const BURST_RULES: Readonly<Record<"attacks-l7" | "attacks-l3" | "dns", BurstRule>> = {
  "attacks-l7": { source: ATTACKS_L7_SOURCE, kind: DDOS_KIND, ratio: 3, large: 10, rise: 0, words: "a burst of attacks on web sites (layer 7)", web: ATTACKS_PAGE },
  "attacks-l3": { source: ATTACKS_L3_SOURCE, kind: DDOS_KIND, ratio: 3, large: 10, rise: 0, words: "a burst of attacks on networks (layers 3 and 4)", web: ATTACKS_PAGE },
  dns: { source: DNS_SOURCE, kind: DNS_KIND, ratio: 2, large: 5, rise: 2, words: "a rise of the DNS failures", web: DNS_PAGE },
};

/** The body of one series: the values of each hour, from the first time. */
export interface SeriesBody {
  readonly normalization: string;
  /** The end of the data. The last hour is whole only when it ends at this time or before. */
  readonly end: string;
  readonly timestamps: readonly string[];
  /** The values as the API gives them: texts of decimal numbers. */
  readonly values: readonly string[];
}

/** This function gives the texts of a list, or `undefined` when one value is not a text. */
function allTexts(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((each) => typeof each === "string") ? (value as readonly string[]) : undefined;
}

/**
 * This function gives the body of a series from the field `result` of an answer. The body keeps only the values that the
 * map reads. An answer with no such series gives `undefined`.
 */
export function seriesBody(result: Fields, field: string): string | undefined {
  const meta = result["meta"];
  const series = result["serie_0"];
  if (!isRecord(meta) || !isRecord(series) || typeof meta["normalization"] !== "string") return undefined;
  const ranges = meta["dateRange"];
  const range: unknown = Array.isArray(ranges) ? ranges[0] : undefined;
  const end = isRecord(range) ? range["endTime"] : undefined;
  const timestamps = allTexts(series["timestamps"]);
  const values = allTexts(series[field]);
  if (typeof end !== "string" || timestamps === undefined || values === undefined || timestamps.length !== values.length) return undefined;
  const body: SeriesBody = { normalization: meta["normalization"], end, timestamps, values };
  return JSON.stringify(body);
}

/** One value of a series, for one whole hour. */
export interface HourValue {
  readonly at: Instant;
  readonly value: number;
}

/** A burst that is live at the end of a series. */
export interface Burst {
  /** The start of the first hour of the burst. */
  readonly start: Instant;
  /** The normal level: the median of the series. */
  readonly normal: number;
  /** The highest value of the burst. */
  readonly peak: number;
  /** The count of hours of the burst. */
  readonly hours: number;
}

/** The read of a series: its live burst, no burst, or no read. */
export type BurstRead = { readonly kind: "burst"; readonly burst: Burst } | { readonly kind: "normal" } | { readonly kind: "no-read" };

/**
 * This function finds the burst that holds the last hour of a series. The hours come in the order of their times. A series
 * with fewer than `SERIES_SAMPLES` hours or with a normal level of 0 gives no read. An hour that is absent ends the run.
 */
export function burstOf(hours: readonly HourValue[], rule: Pick<BurstRule, "ratio" | "rise">): BurstRead {
  if (hours.length < SERIES_SAMPLES) return { kind: "no-read" };
  const normal = median(hours.map((hour) => hour.value));
  if (!(normal > 0)) return { kind: "no-read" };
  const high = (hour: HourValue): boolean => hour.value >= rule.ratio * normal && hour.value - normal >= rule.rise;
  let first = hours.length;
  while (first > 0 && high(hours[first - 1]!) && (first === hours.length || hours[first]!.at - hours[first - 1]!.at === HOUR)) first -= 1;
  const run = hours.slice(first);
  if (run.length === 0) return { kind: "normal" };
  return { kind: "burst", burst: { start: run[0]!.at, normal, peak: run.reduce((most, hour) => Math.max(most, hour.value), 0), hours: run.length } };
}

/** This function gives the whole hours of a body, in the order of their times. A value that is not a number gives a problem. */
function hoursOf(body: Fields, end: Instant, problems: Problems): readonly HourValue[] {
  const timestamps = allTexts(body["timestamps"]) ?? [];
  const values = allTexts(body["values"]) ?? [];
  const hours: HourValue[] = [];
  timestamps.forEach((text, index) => {
    const at = timeOf({ at: text }, "at");
    const raw = values[index];
    const value = raw === undefined || raw.trim() === "" ? Number.NaN : Number(raw);
    if (at === undefined || !Number.isFinite(value) || value < 0) problems.add(`values[${index}]`, "the hour has no time or no value: the map does not use it");
    else if (at + HOUR <= end) hours.push({ at, value });
  });
  return hours.sort((a, b) => a.at - b.at);
}

/** This function gives a number with two digits after the point. */
const round = (value: number): string => String(Math.round(value * 100) / 100);

/** This function makes the map function of a series. The map function does not throw. */
export function mapSeries(list: keyof typeof BURST_RULES): (observation: Observation) => MapResult {
  const rule = BURST_RULES[list];
  return (observation) => {
    try {
      return seriesResult(observation, list, rule);
    } catch (error) {
      return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
    }
  };
}

/** This function gives the report of the burst of one series, or no report. */
function seriesResult(observation: Observation, list: string, rule: BurstRule): MapResult {
  const problems = new Problems();
  let body: unknown;
  try {
    body = JSON.parse(observation.body);
  } catch {
    return { reports: [], problems: [{ path: "", message: "the body is not JSON", fatal: true }] };
  }
  const end = isRecord(body) ? timeOf(body, "end") : undefined;
  if (!isRecord(body) || end === undefined || typeof body["normalization"] !== "string") {
    return { reports: [], problems: [{ path: "", message: "the observation is not one series of Cloudflare Radar: the format changed", fatal: true }] };
  }
  const normalization = body["normalization"];
  if (!RATIO_NORMALIZATIONS.includes(normalization)) {
    problems.add("normalization", `the normalization ${normalization} does not keep the ratios of the values: the map makes no report`, "fatal");
    return { reports: [], problems: problems.list };
  }
  const hours = hoursOf(body, end, problems);
  const last = hours.at(-1);
  if (last !== undefined && observation.fetched - (last.at + HOUR) > SERIES_STALE) {
    problems.add("end", "the last hour of the series is too old: the map makes no report");
    return { reports: [], problems: problems.list };
  }
  const read = burstOf(hours, rule);
  if (read.kind === "no-read") problems.add("values", `the series has too few hours (${hours.length}) or no normal level: the map makes no report`);
  if (read.kind !== "burst") return { reports: [], problems: problems.list };
  const { start, normal, peak, hours: count } = read.burst;
  const ratio = peak / normal;
  const severity: Severity = ratio >= rule.large ? "moderate" : "minor";
  const report = reportOf(observation, {
    source: rule.source,
    key: `${list}/${new Date(start).toISOString()}`,
    sent: start,
    ends: undefined,
    kind: rule.kind,
    severity,
    // The series is a sample of the traffic of one provider.
    certainty: "likely",
    // The normal level moves with the week, so the start of one burst can move by an hour. The day keeps the burst in one incident.
    correlation: [{ system: rule.source, id: new Date(start).toISOString().slice(0, 10) }],
    areas: [],
    areaText: undefined,
    about: [],
    headline: `Cloudflare Radar: ${rule.words}: ${round(ratio)} times the normal level`,
    description: `The highest hour is ${round(ratio)} times the median hour of the last 7 days. The burst has ${count} ${count === 1 ? "hour" : "hours"} at this time.`,
    web: rule.web,
    parameters: { ratio: [round(ratio)], hours: [String(count)], normalization: [normalization] },
  });
  return { reports: [report], problems: problems.list };
}
