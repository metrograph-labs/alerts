/**
 * The fetch function of the price sources. Each fetch asks the provider for the past points of its series through polite-crawler. A request
 * names the public series of the source, and no holding of a person.
 *
 * One observation is one series with its past points. A series with no new point gives the same body, and thus the same id. The API of EIA
 * takes its key only in the query. Thus the fetch removes the key from each URL and each message that it gives.
 */

import { type FetchFailure, type FetchOutcome, type FetchSignal, type Observation } from "@mark1russell7/alerts";
import { createDocumentReader, createRequester, failureByCode, MALFORMED_BODY, type DocumentAnswer, type RequestLimits } from "@mark1russell7/alerts-fetch";
import type { Pace, Transport } from "polite-crawler/api";

import type { PriceProvider, PriceRequest } from "./provider.ts";
import type { Point } from "./rule.ts";

/** The content type of each observation: the JSON of one `SeriesBody`. */
export const PRICE_CONTENT_TYPE = "application/json";

/** The shortest time between two requests to a host. */
export const MIN_INTERVAL_MS = 2000;

/** The body of one observation: one series and its points, in the order of the days. */
export interface SeriesBody {
  /** The id of the series, for example `fx-eur`. */
  readonly series: string;
  readonly points: readonly Point[];
}

/** The options of the fetch function. */
export interface PriceFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The API key of a provider that needs one. No URL or message of the fetch holds it. */
  readonly apiKey?: string;
  /** The base URL. The default is the base URL of the provider. A test gives a different URL. */
  readonly baseUrl?: string;
  /** The shortest time between two requests to the host, in milliseconds. The default is `MIN_INTERVAL_MS`. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/** The value of one answer: one body for each series with a point. */
interface PriceBodies {
  readonly bodies: readonly string[];
  /** True: each series of the request has a point, and each point is valid. */
  readonly whole: boolean;
}

/**
 * This function makes the fetch function of a provider. The fetch does not throw for a failure of the source: it gives `{ ok: false }`. It
 * throws only when the signal of the caller aborts. A failure of one request does not lose the series of the other request. The outcome is
 * then not complete, and so it is when a series has no point.
 */
export function createPriceFetch(provider: PriceProvider, options: PriceFetchOptions): (signal?: FetchSignal) => Promise<FetchOutcome> {
  const { id } = provider.descriptor;
  const key = options.apiKey === undefined ? "" : `&api_key=${encodeURIComponent(options.apiKey)}`;
  const requester = createRequester({
    source: id,
    pace: options.pace,
    transport: options.transport,
    baseUrl: options.baseUrl ?? provider.baseUrl,
    headers: { accept: provider.accept, "user-agent": options.userAgent },
    minIntervalMs: options.minIntervalMs ?? MIN_INTERVAL_MS,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    limits: options.limits,
    secrets: options.apiKey === undefined ? [] : [options.apiKey],
    ...(provider.failures === undefined ? {} : { refine: failureByCode(provider.failures) }),
  });
  // The path of a request changes from day to day, so the reader keeps one answer for each stable path.
  const reader = createDocumentReader<PriceBodies>(requester, { keep: "value" });

  const readOne = (request: PriceRequest, signal: FetchSignal | undefined): Promise<DocumentAnswer<PriceBodies>> =>
    reader.get(
      {
        name: request.stable,
        path: `${request.path}${key}`,
        what: request.what,
        parse: ({ body }) => {
          const read = provider.read(body);
          if (read === "cut") return MALFORMED_BODY;
          if (read === "other") return { ok: false, kind: "server", message: "the answer is not a list of prices, so the format changed" };
          const bodies = request.series.flatMap(({ id: series, code }) => {
            const points = read.points.get(code);
            return points === undefined ? [] : [JSON.stringify({ series, points } satisfies SeriesBody)];
          });
          if (bodies.length === 0) return { ok: false, kind: "server", message: "the answer has no price of the series" };
          return { ok: true, value: { bodies, whole: read.invalid === 0 && bodies.length === request.series.length } };
        },
      },
      signal,
    );

  return async (signal) => {
    const observations: Observation[] = [];
    let failure: FetchFailure | undefined;
    let answered = 0;
    let whole = true;
    for (const request of provider.requests(options.pace.now())) {
      const read = await readOne(request, signal);
      if (!read.ok) {
        failure ??= read.failure;
        continue;
      }
      answered += 1;
      whole &&= read.value.whole;
      const idUrl = `${requester.baseUrl}${request.stable}`;
      observations.push(...read.value.bodies.map((body) => read.observation({ contentType: PRICE_CONTENT_TYPE, body, idUrl })));
    }
    if (failure !== undefined && answered === 0) return { ok: false, failure };
    return { ok: true, observations, complete: failure === undefined && whole };
  };
}
