/**
 * The request of a source: one GET or one POST to the API of the source through polite-crawler.
 * The request keeps the pace of its host and has a time limit. It does not wait for a host that rests longer than that limit.
 * The result is an answer, or a failure of the fetch. Only the abort of the caller throws.
 */

import type { Duration, FetchFailure, FetchSignal, Instant, SourceId } from "@mark1russell7/alerts";
import { withoutEndSlash } from "@mark1russell7/files/url-path";
import { errorMessage } from "@mark1russell7/text";
import { redactSecrets } from "@mark1russell7/text/redact";
import { poll, send as sendOne, type Answer, type Conditions, type Reply, type Send, type Transport } from "polite-crawler/api";
import { policyFor } from "polite-crawler/politeness";

import { MAX_TIMER_MS, timerMs } from "./checks.ts";
import { failureOf, MAX_REFUSAL_BYTES, type Detail } from "./failure.ts";
import type { RequestLimits, RequestTime } from "./limits.ts";
import { type RequestEnd, type RequestFault, type RequestPace, stopwatch, timeLimit } from "./pace.ts";
import { turnOf } from "./rest.ts";
import { withJsonForms } from "./url-secrets.ts";

/** The time limit of one request when the source gives none, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 15_000;

/** The options of the requests of one source. */
export interface RequesterOptions {
  /** The source of the requests. Its id is the name of the API in each message of polite-crawler. */
  readonly source: SourceId;
  /** The pace of polite-crawler: the host scheduler and the clock. It can also have a monotonic clock and an observer. */
  readonly pace: RequestPace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The base URL of the API. The requester removes the slashes at its end. */
  readonly baseUrl: string;
  /** The headers of each request, with each name in lowercase, for example `accept` and `user-agent`. */
  readonly headers: Readonly<Record<string, string>>;
  /** The shortest time between two requests to the host, in milliseconds. The default is `apiIntervalMs` of the policy of the pace. */
  readonly minIntervalMs?: number | undefined;
  /** The longest time of one request, in milliseconds. The default is `DEFAULT_TIMEOUT_MS`. */
  readonly timeoutMs?: number | undefined;
  /**
   * The limits from the measured times of the sources. With them, `timeoutMs` is the hand limit: the floor of the limit of
   * each request. The requester gives the time of each request back. The default is no measured limit. When `limit` throws or gives
   * no time, the request uses the hand limit.
   */
  readonly limits?: RequestLimits | undefined;
  /** The reader of the problem text of an answer that is not a success. The default reads no text. */
  readonly detail?: Detail;
  /**
   * The map from a failure to the failure of the source. A server can tell more than its status, for example a bad key in
   * a 403. The requester keeps the result as the cause of the rest of the host. The default keeps the failure.
   */
  readonly refine?: (requested: Failed) => FetchFailure;
  /**
   * The secrets of the requests, for example an API key in the path, in the query or in the body of a POST. The requester
   * removes each of them from each result and from the trace. The source does not mask by hand. The default is no secret.
   */
  readonly secrets?: readonly string[];
}

/**
 * One request of a source. A request with no body is a GET, and it can be conditional. A request with a body is a POST,
 * and it has no conditions.
 */
export type Request = RequestPath & (ConditionalGet | Post);

/** The path and the words of one request. */
export interface RequestPath {
  /**
   * The path after the base URL, with its query. It is empty, or it starts with `/` or `?`. A different text can change the host of
   * the URL, and the headers can have a key. Thus the requester does not send it, and the result is the failure `refused`.
   */
  readonly path: string;
  /** The words that tell what the request asks for, in a message of polite-crawler, for example `the recent alerts`. */
  readonly what: string;
  /** The headers of this request only, with each name in lowercase. They replace the headers of the requester with the same name. */
  readonly headers?: Readonly<Record<string, string>>;
  /** The transport of this request only, for example the read of one stream. The default is the transport of the requester. */
  readonly transport?: Transport;
  /**
   * The way the transport reads the body of the answer. The default `text` gives the body as text. With `bytes`, the
   * reply has the body in `bytes`, for a binary body, for example a protobuf message. An answer that is not a success then also has
   * the start of its body as text, for its problem text and its error codes.
   */
  readonly read?: "text" | "bytes";
  /**
   * The value is `true` for a request whose failure does not fail the fetch. The request keeps the hand limit, and its time
   * is not a measured time. Thus an extra request does not use the time that the fetch has for its data. The default is `false`.
   */
  readonly optional?: boolean;
}

