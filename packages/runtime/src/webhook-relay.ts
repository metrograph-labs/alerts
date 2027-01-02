/**
 * This module holds the webhook relay of the copies. A receiver on the loopback address of one computer takes requests only
 * from that computer. Thus a copy on another computer cannot send to it. The supervisor of the copy near the receiver serves
 * the procedure `alerts.webhook.relay`, and the other copies send their signed requests through it. The supervisor lives when
 * the runtime of its copy is down, thus a message of another copy still comes to the receiver. The design is in the section
 * "The webhook relay of a copy" of `docs/CONTRACTS.md`.
 *
 * - The relay sends only to the receiver of its own copy, the key `SUPERVISOR_WEBHOOK_URL`. Another URL gets the status 404.
 * - The relay checks the signature before it sends. A wrong signature gets the status 401, and the receiver gets nothing.
 * - The relay does not sign. The body, the id, the time and the signature go to the receiver with no change. Thus the
 *   receiver does its own check, and it drops an id that it has already.
 * - The signals of a call hold its outcome and its HTTP status. They hold no URL, no text of the message and no secret.
 */
import { WEBHOOK_HEADERS, verifyWebhook, type WebhookFetch, type WebhookSecret } from "@mark1russell7/alerts-channel-webhook";
import type { Duration, Instant } from "@mark1russell7/alerts";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { Client, ClientError, createProcedure, HttpTransport, pathToMethod, type AnyProcedure } from "@procedures/client";
import * as z from "zod";
import { asyncProcedureSignals, type SignalSources } from "./procedure-signals.ts";
import { SERVICE_NAME } from "./telemetry.ts";

/** The path of the procedure of the relay. */
export const RELAY_PATH: readonly string[] = Object.freeze(["alerts", "webhook", "relay"]);

/** The name of the procedure of the relay. */
export const RELAY_KEY = "alerts.webhook.relay";

/** The path of the procedures on the listener of the relay. The sender adds it to the field `relayUrl` of the other copy. */
export const RELAY_BASE_PATH = "/relay";

/** The attribute of the outcome of a call, in its span, its log record and its histogram. */
export const RELAY_OUTCOME_ATTRIBUTE = "alerts.webhook.relay.outcome";

/** The time limit of the request to the receiver. It is less than the limit of the sender, thus the sender gets the answer. */
export const RELAY_SEND_LIMIT: Duration = 8_000;

/** The most characters of the body of one request. The body of a message of the channel has approximately 5000. */
export const RELAY_BODY_LIMIT = 65_536;

// A value of a header: visible ASCII and spaces. A line end in a value is a fault of the sender.
const headerText = (most: number): z.ZodString =>
  z
    .string()
    .min(1)
    .max(most)
    .regex(/^[\x20-\x7e]+$/u);

// The input of the procedure, as the host checks it before the handler.
const relayInput = z.strictObject({
  url: z.string().min(1).max(2048),
  id: headerText(256),
  timestamp: headerText(16),
  signature: headerText(2048),
  body: z.string().max(RELAY_BODY_LIMIT),
});

// The output of the procedure. The sender also checks it.
const relayOutput = z.strictObject({ status: z.int().min(100).max(599), retryAfter: z.string().max(64).exactOptional() });

/** One signed request for the relay: the URL of the receiver, the three headers of the signature, and the body as the sender signed it. */
export interface RelayRequest {
  readonly url: string;
  readonly id: string;
  readonly timestamp: string;
  readonly signature: string;
  readonly body: string;
}

/** The answer of the relay: the HTTP status for the sender, and the header `Retry-After` of the receiver. */
export interface RelayAnswer {
  readonly status: number;
  readonly retryAfter?: string;
}

/**
 * The outcome of a call:
 *
 * - `delivered`: the receiver took the request.
 * - `receiver-refused`: the receiver gave another status than 2xx.
 * - `bad-signature`: the signature or its time is wrong. The receiver got nothing.
 * - `other-receiver`: the URL is not the URL of the receiver of this copy. The receiver got nothing.
 * - `unreachable` and `timeout`: the receiver gave no answer.
 */
