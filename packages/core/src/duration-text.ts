/**
 * The text of a duration in plain words.
 *
 * This module is a leaf: it imports only a type of the contracts. `observe.ts` re-exports the function.
 * Thus the delivery uses it with no import cycle (AL-265).
 */
import type { Duration } from "./contracts.ts";

const HOUR = 3_600_000;

/** This function gives a duration in plain words: "1 hour", "2 hours" or "30 minutes". */
export function durationText(length: Duration): string {
  const hours = length / HOUR;
  if (Number.isInteger(hours)) return `${String(hours)} ${hours === 1 ? "hour" : "hours"}`;
  const minutes = Math.round(length / 60_000);
  return `${String(minutes)} ${minutes === 1 ? "minute" : "minutes"}`;
}
