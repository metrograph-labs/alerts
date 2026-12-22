/**
 * The map function of the source of Manifold. One observation is one signal of one market, and it gives one report. Manifold uses play money,
 * so a price tells what its traders think, and it does not tell a fact. The certainty of a move is thus `possible`.
 */

import { categoryOf, kindLabel, reportId, type Certainty, type Instant, type MapResult, type Observation, type Report, type SourceId } from "@mark1russell7/alerts";
import { numberOf, textOf } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";

import { HOUR_MS, NEW_MS, RESOLUTION_MS } from "./market.ts";

/** The id of the source. */
export const SOURCE_ID = "manifold" as SourceId;

/** The origin of the reports. */
export const MANIFOLD_ORIGIN = "manifold";

/** The kinds of the reports, by the type of the signal. */
export const SIGNAL_KINDS = { new: "market.prediction.new", resolution: "market.prediction.resolution", move: "market.prediction.move" } as const;

/** The life of the report of a move: 24 hours. */
export const MOVE_LIFE_MS: number = 24 * HOUR_MS;

/** The body of one observation. The body of a signal does not change from fetch to fetch. */
export type SignalBody = { readonly id: string; readonly question: string; readonly url: string } & (
  | { readonly signal: "new"; readonly at: Instant }
  | { readonly signal: "resolution"; readonly at: Instant; readonly resolution: string }
  | { readonly signal: "move"; readonly at: Instant; readonly probability: number; readonly from: number; readonly since: Instant }
);

/** This function maps one observation. It does not throw. A body that it does not understand gives a fatal problem. */
export function mapObservation(observation: Observation): MapResult {
  try {
    const signal = readSignal(JSON.parse(observation.body));
    if (signal === undefined) return { reports: [], problems: [{ path: "", message: "the observation is not one signal of a market: the format changed", fatal: true }] };
    return { reports: [reportOf(observation, signal)], problems: [] };
  } catch (error) {
    return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
  }
}

/** This function reads the body of one observation. */
export function readSignal(body: unknown): SignalBody | undefined {
  const [signal, id, question, url, at] = [textOf(body, "signal"), textOf(body, "id"), textOf(body, "question"), textOf(body, "url"), numberOf(body, "at")];
  if (id === undefined || question === undefined || url === undefined || at === undefined) return undefined;
  const base = { id, question, url, at };
  if (signal === "new") return { ...base, signal };
  if (signal === "resolution") {
    const resolution = textOf(body, "resolution");
    return resolution === undefined ? undefined : { ...base, signal, resolution };
  }
  const [probability, from, since] = [numberOf(body, "probability"), numberOf(body, "from"), numberOf(body, "since")];
  return signal !== "move" || probability === undefined || from === undefined || since === undefined ? undefined : { ...base, signal, probability, from, since };
}

/** This function gives a probability as a percentage. */
function percent(probability: number): string {
  return `${String(Math.round(probability * 100))}%`;
}

/** The parts of a report that change with the type of its signal. */
interface SignalParts {
  readonly key: string;
  readonly headline: string;
  readonly life: number;
  readonly certainty: Certainty;
  readonly parameters: Report["parameters"];
}

/** This function gives the parts of a signal. */
export function partsOf(signal: SignalBody): SignalParts {
  switch (signal.signal) {
    case "new":
      return { key: `${signal.id}/new`, headline: `New market: ${signal.question}`, life: NEW_MS, certainty: "unknown", parameters: {} };
    case "resolution":
      return { key: `${signal.id}/resolution`, headline: `${signal.question} Result: ${signal.resolution}`, life: RESOLUTION_MS, certainty: "likely", parameters: { resolution: [signal.resolution] } };
    case "move": {
      const hours = Math.max(1, Math.round((signal.at - signal.since) / HOUR_MS));
      return {
        key: `${signal.id}/move/${String(signal.at)}`,
        headline: `${signal.question} ${percent(signal.probability)}, from ${percent(signal.from)} in ${String(hours)} h`,
        life: MOVE_LIFE_MS,
        certainty: "possible",
        parameters: { probability: [String(signal.probability)], from: [String(signal.from)] },
      };
    }
  }
}

/** This function gives the report of one signal. A signal is minor. It has no area, and its subject is the market. */
function reportOf(observation: Observation, signal: SignalBody): Report {
  const { key, headline, life, certainty, parameters } = partsOf(signal);
  const kind = SIGNAL_KINDS[signal.signal];
  return {
    id: reportId({ source: SOURCE_ID, key, version: observation.id }),
    source: SOURCE_ID,
    origin: MANIFOLD_ORIGIN,
    key,
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: kind, label: kindLabel(kind) },
    categories: [categoryOf(kind)],
    severity: "minor",
    urgency: "unknown",
    certainty,
    response: ["monitor"],
    sent: signal.at,
    received: observation.fetched,
    effective: signal.at,
    expires: signal.at + life,
    areas: [],
    about: [{ system: "manifold", id: signal.id, label: signal.question }],
    sender: "Manifold",
    headline,
    ...(signal.url.startsWith("https://manifold.markets/") ? { web: signal.url } : {}),
    observation: observation.id,
    parameters,
  };
}
