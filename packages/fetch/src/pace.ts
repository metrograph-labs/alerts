/**
 * The pace of the requests of this package: the pace of polite-crawler, with a clock for the durations and an observer. A runtime
 * gives one pace to all its sources. Thus it sees each request, and no source has an option for it.
 */

import type { Duration, FetchFailure, SourceId } from "@mark1russell7/alerts";
import { type Clock, realClock, unrefClock } from "@mark1russell7/algebra/clock";
import type { Pace } from "polite-crawler/api";

/** The end of one request. */
export interface RequestEnd {
  readonly source: SourceId;
  /** The host of the base URL. The scheduler keeps one pace for it. */
  readonly host: string;
  /** The value is `ok` for a success, `aborted` after the abort of the caller, and else the kind of the failure. */
  readonly kind: "ok" | "aborted" | FetchFailure["kind"];
  /** The status of the answer, when the server answered. */
  readonly status?: number;
  /** The value is `false` when nothing went to the server, for example because the host rests. */
  readonly sent: boolean;
  /** The time of the transport. It is 0 when nothing went to the server. */
  readonly ms: Duration;
  /** The time from the start of the request to its send, or to its end when nothing went to the server. */
  readonly waitedMs: Duration;
  /** The value is `true` for a request whose failure does not fail the fetch. */
  readonly optional: boolean;
}

/** A fault of a function that the caller gives, and not of a server. The request goes on without the function. */
export interface RequestFault {
  readonly source: SourceId;
  /** The function that threw. */
  readonly at: "limit" | "note" | "onRequest";
  readonly error: unknown;
}

/** The observer of all requests of a pace. An error of one of its functions does not fail the request. */
export interface RequestObserver {
  /** This function takes the end of each request. */
  readonly onRequest?: (end: RequestEnd) => void;
  /** This function takes the first fault of each function of one requester. The later faults of that function have no report. */
  readonly onFault?: (fault: RequestFault) => void;
}

/** The pace of polite-crawler with the parts of this package. A `Pace` of polite-crawler is a `RequestPace` too. */
export interface RequestPace extends Pace {
  /**
   * The monotonic clock of the durations and of the time limits. A step of the wall clock does not change it. With no clock, the
   * durations come from `now` of the pace, and the time limits use the real timer.
   */
  readonly clock?: Clock | undefined;
  /** The observer of the requests. The default is no observer. */
  readonly observer?: RequestObserver | undefined;
}

/** This function gives the time since a start, in whole milliseconds. A wall clock that steps back gives 0. */
export function stopwatch({ clock, now }: RequestPace): () => Duration {
  const read = clock === undefined ? now : () => clock.now();
  const started = read();
  return () => Math.max(0, Math.round(read() - started));
}

/** A time limit as a signal. */
export interface TimeLimit {
  /** The signal aborts at the end of the time, with an error of the name `TimeoutError`. */
  readonly signal: AbortSignal;
  /** This function stops the timer. */
  readonly stop: () => void;
}

/** This function starts a time limit. With no clock, it uses the real timer, which does not hold the process. */
export function timeLimit(clock: Clock | undefined, ms: number): TimeLimit {
  const late = new AbortController();
  const end = (): void => late.abort(new DOMException(`The time limit of ${String(ms)} ms ended.`, "TimeoutError"));
  return { signal: late.signal, stop: (clock ?? unrefClock(realClock)).after(ms, end) };
}