export type RelayOutcome = "delivered" | "receiver-refused" | "bad-signature" | "other-receiver" | "unreachable" | "timeout";

/** The options of the relay. */
export interface WebhookRelayOptions {
  /** The receiver of this copy, and the secrets that check each signature. */
  readonly receiver: { readonly url: string; readonly secrets: readonly WebhookSecret[] };
  /** The fetch of the request to the receiver. */
  readonly fetch: WebhookFetch;
  /** The User-Agent of the request to the receiver. */
  readonly userAgent: string;
  /** This function gives the wall time of the check of a signature. */
  readonly wall: () => Instant;
  /** The time limit of the request to the receiver. The default is `RELAY_SEND_LIMIT`. */
  readonly limit?: Duration;
  /** The sources of the signals. The default is the global providers. */
  readonly signals?: SignalSources;
}

// The status of an answer that the receiver did not give: a gateway with no answer, and a gateway with a late answer.
const NO_ANSWER = { unreachable: 502, timeout: 504 } as const;

// One request to the receiver in its own span. The span has no URL, because the path of a receiver can hold a key.
async function forward(options: WebhookRelayOptions, request: RelayRequest): Promise<readonly [RelayOutcome, RelayAnswer]> {
  const tracer = options.signals?.tracer ?? trace.getTracer(SERVICE_NAME);
  return tracer.startActiveSpan("POST", { kind: SpanKind.CLIENT, attributes: { "http.request.method": "POST" } }, async (span): Promise<readonly [RelayOutcome, RelayAnswer]> => {
    try {
      const response = await options.fetch(options.receiver.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "user-agent": options.userAgent,
          [WEBHOOK_HEADERS.id]: request.id,
          [WEBHOOK_HEADERS.timestamp]: request.timestamp,
          [WEBHOOK_HEADERS.signature]: request.signature,
        },
        body: request.body,
        // The signed body goes only to the receiver of the copy.
        redirect: "manual",
        signal: AbortSignal.timeout(options.limit ?? RELAY_SEND_LIMIT),
      });
      // The read of the body frees the connection. The sender reads only the status.
      await response.text();
      span.setAttribute("http.response.status_code", response.status);
      if (response.status >= 400) span.setStatus({ code: SpanStatusCode.ERROR });
      const wait = response.headers.get("retry-after");
      return [response.status >= 200 && response.status < 300 ? "delivered" : "receiver-refused", { status: response.status, ...(wait === null || wait.length > 64 ? {} : { retryAfter: wait }) }];
    } catch (error) {
      const outcome = error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unreachable";
      span.setAttribute("error.type", outcome);
      span.setStatus({ code: SpanStatusCode.ERROR, message: outcome });
      return [outcome, { status: NO_ANSWER[outcome] }];
    } finally {
      span.end();
    }
  });
}

// The text of the log record of each outcome.
const OUTCOME_TEXT: Readonly<Record<RelayOutcome, string>> = {
  delivered: "The relay gave a request of another copy to the receiver.",
  "receiver-refused": "The receiver refused a request of another copy.",
  "bad-signature": "The relay refused a request with a wrong signature or a wrong time.",
  "other-receiver": "The relay refused a request for another receiver.",
  unreachable: "The receiver gave no answer to a request of another copy.",
  timeout: "The receiver gave no answer in the time limit to a request of another copy.",
};