/** A GET, with a store of validators or with no store. */
export interface ConditionalGet {
  readonly body?: undefined;
  /**
   * The store of the validators of a conditional GET. With a store, the request is a `poll` of
   * polite-crawler, and a 304 answer is a success. With no store, a 304 answer is a failure.
   */
  readonly conditions?: Conditions;
}

/** A POST with a body. The headers of the requester give its `content-type`. */
export interface Post {
  /** The body of the POST, for example a JSON text. */
  readonly body: string;
  readonly conditions?: undefined;
}

/** A request with no success. */
export interface Failed {
  readonly ok: false;
  /** The URL of the request, with no secret of the requester. The validators of `conditions` have this URL as their key. */
  readonly url: string;
  readonly failure: FetchFailure;
  /** The answer, when the server answered. A source can read its error codes. */
  readonly answer?: Answer;
  /**
   * This field is present when the requester did not send the request, because the host rests. The failure then has the cause
   * of the rest, so it tells nothing about this request. `nextTry` is the end of the rest, when the requester knows it.
   */
  readonly notSent?: { readonly nextTry?: number };
}

/**
 * The result of one request. The latency is the time of the transport only, not the wait of the scheduler. The URL, the
 * status text, the headers and the text body have no secret of the requester. The requester does not mask `bytes`: a source
 * that reads bytes does not put them in a message.
 */
export type Requested = { readonly ok: true; readonly url: string; readonly answer: Answer; readonly latency: number } | Failed;

/** The requests of one source, on one base URL. */
export interface Requester {
  /** The source of the requests. */
  readonly source: SourceId;
  /** The clock of the pace. */
  readonly now: () => Instant;
  /** The base URL, with no slash at its end. */
  readonly baseUrl: string;
  /** The host of the base URL. The scheduler of polite-crawler keeps one pace for each host. */
  readonly host: string;
  /** The shortest time between two requests to the host, in milliseconds. */
  readonly minIntervalMs: number;
  /** The hand limit of one request, in milliseconds. A measured limit is this time or longer. */
  readonly timeoutMs: number;
  /** This function sends one request: a GET, or a POST with a body. It throws only when the signal of the caller aborts. */
  send(request: Request, signal?: FetchSignal): Promise<Requested>;
}

/**
 * This function gives the `AbortSignal` of a signal of the contract, for polite-crawler. An `AbortSignal` stays as it is.
 * A signal of another kind gets a linked `AbortSignal`: it aborts at the abort of the signal, with the same reason. The function
 * `unlink` removes the listener. Use it at the end of the request, because one signal can live for many requests.
 */
