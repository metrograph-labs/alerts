/**
 * The fetch function of the source of Wikimedia. Each fetch continues the stream of changes at the last event of the fetch before, and
 * reads it up to the present. The stream has no filter on the server: on 2026-11-18 it gave 4.1 GB each day. Thus the copy gives a limit
 * of the volume. When a fetch reaches the limit, the next fetch starts at a new time and does not try to read the gap. The source then
 * reads a sample of the edits, and each rate uses only the time that the source read.
 *
 * The window of the edits is in the memory of the source. After a start of the program, the window fills again.
 */

import { observationId, type Cursor, type FetchFailure, type FetchOutcome, type FetchSignal } from "@mark1russell7/alerts";
import { createRequester, type RequesterOptions, type RequestPace } from "@mark1russell7/alerts-fetch";
import { createEventStream } from "@mark1russell7/alerts-fetch/events";
import type { FetchLike, Transport } from "polite-crawler/api";

import { activityOf, isBurst, isWide, LOOKUP, rateOf, type Item } from "./burst.ts";
import { WIKIMEDIA_INTERVAL } from "./descriptor.ts";
import { createEditWindow, eventTime, readEdit, WINDOW_MS } from "./edits.ts";
import { askItems, askNormal, MAX_TITLES, METRICS_BASE_URL, WIKIDATA_BASE_URL } from "./lookup.ts";
import { SOURCE_ID, type Burst, type ReadBody } from "./map.ts";

/** The base URL of the streams. */
export const STREAM_BASE_URL = "https://stream.wikimedia.org";

/** The path of the stream of the recent changes. */
export const STREAM_PATH = "/v2/stream/recentchange";

/** The content type of each observation: the JSON of one `ReadBody`. */
export const READ_CONTENT_TYPE = "application/json";

/**
 * The longest time of one read of the stream, in milliseconds. A pass of the runtime waits for each of its fetches, thus a long read
 * holds the alerts of the other sources. A read that does not reach the present continues at the next fetch.
 */
export const MAX_READ_MS = 10_000;

/** The most requests to Wikidata in one fetch. Each request has the busy articles of one wiki. */
export const MAX_ITEM_REQUESTS = 8;

/** The most requests for a normal rate in one fetch. */
export const MAX_HISTORY_REQUESTS = 8;

/** The time that the source keeps a normal rate, in milliseconds: one day. */
export const NORMAL_LIFE_MS = 86_400_000;

/** The options of the fetch function. */
export interface WikimediaFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: RequestPace;
  /** The transport of the lookups. It does not follow redirects. */
  readonly transport: Transport;
  /** The function that opens the stream. The `fetch` of Node.js has this form. */
  readonly open: FetchLike;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The most bytes of the stream in one day. */
  readonly bytesPerDay: number;
  /** The shortest time between two requests to one host, in milliseconds. */
  readonly minIntervalMs?: number;
  /** The longest time of one read of the stream, in milliseconds. The default is `MAX_READ_MS`. */
  readonly maxReadMs?: number;
}

/** The start of the next read, in the fields of the cursor. A cursor with no `id` starts a new sample. */
function resumeOf(cursor: Cursor | undefined, now: number): string | undefined {
  const at = Number(cursor?.["at"] ?? Number.NaN);
  // After a long stop, the events of the gap cost much volume and tell nothing of the present.
  return now - at <= 2 * WIKIMEDIA_INTERVAL ? cursor?.["id"] : undefined;
}

