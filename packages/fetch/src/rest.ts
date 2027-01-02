/**
 * The rest of a host: the time in which polite-crawler sends no request to it. After an error answer, a host rests for the
 * wait that the server asked for, or for a backoff. After a refusal, the crawler stops the host. This module keeps the end
 * and the cause of each rest. Thus a request of a resting host ends at once with the true cause, and it does not wait.
 */

import type { FetchFailure } from "@mark1russell7/alerts";
import type { ApiScheduler, Pace } from "polite-crawler/api";
import { type HostScheduler, MAX_STOP_MS } from "polite-crawler/politeness";

import { MAX_TIMER_MS } from "./checks.ts";
import { type RequestPace, timeLimit } from "./pace.ts";

/** The rest of one host. */
interface Rest {
  /** The end of the rest, in milliseconds since the epoch. */
  readonly until: number;
  /** The failure that started the rest. It is absent for the pace between two requests, which is no fault. */
  readonly cause?: FetchFailure;
}

/** The requests of one host: they go one at a time, and each one sees the rest that the one before it left. */
interface Line {
  tail: Promise<void>;
  rest?: Rest;
}

/** The lines of the hosts of each scheduler. All requesters of one scheduler share them, as they share its pace. */
const LINES = new WeakMap<object, Map<string, Line>>();

/** This function gives the line of a host. */
function lineOf(scheduler: object, host: string): Line {
  let hosts = LINES.get(scheduler);
  if (hosts === undefined) LINES.set(scheduler, (hosts = new Map()));
  let line = hosts.get(host);
  if (line === undefined) hosts.set(host, (line = { tail: Promise.resolve() }));
  return line;
}

/** The part of the host scheduler that tells the stop of a host. */
type StopReader = Pick<HostScheduler, "stopOf">;

/** A host that rests after a failure. */
export interface HostRest {
  readonly host: string;
  /** The end of the rest, in milliseconds since the epoch. No request goes to the host before it. */
  readonly until: number;
  /** The failure that started the rest. */
  readonly failure: FetchFailure;
}

/**
 * This function gives the hosts of a scheduler that rest after a failure at a time, in the sequence of their names. The pace between
 * two requests is no such rest.
 *
 * The function knows each host of a requester. Give the other hosts in `others`, for example the hosts of a direct `send`. A stop
 * that a direct `send` made is in the list. Its short backoff after one failure is not, because the scheduler does not tell it.
 */
export function hostRests(scheduler: StopReader, now: number, others: Iterable<string> = []): readonly HostRest[] {
  const lines = LINES.get(scheduler);
  return [...new Set([...(lines?.keys() ?? []), ...others])]
    .flatMap((host): HostRest[] => {
      const rest = lines?.get(host)?.rest;
      const stop = scheduler.stopOf(host);
      const own = rest?.cause === undefined ? undefined : { host, until: rest.until, failure: rest.cause };
      const other = stop === undefined ? undefined : { host, until: Math.min(stop.until, now + MAX_STOP_MS), failure: causeOfStop(stop.reason) };
      // The failure of the requester has more facts. Thus the stop is the answer only when it ends later.
      const last = own === undefined || (other !== undefined && other.until > own.until) ? other : own;
      return last === undefined || last.until <= now ? [] : [last];
    })
    .sort((a, b) => (a.host < b.host ? -1 : 1));
}

/** Why the requester did not send a request. */
export interface NotSent {
  readonly failure: FetchFailure;
  /** The end of the rest of the host, in milliseconds since the epoch. It is absent when the scheduler does not tell it. */
  readonly nextTry?: number;
}

/** The turn of one request at its host. */
export interface Turn {
  /** The pace for `send` or `poll`. Its scheduler does not wait for a long rest. */
  readonly pace: Pace;
  /** This function gives the reason when the request did not go to the server. */
  notSent(): NotSent | undefined;
  /** This function keeps the rest that the request left, with its failure as the cause. A success gives no failure. */
  settle(cause?: FetchFailure): void;
  /** This function lets the next request of the host go. Use it one time, after `settle`. */
  end(): void;
}

/** The error that ends the wait of a request. The span of the request gets its name. */
class HostRests extends Error {
  override readonly name = "HostRests";
}

/** This function gives the failure of a request that did not go, from the cause of the rest. */
function restFailure(host: string, now: number, until: number, cause: FetchFailure): NotSent {
  const message = `not sent, ${host} rests until ${new Date(until).toISOString()}: ${cause.message}`;
  const failure: FetchFailure = cause.kind === "auth" || cause.kind === "refused" ? { kind: cause.kind, message } : { kind: cause.kind, message, retryAfter: until - now };
  return { failure, nextTry: until };
}

/**
 * This function gives the cause of a stop from the reason of polite-crawler. The requester uses it only for a stop that a
 * different user of the scheduler made, because the requester did not see that answer.
 */
