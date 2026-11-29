/**
 * The map function of the trade halts of Nasdaq Trader. The fetch gives one observation for each halt of a single
 * security and one for each market-wide circuit breaker. Each observation gives one report.
 *
 * The key of a security halt is its symbol, its halt date and its halt time. The key of a breaker is its halt date and
 * the minute of its halt. The version of the report is the id of the observation. Thus a new resumption time gives a new
 * version of the same report, and the merge keeps one incident.
 */

import { categoryOf, kindLabel, reportId, type MapProblem, type MapResult, type Observation, type Report, type Severity, type SourceId, type SubjectSystem } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";

import { classOf, codeText, type CodeClass, type ReasonCode } from "./codes.ts";
import type { RawItem } from "./feed.ts";
import { readHalt, type Halt } from "./halt.ts";

/** The id of the source. */
export const SOURCE_ID = "nasdaq-halts" as SourceId;

/** The origin of the reports: Nasdaq. */
export const HALTS_ORIGIN = "nasdaq";

/** The page of the trade halts. The web link of each report goes to it. */
export const HALTS_PAGE = "https://www.nasdaqtrader.com/Trader.aspx?id=TradeHalts";

/** The system of the subject of a security halt: the symbol of the security. */
export const TICKER_SYSTEM: SubjectSystem = "ticker";

/** The kind of the reports of each class of code. */
export const KIND_OF_CLASS: Readonly<Record<CodeClass, string>> = {
  marketwide: "market.halt.marketwide",
  suspension: "market.halt.suspension",
  security: "market.halt.security",
};

/**
 * This function gives the severity of a halt. A level 3 breaker closes the US equity markets for the day, so it is
 * extreme. A breaker of level 1 or 2, or one carried over from the day before, is severe. Each other code is minor:
 * a halt of one security is personal only to its holders, and the map knows no holdings.
 */
export function severityOf(code: ReasonCode): Severity {
  if (code.kind !== "known" || code.facts.class !== "marketwide" || code.facts.resumption) return "minor";
  return code.facts.level === 3 ? "extreme" : "severe";
}

/** This function maps one observation. It does not throw. A body that it does not understand gives a fatal problem. */
export function mapObservation(observation: Observation): MapResult {
  try {
    return mapOrThrow(observation);
  } catch (error) {
    return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
  }
}

/** This function maps one observation, and can throw. `mapObservation` catches each error. */
function mapOrThrow(observation: Observation): MapResult {
  let body: unknown;
  try {
    body = JSON.parse(observation.body);
  } catch {
    return { reports: [], problems: [{ path: "", message: "the body is not JSON", fatal: true }] };
  }
  if (!isRecord(body) || (body["scope"] !== "security" && body["scope"] !== "market-wide") || !isRecord(body["item"])) {
    return { reports: [], problems: [{ path: "", message: "the observation is not one halt of Nasdaq Trader: the format changed", fatal: true }] };
  }
  const scope = body["scope"];
  const read = readHalt(body["item"] as RawItem, scope);
  if (read.halt === undefined) return { reports: [], problems: read.problems };
  return { reports: [reportOf(observation, read.halt, scope)], problems: read.problems as readonly MapProblem[] };
}

/** This function gives the key of a halt. */
export function haltKey(halt: Halt, scope: "security" | "market-wide"): string {
  return scope === "security" ? `${halt.symbol ?? ""}/${halt.haltDate}/${halt.haltTime}` : `market-wide/${halt.haltDate} ${halt.haltTime.slice(0, 5)}`;
}

/** This function gives the headline of a halt. */
function headlineOf(halt: Halt, scope: "security" | "market-wide"): string {
  const reason = halt.reason.kind === "known" ? halt.reason.facts.meaning : halt.reason.kind === "other" ? `code ${halt.reason.raw}` : "no reason given";
  if (scope === "market-wide") return `US equity markets: ${reason}`;
  const name = halt.issueName === undefined ? "" : ` (${halt.issueName})`;
  return `Trading halt of ${halt.symbol ?? ""}${name}: ${reason}`;
}

/**
 * This function gives the report of one valid halt. A resumption code gives the times of the resumption, and the halt
 * stays until the trades start again. Thus the report ends at the field `expires`, not at its code.
 */
function reportOf(observation: Observation, halt: Halt, scope: "security" | "market-wide"): Report {
  const key = haltKey(halt, scope);
  const kind = KIND_OF_CLASS[scope === "market-wide" ? "marketwide" : classOf(halt.reason)];
  const ended = halt.tradesResume;
  const code = codeText(halt.reason);
  return {
    id: reportId({ source: SOURCE_ID, key, version: observation.id }),
    source: SOURCE_ID,
    origin: HALTS_ORIGIN,
    key,
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: kind, label: kindLabel(kind) },
    categories: [categoryOf(kind)],
    severity: severityOf(halt.reason),
    urgency: "immediate",
    certainty: "observed",
    response: ["monitor"],
    sent: halt.halted,
    received: observation.fetched,
    effective: halt.halted,
    ...(ended === undefined ? {} : { expires: ended, ends: ended }),
    areas: [],
    about: scope === "security" && halt.symbol !== undefined ? [{ system: TICKER_SYSTEM, id: halt.symbol, ...(halt.issueName === undefined ? {} : { label: halt.issueName }) }] : [],
    sender: "Nasdaq Trader",
    headline: headlineOf(halt, scope),
    web: HALTS_PAGE,
    observation: observation.id,
    parameters: Object.fromEntries(
      Object.entries({ code: code === "" ? [] : [code], market: halt.market === undefined ? [] : [halt.market], pauseThresholdPrice: halt.pauseThresholdPrice === undefined ? [] : [halt.pauseThresholdPrice] }).filter(([, values]) => values.length > 0),
    ),
  };
}
