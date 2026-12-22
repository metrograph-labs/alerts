/**
 * The markets of Manifold and the three signals that the source reads from them. The signals are a new market with many traders,
 * the resolution of a market, and a large move of a probability. The limits are a first choice for the observe mode.
 */

import type { Cursor, Instant } from "@mark1russell7/alerts";
import { isRecord, numberOf, textOf } from "@mark1russell7/optional/read";

/** One hour, in milliseconds. */
export const HOUR_MS = 3_600_000;

/** One market with a yes or no answer. */
export interface Market {
  readonly id: string;
  readonly question: string;
  readonly url: string;
  /** The probability of the answer yes, from 0 to 1. */
  readonly probability: number;
  readonly created: Instant;
  readonly traders: number;
  /** The result, for a market that is closed: `YES`, `NO` or `MKT` (a part of yes). */
  readonly resolution?: string;
  readonly resolved?: Instant;
}

/** The smallest count of traders of a market that gives a move or a resolution. A market with few traders moves with one bet. */
export const MIN_TRADERS = 50;

/** The smallest count of traders of a new market. */
export const NEW_TRADERS = 20;

/** The time for which a market is new. */
export const NEW_MS: number = 72 * HOUR_MS;

/** The time for which a resolution is news. */
export const RESOLUTION_MS: number = 48 * HOUR_MS;

/** The smallest change of a probability that gives a move: 0.15 is 15 percentage points. */
export const MOVE_CHANGE = 0.15;

/** The longest time of a move. */
export const MOVE_WINDOW_MS: number = 24 * HOUR_MS;

/** The largest count of markets in the cursor. */
export const MAX_REFERENCES = 400;

/** This function reads one market. A row that is not a market with a yes or no answer gives `undefined`. */
export function readMarket(row: unknown): Market | undefined {
  const [id, question, url] = [textOf(row, "id"), textOf(row, "question"), textOf(row, "url")];
  const [probability, created, traders] = [numberOf(row, "probability"), numberOf(row, "createdTime"), numberOf(row, "uniqueBettorCount")];
  if (id === undefined || question === undefined || url === undefined || created === undefined || probability === undefined || probability < 0 || probability > 1) return undefined;
  const market = { id, question, url, probability, created, traders: traders ?? 0 };
  if (!isRecord(row) || row["isResolved"] !== true) return market;
  const [resolution, resolved] = [textOf(row, "resolution"), numberOf(row, "resolutionTime")];
  return resolution === undefined || resolved === undefined ? undefined : { ...market, resolution, resolved };
}

/** One probability of a market at a time. The cursor holds one or two for each market. */
export interface Reference {
  readonly probability: number;
  readonly at: Instant;
}

/** One move of a probability. */
export interface Move {
  readonly from: Reference;
  readonly to: Reference;
}

/** This function reads the references of a market from the cursor. A part that is not valid gives none. */
export function referencesOf(text: string | undefined): Reference[] {
  return (text ?? "").split(";").flatMap((part) => {
    const match = /^(\d(?:\.\d+)?),(\d+)$/.exec(part);
    return match === null ? [] : [{ probability: Number(match[1]), at: Number(match[2]) }];
  });
}

/** This function gives the text of the references of a market for the cursor. */
function referenceText(references: readonly Reference[]): string {
  return references.map(({ probability, at }) => `${String(Math.round(probability * 1000) / 1000)},${String(at)}`).join(";");
}

/**
 * This function compares a market with its references. A change of `MOVE_CHANGE` or more from a reference of the past 24 hours is a move, and the
 * references start again from it. Thus one move gives one event. Without a move, a second reference starts after 12 hours, so the oldest
 * reference is between 12 and 24 hours old.
 */
export function compare(references: readonly Reference[], now: Reference): { readonly move?: Move; readonly references: readonly Reference[] } {
  const live = references.filter(({ at }) => at <= now.at && now.at - at < MOVE_WINDOW_MS);
  const from = live.find(({ probability }) => Math.abs(now.probability - probability) >= MOVE_CHANGE - 1e-9);
  if (from !== undefined) return { move: { from, to: now }, references: [now] };
  const last = live.at(-1);
  return { references: last === undefined || now.at - last.at >= MOVE_WINDOW_MS / 2 ? [...live, now] : live };
}

/** The result of the comparison of all the open markets of one fetch. */
export interface Compared {
  readonly moves: readonly { readonly market: Market; readonly move: Move }[];
  readonly cursor: Cursor;
}

/**
 * This function compares the open markets with the cursor. A market that is not in the answer keeps its references for 24 hours. The list holds
 * the markets with the most trade, so a market can leave it and come back.
 */
export function compareAll(cursor: Cursor | undefined, markets: readonly Market[], at: Instant): Compared {
  const moves: { market: Market; move: Move }[] = [];
  const next = new Map<string, readonly Reference[]>();
  for (const market of markets) {
    if (market.traders < MIN_TRADERS || market.resolved !== undefined) continue;
    const compared = compare(referencesOf(cursor?.[market.id]), { probability: market.probability, at });
    if (compared.move !== undefined) moves.push({ market, move: compared.move });
    next.set(market.id, compared.references);
  }
  for (const [id, text] of Object.entries(cursor ?? {})) {
    if (next.has(id) || next.size >= MAX_REFERENCES) continue;
    const live = referencesOf(text).filter((reference) => at - reference.at < MOVE_WINDOW_MS);
    if (live.length > 0) next.set(id, live);
  }
  return { moves, cursor: Object.fromEntries([...next].map(([id, references]) => [id, referenceText(references)])) };
}