/** This function parses the data of one event. Data that is not JSON gives `undefined`. */
function changeOf(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/** This function rounds a rate, so that the body of an observation stays short. */
const rounded = (value: number): number => Math.round(value * 10_000) / 10_000;

/**
 * This function makes the fetch function. The fetch does not throw for a failure of the source: it gives `{ ok: false }`. It throws only
 * when the signal of the caller aborts. A failure of a lookup does not lose the read: the outcome is then not complete, and the next
 * fetch tries again.
 */
export function createWikimediaFetch(options: WikimediaFetchOptions): (cursor?: Cursor, signal?: FetchSignal) => Promise<FetchOutcome> {
  const { pace, userAgent } = options;
  const window = createEditWindow();
  const items = new Map<string, Item>();
  // The busy articles with no item, and the time of their lookup. An article can get its item later.
  const without = new Map<string, number>();
  const normals = new Map<string, { readonly perHour: number; readonly at: number }>();
  const maxBytes = Math.max(1, Math.floor((options.bytesPerDay * WIKIMEDIA_INTERVAL) / 86_400_000));
  const maxMs = options.maxReadMs ?? MAX_READ_MS;

  const common = { source: SOURCE_ID, pace, ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }) } satisfies Partial<RequesterOptions>;
  const headers = { accept: "application/json", "user-agent": userAgent };
  const wikidata = createRequester({ ...common, transport: options.transport, baseUrl: WIKIDATA_BASE_URL, headers });
  const metrics = createRequester({ ...common, transport: options.transport, baseUrl: METRICS_BASE_URL, headers });
  const streams = createRequester({
    ...common,
    transport: options.transport,
    baseUrl: STREAM_BASE_URL,
    headers: { accept: "text/event-stream", "user-agent": userAgent },
    timeoutMs: maxMs + 15_000,
  });

  /** This function finds the items of the busy articles that have none. The wikis with the most edits come first. */
  async function findItems(now: number, signal: FetchSignal | undefined): Promise<boolean> {
    for (const [id, item] of items) if (activityOf(item, window) === undefined) items.delete(id);
    for (const [key, at] of without) if (now - at > WINDOW_MS) without.delete(key);
    const known = new Set([...items.values()].flatMap(({ titles }) => [...titles].map(([wiki, title]) => `${wiki}\t${title}`)));
    const wikis = new Map<string, { edits: number; readonly titles: string[] }>();
    for (const { wiki, title, edits, editors } of [...window.busy(LOOKUP.edits)].sort((a, b) => b.edits - a.edits)) {
      const key = `${wiki}\t${title}`;
      if (editors.size < LOOKUP.editors || known.has(key) || without.has(key)) continue;
      const entry = wikis.get(wiki) ?? { edits: 0, titles: [] };
      if (entry.titles.length >= MAX_TITLES) continue;
      entry.edits += edits;
      entry.titles.push(title);
      wikis.set(wiki, entry);
    }
    let whole = true;
    for (const [wiki, { titles }] of [...wikis].sort(([, a], [, b]) => b.edits - a.edits).slice(0, MAX_ITEM_REQUESTS)) {
      const asked = await askItems(wikidata, wiki, titles, signal);
      if (!asked.ok) {
        whole = false;
        continue;
      }
      for (const item of asked.value) items.set(item.id, item);
      const found = new Set(asked.value.map((item) => item.titles.get(wiki)));
      for (const title of titles) if (!found.has(title)) without.set(`${wiki}\t${title}`, now);
    }
    return whole;
  }

  /** This function gives the bursts of the window. It asks for a normal rate only for a wide activity. */
  async function findBursts(now: number, signal: FetchSignal | undefined): Promise<{ readonly bursts: readonly Burst[]; readonly whole: boolean }> {
    const hours = window.hours();
    const wide = [...items.values()].flatMap((item) => activityOf(item, window) ?? []).filter(isWide).sort((a, b) => b.edits - a.edits);
    for (const [key, { at }] of normals) if (now - at > NORMAL_LIFE_MS) normals.delete(key);
    const bursts: Burst[] = [];
    let whole = true;
    let requests = 0;
    for (const activity of wide) {
      const key = `${activity.main.wiki}\t${activity.main.title}`;
      let normal = normals.get(key);
      if (normal === undefined) {
        if (requests >= MAX_HISTORY_REQUESTS) {
          whole = false;
          continue;
        }
        requests += 1;
        const asked = await askNormal(metrics, activity.main, now, signal);
        if (!asked.ok) {
          whole = false;
          continue;
        }
        normal = { perHour: asked.value, at: now };
        normals.set(key, normal);
      }
      const rate = rateOf(activity, hours, normal.perHour);
      if (!isBurst(rate)) continue;
      const { item, edits, editors, languages } = activity;
      bursts.push({ item: item.id, label: item.label, edits, editors, languages, perHour: rounded(rate.perHour), normal: rounded(rate.normal) });
    }
    return { bursts, whole };
  }

  // The id of a cursor whose next event is over the limit. A failed fetch gives no cursor, so the runtime keeps the old one.
  let blocked: string | undefined;

  return async (cursor, signal) => {
    const started = pace.now();
    const wanted = resumeOf(cursor, started);
    const resume = wanted === blocked ? undefined : wanted;
    let [first, last, edits] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0];
    const stream = createEventStream({
      open: options.open,
      maxBytes,
      maxMs,
      clock: pace.clock,
      take: ({ data }) => {
        const change = changeOf(data);
        const at = eventTime(change);
        if (at === undefined) return true;
        first = Math.min(first, at);
        last = Math.max(last, at);
        const edit = readEdit(change);
        if (edit !== undefined) {
          window.add(edit);
          edits += 1;
        }
        return at < started;
      },
    });
    const since = new URLSearchParams({ since: new Date(started - WIKIMEDIA_INTERVAL).toISOString() });
    const path = resume === undefined ? `${STREAM_PATH}?${since.toString()}` : STREAM_PATH;
    const requested = await streams.send({ path, what: "the recent changes", transport: stream.transport, ...(resume === undefined ? {} : { headers: { "last-event-id": resume } }) }, signal);
    if (!requested.ok) return { ok: false, failure: requested.failure };
    const read = stream.read();
    // A resumed read starts at the last event of the read before, so the two times join.
    if (resume !== undefined) first = Math.min(first, Number(cursor?.["at"]));
    if (last <= first) {
      if (read.end === "too-large") blocked = resume;
      const failure: FetchFailure = { kind: "server", message: `the stream gave no change with a time, and the read ended with "${read.end}"${read.cause === undefined ? "" : `: ${read.cause}`}` };
      return { ok: false, failure };
    }
    window.cover(first, last);
    window.prune(last);
    const found = await findItems(last, signal);
    const { bursts, whole } = await findBursts(last, signal);
    const body: ReadBody = { at: last, minutes: rounded((last - first) / 60_000), edits, events: read.events, bytes: read.bytes, end: read.end, ...(read.cause === undefined ? {} : { cause: read.cause }), bursts };
    const text = JSON.stringify(body);
    return {
      ok: true,
      observations: [
        {
          id: observationId({ source: SOURCE_ID, contentType: READ_CONTENT_TYPE, url: requested.url, body: text }),
          source: SOURCE_ID,
          fetched: pace.now(),
          contentType: READ_CONTENT_TYPE,
          body: text,
          transport: { url: requested.url, status: requested.answer.reply.status, latency: requested.latency },
        },
      ],
      complete: found && whole,
      // A read that reached the limit of the volume does not resume: the next read is a new sample. A read that met an event over the
      // limit does not resume either, because the next read meets the same event first. The cursor then has no `id`. An outcome with no
      // cursor keeps the old one in the runtime, and the next read then adds the same edits again.
      cursor: read.lastId === undefined || read.end === "bytes" || read.end === "too-large" ? { at: String(last) } : { id: read.lastId, at: String(last) },
    };
  };
}
