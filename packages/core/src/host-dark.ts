/**
 * This module holds the dark spans of a copy of the system (AL-236). A dark span is a time in which the copy started no
 * fetch round. Thus the copy sent no alert from its own sources in that time.
 *
 * The facts come from the own records of the copy, not from the merged receipts. The imports of another copy can fill
 * the receipts, thus the receipts can hide a dark copy. These facts give a dark span:
 *
 * - A gap between two own fetch rounds of `DARK_ROUNDS` poll periods or longer (`fetchGap`). The runtime writes each gap.
 * - A forward step of the wall clock longer than the poll period. A sleep of a Linux host stops the monotonic clock, thus
 *   the sleep is a step.
 * - A block of the event loop longer than the poll period. A sleep of a Windows host does not stop the monotonic clock,
 *   thus the sleep is a block.
 *
 * The step and the block are a sleep of the host (`hostSleeps`). The steps and the blocks come from the existing records
 * of the runtime, thus this module has no detector of its own.
 */
import type { Duration, Instant } from "./contracts.ts";
import type { HealthSource } from "./health.ts";
import type { ClockStep, LoopBlock } from "./system-reports.ts";

/** The cause of a dark span: a gap of the fetch rounds, a forward step of the wall clock, or a block of the loop. */
export type DarkCause = "fetch" | "step" | "block";

/** One gap between two own fetch rounds of a copy. The runtime writes it at the start of the round after the gap. */
export interface FetchGap {
  /** The start of the last own fetch round before the gap. */
  readonly at: Instant;
  /** The time from `at` to the start of the next round, in milliseconds. */
  readonly size: Duration;
}

/** One dark span of a copy: a time with no own fetch round. Overlapping facts give one span. */
export interface DarkSpan {
  /** The start of the span. */
  readonly at: Instant;
  /** The length of the span in milliseconds. */
  readonly size: Duration;
  /** The causes of the facts of the span, in the order of `DARK_CAUSES`. */
  readonly causes: readonly DarkCause[];
}

/** The causes of a dark span, in the order of the reports. */
export const DARK_CAUSES: readonly DarkCause[] = ["fetch", "step", "block"];

/**
 * The count of poll periods of a gap of the fetch rounds that makes a dark span. One period is the normal wait. A slow
 * round can use the second period, and the third period is a margin.
 */
export const DARK_ROUNDS = 3;

/** The time after the end of a dark span during which its system report stays open. Thus the digest of the day shows it. */
export const DARK_WINDOW: Duration = 24 * 60 * 60 * 1000;

/** This function gives the poll period of a copy: the smallest interval of its sources. A copy with no source has none. */
export function pollPeriod(sources: readonly Pick<HealthSource, "interval">[]): Duration | undefined {
  let found: Duration | undefined;
  for (const source of sources) if (source.interval > 0 && (found === undefined || source.interval < found)) found = source.interval;
  return found;
}

/** This function gives the start of the last own fetch round: the latest start of a fetch of a source. With no fetch, it gives `undefined`. */
export function lastRound(fetched: Readonly<Record<string, Instant>>): Instant | undefined {
  let found: Instant | undefined;
  for (const at of Object.values(fetched)) if (found === undefined || at > found) found = at;
  return found;
}

/**
 * This function gives the gap before a fetch round that starts at `start`, or `undefined`. A gap is `DARK_ROUNDS` poll
 * periods or longer after the last round. With no last round or no poll period, the function gives `undefined`.
 */
export function fetchGap(last: Instant | undefined, start: Instant, period: Duration | undefined): FetchGap | undefined {
  if (last === undefined || period === undefined) return undefined;
  const size = start - last;
  return size >= DARK_ROUNDS * period ? { at: last, size } : undefined;
}

/**
 * This function gives the sleeps of the host from the steps of the wall clock and the blocks of the event loop. A forward
 * step longer than the poll period ends a sleep at its time. A block longer than the poll period is a sleep. With no poll
 * period, the function gives no sleep.
 */
export function hostSleeps(steps: readonly ClockStep[], blocks: readonly LoopBlock[], period: Duration | undefined): DarkSpan[] {
  if (period === undefined) return [];
  const slept = steps.filter((step) => step.size > period).map((step): DarkSpan => ({ at: step.at - step.size, size: step.size, causes: ["step"] }));
  const blocked = blocks.filter((block) => block.size > period).map((block): DarkSpan => ({ at: block.at, size: block.size, causes: ["block"] }));
  return [...slept, ...blocked];
}

/** The facts of the dark spans of a copy. */
export interface DarkFacts {
  /** The gaps of the own fetch rounds of the copy. */
  readonly gaps: readonly FetchGap[];
  /** The steps of the wall clock of the copy. */
  readonly steps: readonly ClockStep[];
  /** The blocks of the event loop of the copy. */
  readonly blocks: readonly LoopBlock[];
  /** The poll period of the copy (`pollPeriod`). */
  readonly period: Duration | undefined;
}

/**
 * This function gives the dark spans of a copy at the time `at`, in the order of their starts. A span starts at `at` or
 * before it, and it ends in `DARK_WINDOW` before `at`. Each group of overlapping facts gives one span.
 */
export function darkSpans(facts: DarkFacts, at: Instant): DarkSpan[] {
  const gaps = facts.gaps.map((gap): DarkSpan => ({ at: gap.at, size: gap.size, causes: ["fetch"] }));
  const all = [...gaps, ...hostSleeps(facts.steps, facts.blocks, facts.period)].filter((span) => span.at <= at && at - (span.at + span.size) < DARK_WINDOW);
  all.sort((left, right) => left.at - right.at);
  const merged: DarkSpan[] = [];
  for (const span of all) {
    const last = merged.at(-1);
    if (last === undefined || span.at > last.at + last.size) {
      merged.push(span);
      continue;
    }
    const end = Math.max(last.at + last.size, span.at + span.size);
    const causes = DARK_CAUSES.filter((cause) => last.causes.includes(cause) || span.causes.includes(cause));
    merged[merged.length - 1] = { at: last.at, size: end - last.at, causes };
  }
  return merged;
}

/** This function gives the time when the last dark span leaves `DARK_WINDOW`, or `undefined` with no span. A timer can wait for the time. */
export function darkEndAt(spans: readonly DarkSpan[]): Instant | undefined {
  let found: Instant | undefined;
  for (const span of spans) {
    const end = span.at + span.size + DARK_WINDOW;
    if (found === undefined || end > found) found = end;
  }
  return found;
}
