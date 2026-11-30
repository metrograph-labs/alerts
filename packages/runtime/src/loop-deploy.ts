/**
 * This module holds the rule of the deploy for a copy that loops (AL-238). On 2026-11-29 the deploy of the fix of a loop
 * refused: the status of the live runtime had no good list of the other copies. A runtime that restarts in a loop does not
 * answer its status in time. Thus the deploy tool could not deploy the fix of the loop.
 *
 * - The supervisor writes a note into the log of the runtime at each stop and at each ready start (`supervisorNote()` of
 *   `@mark1russell7/service/host`). The deploy reads the end of that log, thus it needs no answer of the runtime.
 * - A runtime with `LOOP_STOPS` stops in `LOOP_WINDOW` loops, as the notices of the supervisor tell it (AL-55).
 * - A runtime that loops sends few alerts. A stop of it removes no copy that works, if each other copy works.
 * - Thus the deploy reads each other copy itself, with the call of the exchange. Each copy must answer, be steady and have
 *   no deploy mark that did not end (AL-204, AL-208). A copy of an older build gives no steady value. Its answer is enough.
 */
import { SUPERVISOR_NOTE } from "@mark1russell7/service/host";
import type { Instant } from "@mark1russell7/alerts";
import { LOOP_STOPS, LOOP_WINDOW } from "./loop-notice.ts";
import { RUNTIME_PROGRAM } from "./host.ts";
import type { ReceivedEntries } from "./peers.ts";

/** The most bytes of the end of the log of the runtime that the deploy reads. A loop of 15 minutes with many blocks fits. */
export const LOOP_LOG_BYTES: number = 1024 * 1024;

/** The facts of the runtime from the notes of the supervisor in its log: the times of the stops, and of the last ready start. */
export interface RunFacts {
  /** The times of the stops, the oldest first. */
  readonly stops: readonly Instant[];
  /** The time of the last ready start, or `null`. */
  readonly lastReady: Instant | null;
}

// A line with a time: the time of the wall clock in the format of `Date.prototype.toISOString`, a space and the message.
const TIMED = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) (.*)$/u;

/** The note of a stop, as the runner writes it at each end of the runtime. */
const STOP_NOTE = `warn: ${RUNTIME_PROGRAM} stopped: `;

/** The note of a ready start. */
const READY_NOTE = `info: ${RUNTIME_PROGRAM} is ready`;

/**
 * This function gives the facts of the runtime from a text of its log. It is pure. With `cut`, the text can start with a
 * part of a line, thus the function ignores the text up to the first line break.
 */
export function runFactsOf(text: string, cut = false): RunFacts {
  const start = cut ? text.indexOf("\n") : -1;
  if (cut && start === -1) return { stops: [], lastReady: null };
  const stops: Instant[] = [];
  let lastReady: Instant | null = null;
  for (const raw of text.slice(start + 1).split("\n")) {
    const timed = TIMED.exec(raw.endsWith("\r") ? raw.slice(0, -1) : raw);
    const message = timed?.[2];
    if (message === undefined || !message.startsWith(SUPERVISOR_NOTE)) continue;
    const at = Date.parse(timed?.[1] ?? "");
    if (!Number.isFinite(at)) continue;
    const note = message.slice(SUPERVISOR_NOTE.length);
    if (note.startsWith(STOP_NOTE)) stops.push(at);
    else if (note === READY_NOTE) lastReady = at;
  }
  return { stops, lastReady };
}

/** This function tells if the runtime loops at `now`: `LOOP_STOPS` or more stops in the last `LOOP_WINDOW`. */
export const loopsAt = (facts: RunFacts, now: Instant): boolean => facts.stops.filter((at) => at > now - LOOP_WINDOW && at <= now).length >= LOOP_STOPS;

/** The read of another copy that the deploy makes itself: a good answer, or the problem of the read. */
export type DirectRead = { readonly copy: string; readonly answer: ReceivedEntries } | { readonly copy: string; readonly problem: string };

/** This function gives the problem of a read of another copy, or `undefined` when the copy works and does not deploy. */
export function directReadProblem(read: DirectRead): string | undefined {
  if ("problem" in read) return read.problem;
  if (read.answer.steady === false) return "it is not steady";
  if (read.answer.deployUntil !== undefined && read.answer.deployUntil > read.answer.time) return "it deploys at this time";
  return undefined;
}

/**
 * This function gives the reason that the deploy does not stop a runtime with no good status, or `undefined` (AL-238).
 * The stop goes only when the runtime loops and each other copy reads good. A host with no other copy needs `alone`.
 */
export function loopStopRefusal(facts: RunFacts, now: Instant, reads: readonly DirectRead[], alone: boolean): string | undefined {
  const status = "The status of the live runtime has no good list of the other copies";
  if (!loopsAt(facts, now)) {
    return `${status}, and the runtime does not loop: it had fewer than ${String(LOOP_STOPS)} stops in the last ${String(LOOP_WINDOW / 60_000)} min. The deploy does not stop the runtime.`;
  }
  if (reads.length === 0) return alone ? undefined : `${status}. This runtime loops and has no other copy, thus a stop leaves no copy up. Add \`--alone\` to accept the gap.`;
  const bad = reads.flatMap((read) => {
    const problem = directReadProblem(read);
    return problem === undefined ? [] : [`${read.copy} (${problem})`];
  });
  if (bad.length > 0) return `${status}. This runtime loops, but the copies ${bad.join(", ")} do not read good. The deploy does not stop the runtime.`;
  return undefined;
}
