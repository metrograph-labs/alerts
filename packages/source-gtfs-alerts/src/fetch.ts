/**
 * The fetch function of a GTFS Realtime feed of service alerts. It reads the feed through polite-crawler as bytes, and
 * decodes the protobuf message. The request holds no place and no query of its own.
 *
 * The feed is a snapshot. Each fetch gives one census of the feed and one observation for each alert that has not ended.
 * The body of an alert holds no time of the fetch, and no end that is still to come (`stableAlert`). Thus an alert with no
 * change gives the same observation again, and the log keeps it one time. A differential feed lists only the changes, so
 * its list is not complete.
 */

import { type FetchOutcome, type FetchSignal, type Instant, type Watch } from "@mark1russell7/alerts";
import { acceptAny, createDocumentReader, createRequester, parsedOr, type RequestLimits, secretsOfUrl } from "@mark1russell7/alerts-fetch";
import type { Pace, Transport } from "polite-crawler/api";

import { sourceIdOf, type FeedPlaces, type GtfsFeed } from "./feed.ts";
import { alertText, censusText, ended, inEffect, NO_SERVICE, stableAlert } from "./map.ts";
import { decodeFeed, type FeedMessage } from "./proto.ts";

/** The longest time of one request when the source gives none, in milliseconds. */
export const FEED_TIMEOUT_MS = 30_000;

/** The media type of each observation. The fetch gives JSON that it makes from the decoded feed. */
export const BODY_TYPE = "application/json";

/** The value of the incrementality `DIFFERENTIAL` in the GTFS Realtime reference. */
export const DIFFERENTIAL = 1;

/** The options of the fetch function of a feed. */
export interface GtfsFetchOptions {
  /** The config of the feed. */
  readonly feed: GtfsFeed;
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The shortest time between two requests to the host, in milliseconds. The default is 1000. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is `FEED_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
  /**
   * This function gives the places of the feed at each map (AL-83). Thus a new read of the static feed needs no new start.
   * When it gives `undefined`, the map uses the field `places` of the feed.
   */
  readonly places?: () => FeedPlaces | undefined;
}

/** The input of the fetch function, as the contract gives it. */
export interface GtfsFetchInput {
  readonly watch: Watch;
}

/** The bodies of one decoded feed, and the time of its data. */
export interface FeedBodies {
  /** The body of the census, then the body of each alert that has not ended. */
  readonly bodies: readonly string[];
  /** False for a differential feed: its list holds only the changes. */
  readonly complete: boolean;
  /** The time of the feed, from its header. */
  readonly asOf?: Instant;
}

/**
 * This function gives the bodies of one decoded feed at the time of a fetch. The census counts the alerts in effect at
 * the time of the feed. An entity that the feed deletes, or that has no alert, gives no body.
 */
export function feedBodies(feed: Pick<GtfsFeed, "id">, message: FeedMessage, fetched: Instant): FeedBodies {
  const seconds = message.header?.timestamp;
  const asOf = seconds === undefined || seconds <= 0 ? undefined : seconds * 1000;
  const at = asOf ?? fetched;
  const entities = message.entity ?? [];
  const alerts = entities.filter((entity) => entity.isDeleted !== true && entity.alert !== undefined);
  const active = alerts.filter((entity) => inEffect(entity.alert!, at));
  const census = censusText({
    feed: feed.id,
    at: new Date(at).toISOString(),
    entities: entities.length,
    alerts: alerts.length,
    active: active.length,
    noService: active.filter((entity) => entity.alert!.effect === NO_SERVICE).length,
  });
  const open = alerts.filter((entity) => !ended(entity.alert!, fetched));
  const bodies = [...new Set([census, ...open.map((entity) => alertText(feed.id, entity.id ?? "", stableAlert(entity.alert!, fetched)))])];
  return { bodies, complete: message.header?.incrementality !== DIFFERENTIAL, ...(asOf === undefined ? {} : { asOf }) };
}

/** This function decodes the bytes of a feed, or gives `undefined` for bytes that are not a feed. */
function decodeOrUndefined(bytes: Uint8Array): FeedMessage | undefined {
  try {
    return decodeFeed(bytes);
  } catch {
    return undefined;
  }
}

/**
 * This function makes the fetch function of a feed. The fetch does not throw for a failure of the source: it gives
 * `{ ok: false }`. It throws only when the signal of the caller aborts.
 *
 * Each fetch is one conditional GET (`poll` of polite-crawler) of the feed, with the `ETag` or `Last-Modified` of the
 * last full answer. A 304 answer has no body. Then the fetch decodes the bytes of the last full answer again.
 */
export function createGtfsFetch(options: GtfsFetchOptions): (input: GtfsFetchInput, signal?: FetchSignal) => Promise<FetchOutcome> {
  const { feed } = options;
  const source = sourceIdOf(feed);
  const target = new URL(feed.url);
  const path = `${target.pathname}${target.search}`;
  // A failure text names the feed with no query: a parameter whose name the requester does not know can hold a key.
  const shown = `${target.origin}${target.pathname}`;
  const requester = createRequester({
    source,
    pace: options.pace,
    transport: options.transport,
    baseUrl: target.origin,
    // A server that gives its own type, for example `application/protocol-buffer`, refuses an Accept with no `*/*` by a 406 (AL-284).
    headers: { accept: acceptAny("application/x-protobuf, application/octet-stream;q=0.9"), "user-agent": options.userAgent },
    timeoutMs: options.timeoutMs ?? FEED_TIMEOUT_MS,
    limits: options.limits,
    secrets: secretsOfUrl(target),
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
  });
  const reader = createDocumentReader<FeedMessage>(requester, { keep: "value" });

  return async (_input, signal) => {
    const document = await reader.get(
      {
        path,
        what: "the service alerts of the transit feed",
        read: "bytes",
        shown,
        parse: ({ bytes }) => parsedOr(bytes && decodeOrUndefined(bytes), { ok: false, kind: "network", message: "the answer is not a GTFS Realtime feed" }),
      },
      signal,
    );
    if (!document.ok) return document;
    const { bodies, complete, asOf } = feedBodies(feed, document.value, document.fetched);
    const observations = bodies.map((body) => document.observation({ contentType: BODY_TYPE, body, idUrl: `${requester.baseUrl}${path}` }));
    return { ok: true, observations, complete, ...(asOf === undefined ? {} : { asOf }) };
  };
}
