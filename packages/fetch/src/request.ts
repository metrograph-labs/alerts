/**
 * The request of a source: one GET or one POST to the API of the source through polite-crawler.
 * The request keeps the pace of its host and has a time limit. It does not wait for a host that rests longer than that limit.
 * The result is an answer, or a failure of the fetch. Only the abort of the caller throws.
 */

import type { FetchFailure, FetchSignal, Instant, SourceId } from "@mark1russell7/alerts";
import { errorMessage } from "@mark1russell7/text";
import { redactSecrets } from "@mark1russell7/text/redact";
import { ApiError, poll, send, type Answer, type Conditions, type Pace, type Reply, type Send, type Transport } from "polite-crawler/api";

import { failureOf, type Detail } from "./failure.ts";
import type { RequestLimits } from "./limits.ts";
import { turnOf } from "./rest.ts";
import { withJsonForms } from "./url-secrets.ts";

/** The time limit of one request when the source gives none, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 15_000;

/** The shortest time between two requests to one host when the source gives none, in milliseconds. */
export const DEFAULT_MIN_INTERVAL_MS = 1000;

/** The options of the requests of one source. */
export interface RequesterOptions {
  /** The source of the requests. Its id is the name of the API in each message of polite-crawler. */
  readonly source: SourceId;
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The base URL of the API. The requester removes the slashes at its end. */
  readonly baseUrl: string;
  /** The headers of each request, with each name in lowercase, for example `accept` and `user-agent`. */
  readonly headers: Readonly<Record<string, string>>;
  /** The shortest time between two requests to the host, in milliseconds. The default is `DEFAULT_MIN_INTERVAL_MS`. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is `DEFAULT_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /**
   * The limits from the measured times of the sources. With them, `timeoutMs` is the hand limit: the floor of the limit of
   * each request. The requester gives the time of each request back. The default is no measured limit.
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
  /** The path after the base URL, with its query. */
  readonly path: string;
  /** The words that tell what the request asks for, in a message of polite-crawler, for example `the recent alerts`. */
  readonly what: string;
  /**
   * The way the transport reads the body of the answer. The default `text` gives the body as text. With `bytes`, the
   * reply has the body in `bytes`, for a binary body, for example a protobuf message.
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
  /** The hand limit of one request, in milliseconds. A measured limit is this time or longer. */
  readonly timeoutMs: number;
  /** This function sends one request: a GET, or a POST with a body. It throws only when the signal of the caller aborts. */
  get(request: Request, signal?: FetchSignal): Promise<Requested>;
}

/**
 * This function gives the `AbortSignal` of a signal of the contract, for polite-crawler. An `AbortSignal` stays as it is.
 * A signal of another kind gets a linked `AbortSignal`: it aborts at the abort of the signal, with the same reason.
 */
export function abortSignalOf(signal: FetchSignal | undefined): AbortSignal | undefined {
  if (signal === undefined || signal instanceof AbortSignal) return signal;
  const linked = new AbortController();
  if (signal.aborted) linked.abort(signal.reason);
  else signal.addEventListener("abort", () => linked.abort(signal.reason), { once: true });
  return linked.signal;
}

/** This function removes the slashes at the end of a URL. */
function withoutEndSlashes(url: string): string {
  // A loop, not a pattern with `\/+$`: that pattern takes quadratic time on a text with many slashes (CodeQL js/polynomial-redos)
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end -= 1;
  return url.slice(0, end);
}

/**
 * This function makes the requester of one source. The requester maps each result to the contract
 * of the core:
 *
 * - The end of the time limit gives the failure `timeout`.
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
 */
export function createRequester(options: RequesterOptions): Requester {
  const baseUrl = withoutEndSlashes(options.baseUrl);
  const host = new URL(baseUrl).host;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const { pace, transport, source, headers, detail } = options;
  const secrets = withJsonForms(options.secrets ?? []);
  const now = pace.now;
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

  async function get({ path, what, body, conditions, read, optional }: Request, signal?: FetchSignal): Promise<Requested> {
    const stop = abortSignalOf(signal);
    const address = `${baseUrl}${path}`;
    // The crawler writes the URL of its exchange to the trace, so it gets the masked URL. Only the transport gets the address.
    const url = mask(address);
    const limits = optional === true ? undefined : options.limits;
    const limit = limits?.limit(source, timeoutMs) ?? timeoutMs;
    let timedOut = false;
    let latency = 0;
    // The latency is the time of the transport only. The wait of the scheduler is not part of it.
    const timed: Transport = async (exchange, outer) => {
      const own = AbortSignal.timeout(limit);
      own.addEventListener("abort", () => (timedOut = true), { once: true });
      const started = now();
      try {
        return maskedReply(await transport({ ...exchange, url: address }, outer === undefined ? own : AbortSignal.any([outer, own])));
      } finally {
        latency = now() - started;
      }
    };
    const exchange = { method: body === undefined ? "GET" : "POST", url, headers, body: body ?? null, ...(read === undefined ? {} : { read }) };
    const input: Send = { source, host, minIntervalMs, what, exchange, ...(secrets.length === 0 ? {} : { secrets, redact: redactSecrets }) };
    const turn = turnOf(pace, host, { minIntervalMs, maxWaitMs: Math.max(limit, minIntervalMs) });
    const rested = (result: Failed): Failed => {
      turn.settle(result.failure);
      return result;
    };
    try {
      let answer: Answer;
      try {
        answer = conditions === undefined ? await send(turn.pace, timed, input, stop) : await poll(turn.pace, timed, conditions, input, stop);
      } catch (error) {
        if (signal?.aborted === true) {
          turn.settle();
          throw error;
        }
        const notSent = turn.notSent();
        if (notSent !== undefined) {
          const { failure, nextTry } = notSent;
          return { ok: false, url, failure: masked(failure), notSent: nextTry === undefined ? {} : { nextTry } };
        }
        if (timedOut) {
          limits?.note(source, { ms: limit, answered: false });
          return rested(failed(url, { kind: "timeout", message: `no answer in ${String(limit)} ms: ${url}` }));
        }
        const message = error instanceof ApiError ? error.message : errorMessage(error);
        return rested(failed(url, { kind: "network", message }));
      }
      const { outcome } = answer.classified;
      if (outcome === "ok" || (outcome === "not-modified" && conditions !== undefined)) {
        limits?.note(source, { ms: latency, answered: true });
        turn.settle();
        return { ok: true, url, answer, latency };
      }
      return rested(failed(url, failureOf(answer, detail, mask), answer));
    } finally {
      turn.end();
    }
  }

  return { source, now, baseUrl, host, timeoutMs, get };
}