export function linkSignal(signal: FetchSignal | undefined): { readonly stop: AbortSignal | undefined; readonly unlink: () => void } {
  if (signal === undefined || signal instanceof AbortSignal) return { stop: signal, unlink: () => undefined };
  const linked = new AbortController();
  const abort = (): void => linked.abort(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  return { stop: linked.signal, unlink: () => signal.removeEventListener("abort", abort) };
}

/** The most causes that `isTimeout` reads. A chain of causes can have a cycle. */
const MAX_CAUSES = 8;

/** This function tells if an error is the end of a time limit of the transport, or if one of its causes is. */
function isTimeout(error: unknown): boolean {
  let cause = error;
  for (let depth = 0; depth < MAX_CAUSES && cause instanceof Error; depth += 1) {
    if (cause.name === "TimeoutError") return true;
    cause = cause.cause;
  }
  return false;
}

/** This function gives the reply with the start of its bytes as its text, for an answer that is not a success. */
function withText(reply: Reply): Reply {
  if (reply.status < 300 || reply.body !== "" || reply.bytes === undefined) return reply;
  return { ...reply, body: new TextDecoder().decode(reply.bytes.subarray(0, MAX_REFUSAL_BYTES)) };
}

/** One request at its end, for the observer. */
interface Trip {
  ms: Duration;
  waitedMs: Duration;
  sent: boolean;
}

/**
 * This function makes the requester of one source. The requester maps each result to the contract
 * of the core:
 *
 * - The end of the time limit gives the failure `timeout`. The end of a shorter time limit of the transport does too.
 * - An exchange with no answer gives the failure `network`, with the error of polite-crawler.
 * - An answer that is not a success gives the failure of `failureOf`.
 * - The abort of the signal of the caller throws its reason. It is not a failure of the source.
 * - A host that rests longer than the time limit gives the failure at once, and the requester sends nothing. The failure has
 *   the kind of the answer that started the rest, and its message has the time of the next try. The pace between two requests
 *   is no such rest: the request waits for it.
 *
 * With `options.limits`, the measured limit replaces the hand limit. A success and the end of the time limit give a
 * measured time. An abort of the caller, a fault of the network and an error answer give none. They do not
 * tell the time of a good answer.
 *
 * No result has a secret of `options.secrets`, and the span of the request has none. `redactSecrets` of
 * `@mark1russell7/text` removes them from the URL and from the reply before a different part reads or cuts these texts. Only the
 * transport gets the URL with its secrets.
 *
 * The observer of the pace gets the end of each request: its host, its kind, its time and its wait.
 *
 * @throws RangeError for a `timeoutMs` or a `minIntervalMs` that is not a time.
 */
export function createRequester(options: RequesterOptions): Requester {
  const baseUrl = withoutEndSlash(options.baseUrl);
  const host = new URL(baseUrl).host;
  const timeoutMs = timerMs("timeoutMs", options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const { pace, source, detail } = options;
  const minIntervalMs = options.minIntervalMs ?? policyFor(pace.policy, host).apiIntervalMs;
  if (!(minIntervalMs >= 0 && minIntervalMs <= MAX_TIMER_MS)) throw new RangeError(`minIntervalMs is ${String(minIntervalMs)}, not a time of 0 ms or more`);
  const secrets = withJsonForms(options.secrets ?? []);
  const mask = (text: string): string => (secrets.length === 0 ? text : redactSecrets(text, secrets));
  const masked = (failure: FetchFailure): FetchFailure => (secrets.length === 0 ? failure : { ...failure, message: mask(failure.message) });
  const maskedReply = (reply: Reply): Reply => {
    if (secrets.length === 0) return reply;
    const replyHeaders = Object.fromEntries(Object.entries(reply.headers).map(([name, value]) => [name, mask(value)]));
    return { ...reply, statusText: mask(reply.statusText), headers: replyHeaders, body: mask(reply.body) };
  };
  const failed = (url: string, failure: FetchFailure, answer?: Answer): Failed => {
    const result: Failed = { ok: false, url, failure: masked(failure), ...(answer === undefined ? {} : { answer }) };
    return options.refine === undefined ? result : { ...result, failure: masked(options.refine(result)) };
  };

  const faults = new Set<RequestFault["at"]>();
  /** This function does one call of a function of the caller. An error gives the other value, and the observer gets the first error. */
  const guarded = <T>(at: RequestFault["at"], call: () => T, other: T): T => {
    try {
      return call();
    } catch (error) {
      if (faults.has(at)) return other;
      faults.add(at);
      try {
        pace.observer?.onFault?.({ source, at, error });
      } catch {
        // The report of a fault has a fault too. No other receiver is there, and the request goes on.
      }
      return other;
    }
  };
  const limitOf = (limits: RequestLimits | undefined): number =>
    limits === undefined ? timeoutMs : guarded("limit", () => timerMs("the measured limit", Math.min(limits.limit(source, timeoutMs), MAX_TIMER_MS)), timeoutMs);

  async function exchangeOne(request: Request, signal: FetchSignal | undefined, trip: Trip): Promise<Requested> {
    const { path, what, body, conditions, read, optional } = request;
    const address = `${baseUrl}${path}`;
    // The crawler writes the URL of its exchange to the trace, so it gets the masked URL. Only the transport gets the address.
    const url = mask(address);
    // With a slash or a question mark first, the host of the base URL ends before the path. Any other sign can continue the host.
    if (path !== "" && !/^[/?]/u.test(path)) return { ok: false, url, failure: { kind: "refused", message: `not sent, the path of ${what} does not start with "/" or "?": ${url}` } };
    const transport = request.transport ?? options.transport;
    const limits = optional === true ? undefined : options.limits;
    const note = (time: RequestTime): void => guarded("note", () => limits?.note(source, time), undefined);
    const limit = limitOf(limits);
    const waited = stopwatch(pace);
    let timeout: Duration | undefined;
    const { stop, unlink } = linkSignal(signal);
    // The latency is the time of the transport only. The wait of the scheduler is not part of it.
    const timed: Transport = async (exchange, outer) => {
      trip.waitedMs = waited();
      trip.sent = true;
      const elapsed = stopwatch(pace);
      const own = timeLimit(pace.clock, limit);
      try {
        return maskedReply(withText(await transport({ ...exchange, url: address }, outer === undefined ? own.signal : AbortSignal.any([outer, own.signal]))));
      } catch (error) {
        if (own.signal.aborted) timeout = limit;
        else if (isTimeout(error)) timeout = elapsed();
        throw error;
      } finally {
        own.stop();
        trip.ms = elapsed();
      }
    };
    const headers = { ...options.headers, ...request.headers };
    const exchange = { method: body === undefined ? "GET" : "POST", url, headers, body: body ?? null, ...(read === undefined ? {} : { read }) };
    const input: Send = { source, host, minIntervalMs: options.minIntervalMs, what, exchange, ...(secrets.length === 0 ? {} : { secrets, redact: redactSecrets }) };
    const turn = turnOf(pace, host, { minIntervalMs, maxWaitMs: Math.max(limit, minIntervalMs) });
    const rested = (result: Failed): Failed => {
      turn.settle(result.failure);
      return result;
    };
    try {
      let answer: Answer;
      try {
        answer = conditions === undefined ? await sendOne(turn.pace, timed, input, stop) : await poll(turn.pace, timed, conditions, input, stop);
      } catch (error) {
        if (stop?.aborted === true) {
          turn.settle();
          throw stop.reason;
        }
        const notSent = turn.notSent();
        if (notSent !== undefined) {
          const { failure, nextTry } = notSent;
          return { ok: false, url, failure: masked(failure), notSent: nextTry === undefined ? {} : { nextTry } };
        }
        if (timeout !== undefined) {
          note({ ms: timeout, answered: false });
          return rested(failed(url, { kind: "timeout", message: `no answer in ${String(timeout)} ms: ${url}` }));
        }
        return rested(failed(url, { kind: "network", message: errorMessage(error) }));
      }
      const { outcome } = answer.classified;
      if (outcome === "ok" || (outcome === "not-modified" && conditions !== undefined)) {
        note({ ms: trip.ms, answered: true });
        turn.settle();
        return { ok: true, url, answer, latency: trip.ms };
      }
      return rested(failed(url, failureOf(answer, detail, mask), answer));
    } finally {
      unlink();
      if (!trip.sent) trip.waitedMs = waited();
      turn.end();
    }
  }

  async function send(request: Request, signal?: FetchSignal): Promise<Requested> {
    const trip: Trip = { ms: 0, waitedMs: 0, sent: false };
    const ended = (kind: RequestEnd["kind"], answer?: Answer): void => {
      const status = answer === undefined ? {} : { status: answer.reply.status };
      guarded("onRequest", () => pace.observer?.onRequest?.({ source, host, kind, ...status, ...trip, optional: request.optional === true }), undefined);
    };
    try {
      const requested = await exchangeOne(request, signal, trip);
      ended(requested.ok ? "ok" : requested.failure.kind, requested.answer);
      return requested;
    } catch (error) {
      // Only the abort of the caller throws.
      ended("aborted");
      throw error;
    }
  }

  return { source, now: pace.now, baseUrl, host, minIntervalMs, timeoutMs, send };
}