/** This function gives the work of the relay: the check of one request, and then the send to the receiver. */
export function webhookRelay(options: WebhookRelayOptions): (request: RelayRequest) => Promise<RelayAnswer> {
  const call = asyncProcedureSignals(RELAY_KEY, "The relay of a webhook request failed.", options.signals);
  const own = new URL(options.receiver.url).href;
  const work = async (request: RelayRequest): Promise<readonly [RelayOutcome, RelayAnswer]> => {
    if (URL.parse(request.url)?.href !== own) return ["other-receiver", { status: 404 }];
    const headers = new Headers({ [WEBHOOK_HEADERS.id]: request.id, [WEBHOOK_HEADERS.timestamp]: request.timestamp, [WEBHOOK_HEADERS.signature]: request.signature });
    const check = await verifyWebhook({ headers, body: request.body }, options.receiver.secrets, options.wall());
    return check.ok ? forward(options, request) : ["bad-signature", { status: 401 }];
  };
  return (request) =>
    call(async () => {
      const [outcome, answer] = await work(request);
      return [answer, { severity: outcome === "delivered" ? "INFO" : "WARN", body: OUTCOME_TEXT[outcome], counted: { [RELAY_OUTCOME_ATTRIBUTE]: outcome, "http.response.status_code": answer.status } }];
    });
}

/** This function gives the procedure of the relay. */
export function relayProcedures(options: WebhookRelayOptions): AnyProcedure[] {
  const relay = webhookRelay(options);
  return [
    createProcedure()
      .path([...RELAY_PATH])
      .input(relayInput)
      .output(relayOutput)
      .meta({ description: "The send of one signed webhook request of another copy to the receiver of this copy.", effects: { reads: [], writes: ["alerts.webhook"] } })
      .handler(async (input): Promise<RelayAnswer> => relay(input))
      .build(),
  ];
}

/** This function gives the base URL of the procedures of a relay, from the field `relayUrl` of another copy. */
export function relayBaseUrl(relayUrl: string): string {
  const url = new URL(relayUrl);
  return `${url.origin}${url.pathname === "/" ? "" : url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname}${RELAY_BASE_PATH}`;
}

/** The options of `relayedFetch`. */
export interface RelayedFetchOptions {
  /** The field `relayUrl` of the other copy. */
  readonly relayUrl: string;
  /** The token of the copies, the key `COPY_TOKEN` of `secrets.env`. */
  readonly token: string;
  /** The fetch of a request to a receiver that is not on a loopback address. */
  readonly direct: WebhookFetch;
  /** The fetch of the calls of the relay. The default is the global fetch at the time of each call. */
  readonly fetch?: typeof fetch;
}

/**
 * This function gives the fetch of the webhook channel of a copy that is not on the computer of the receiver. A request for
 * an `http:` URL goes through the relay, because the channel permits `http:` only for a loopback receiver. Each other
 * request goes direct. An answer of the relay has the status of the receiver. A relay that refuses the token gives 401.
 */
export function relayedFetch(options: RelayedFetchOptions): WebhookFetch {
  const client = new Client(new HttpTransport({ baseUrl: relayBaseUrl(options.relayUrl), defaultHeaders: { Authorization: `Bearer ${options.token}` }, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) }));
  const method = pathToMethod(RELAY_PATH);
  const answerOf = async (request: RelayRequest, signal: AbortSignal): Promise<RelayAnswer> => {
    try {
      return relayOutput.parse(await client.call<RelayRequest, unknown>(method, request, { signal }));
    } catch (error) {
      // The reason of the signal tells a time-out from a fault of the network.
      if (signal.aborted) throw signal.reason;
      if (error instanceof ClientError && REFUSED_CODES.has(error.code)) return { status: 401 };
      throw error;
    }
  };
  return async (url, init) => {
    if (new URL(url).protocol !== "http:") return options.direct(url, init);
    const sent = new Headers(init.headers);
    const answer = await answerOf(
      {
        url,
        id: sent.get(WEBHOOK_HEADERS.id) ?? "",
        timestamp: sent.get(WEBHOOK_HEADERS.timestamp) ?? "",
        signature: sent.get(WEBHOOK_HEADERS.signature) ?? "",
        body: init.body ?? "",
      },
      init.signal,
    );
    return { status: answer.status, text: async () => "", headers: new Headers(answer.retryAfter === undefined ? {} : { "retry-after": answer.retryAfter }) };
  };
}

// The codes of a call that the host refused because of its token.
const REFUSED_CODES: ReadonlySet<string> = new Set(["UNAUTHORIZED", "UNAUTHENTICATED", "FORBIDDEN"]);