function causeOfStop(reason: string): FetchFailure {
  const message = `stopped: ${reason}`;
  if (reason.startsWith("asked to wait")) return { kind: "rate-limited", message };
  if (reason.endsWith("failures in a row")) return { kind: "network", message };
  return { kind: "refused", message };
}

/** This function reads the end and the reason of the stop from the error of the scheduler. A second copy of the crawler has its own class. */
function stopOf(error: unknown): { readonly until: number; readonly reason: string } | undefined {
  if (!(error instanceof Error) || !("until" in error) || !("reason" in error)) return undefined;
  return typeof error.until === "number" && typeof error.reason === "string" ? { until: error.until, reason: error.reason } : undefined;
}

/** This function waits for a promise, and it throws the reason of the signal at its abort. */
function unlessAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined, started: () => boolean = () => false): Promise<T> {
  if (signal === undefined) return promise;
  return new Promise<T>((resolve, reject) => {
    const quit = (): void => {
      if (!started()) reject(signal.reason as Error);
    };
    signal.addEventListener("abort", quit, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", quit));
    if (signal.aborted) quit();
  });
}

/**
 * This function gives the turn of one request. The scheduler of the turn has these rules:
 *
 * - The requests ahead at the same host end first. Only the signal of the caller ends that wait.
 * - A rest with a cause that is longer than `maxWaitMs` ends the request at once, with the kind of the cause.
 * - The pace between two requests is no fault. The request waits for it.
 * - A different user of the scheduler can hold the host, and the turn does not know for how long. That wait ends after `maxWaitMs`.
 */
export function turnOf(pace: RequestPace, host: string, options: { readonly minIntervalMs: number; readonly maxWaitMs: number }): Turn {
  const { minIntervalMs, maxWaitMs } = options;
  const { store } = pace.scheduler;
  const line = lineOf(pace.scheduler, host);
  let notSent: NotSent | undefined;
  let rested: { readonly at: number; readonly delayMs: number } | undefined;
  let stoppedUntil: number | undefined;
  let end = (): void => undefined;

  const refuse = (reason: NotSent): never => {
    notSent = reason;
    throw new HostRests(reason.failure.message);
  };

  const scheduler: ApiScheduler = {
    store: {
      record: (of, result) => store.record(of, result),
      stop: (of, until, reason) => {
        stoppedUntil = until;
        store.stop(of, until, reason);
      },
      ...(store.validators === undefined ? {} : { validators: store.validators.bind(store) }),
      ...(store.noteValidators === undefined ? {} : { noteValidators: store.noteValidators.bind(store) }),
    },
    async run(of, task, signal) {
      const ahead = line.tail;
      const own = new Promise<void>((resolve) => (end = resolve));
      line.tail = ahead.then(() => own);
      await unlessAborted(ahead, signal);

      const now = pace.now();
      const rest = line.rest !== undefined && line.rest.until > now ? line.rest : undefined;
      const left = rest === undefined ? 0 : rest.until - now;
      if (rest?.cause !== undefined && left > maxWaitMs) return refuse(restFailure(host, now, rest.until, rest.cause));

      // The known rest is in the limit. Thus the limit does not end a wait that the scheduler is about to end.
      const waitMs = Math.min(left + maxWaitMs, MAX_TIMER_MS);
      const late = timeLimit(pace.clock, waitMs);
      const wait = signal === undefined ? late.signal : AbortSignal.any([signal, late.signal]);
      let started = false;
      const sent = pace.scheduler.run(
        of,
        async () => {
          started = true;
          const paced = await task();
          rested = { at: pace.now(), delayMs: paced.delayMs };
          return paced;
        },
        wait,
      );
      try {
        return await unlessAborted(sent, wait, () => started);
      } catch (error) {
        if (started || signal?.aborted === true) throw error;
        const stop = stopOf(error);
        const at = pace.now();
        if (stop !== undefined) return refuse(restFailure(host, at, Math.min(stop.until, at + MAX_STOP_MS), rest?.cause ?? causeOfStop(stop.reason)));
        if (late.signal.aborted) return refuse({ failure: { kind: "timeout", message: `not sent, ${host} was not free in ${String(waitMs)} ms` } });
        throw error;
      } finally {
        late.stop();
      }
    },
  };

  return {
    pace: { ...pace, scheduler },
    notSent: () => notSent,
    settle(cause) {
      if (rested === undefined) return;
      const { at, delayMs } = rested;
      const until = Math.min(Math.max(at + delayMs, stoppedUntil ?? at), at + MAX_STOP_MS);
      // A rest that is not longer than the pace has no cause: the next request waits for it, as after a success.
      const longer = stoppedUntil !== undefined || delayMs > minIntervalMs;
      line.rest = { until, ...(longer && cause !== undefined ? { cause } : {}) };
    },
    end: () => end(),
  };
}
