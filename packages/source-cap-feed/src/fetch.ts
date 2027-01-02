/**
 * The fetch function of the source of a CAP feed. It asks for the index of the feed, and then for each new message of
 * the index, through polite-crawler. The index is a fixed URL, so a request names no place of the watch.
 *
 * The fetch keeps the state of each entry of the last index in memory. This state is the observation of its message
 * and the count of its failed tries. An entry that leaves the index leaves the state. After a restart, the fetch asks for each
 * message of the index again, and the log knows the observations by their ids.
 */

import { observationId, type FetchFailure, type FetchOutcome, type FetchSignal, type Instant, type Observation, type Watch } from "@mark1russell7/alerts";
import { acceptAny, createChangeReader, createRequester, MALFORMED_BODY, type ParsedDocument, type Requester, type RequestLimits } from "@mark1russell7/alerts-fetch";
import { readCapIndex, splitFeed, type CapIndexEntry, type CapIndexMark } from "@mark1russell7/alerts-format-cap";
import type { Pace, Reply, Transport } from "polite-crawler/api";

import { DEFAULT_PER_FETCH, feedProblems, httpsBase, type CapFeed } from "./feed.ts";

/**
 * The count of failed tries of one message before the fetch sets the message aside. A message that is set aside
 * stays aside until the index changes its entry. The value 3 is a shortcut with no measure. It ends when the
 * health of the sources has the counts of failed messages.
 */
export const SET_ASIDE_AFTER = 3;

/** The media types of each request: the index (Atom or RSS) and the CAP messages. */
const ACCEPT = "application/cap+xml, application/atom+xml, application/rss+xml, application/xml, text/xml";

/** The options of the fetch function of the source of a CAP feed. */
export interface CapFeedFetchOptions {
  /** The config of the feed. */
  readonly feed: CapFeed;
  /** The pace of polite-crawler: the host scheduler and the clock. The feeds of one host share its pace. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The shortest time between two requests to a host, in milliseconds. The default is 1000. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is 15000. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/** The input of the fetch function, as the contract gives it. */
export interface CapFeedFetchInput {
  readonly watch: Watch;
}

/** The state of one message of the last index. */
interface EntryState {
  /** The marks of the entries of the message, at the time when it was new. */
  readonly marks: ReadonlySet<string>;
  /** The URL of the message, resolved on the URL of the index. */
  readonly url: string;
  /** The base of the URL, when the fetch can ask for it: the base of the index or a message base of the config. */
  readonly base: string | undefined;
  /** The observation of the message, after a whole answer. */
  observation?: Observation;
  /** True: an outcome of the fetch gave the observation. */
  given: boolean;
  /** The count of failed tries. At `SET_ASIDE_AFTER`, the message is set aside. */
  failures: number;
}

const markText = ({ id, updated }: CapIndexMark): string => JSON.stringify([id, updated ?? null]);

/**
 * This function gives the marks of a message: the id and the time of each entry with its link. A message with a new mark is a new
 * message, so the fetch asks for it again. A message that only loses an entry, for example the entry of one area, stays the same.
 */
const marksOf = (entry: CapIndexEntry): Set<string> => new Set([entry, ...(entry.joined ?? [])].map(markText));

/** This function gives the observation of one message: its whole body, with the validators of the answer. */
export function observationOf(feed: CapFeed, reply: Reply, url: string, fetched: Instant, latency: number): Observation {
  const contentType = reply.headers["content-type"] ?? "application/cap+xml";
  const etag = reply.headers["etag"];
  const lastModified = reply.headers["last-modified"];
  return {
    id: observationId({ source: feed.id, contentType, url, body: reply.body }),
    source: feed.id,
    fetched,
    contentType,
    body: reply.body,
    transport: {
      url,
      status: reply.status,
      latency,
      ...(etag === undefined ? {} : { etag }),
      ...(lastModified === undefined ? {} : { lastModified }),
    },
  };
}

/**
 * This function makes the fetch function of the source of one feed. It throws for a config with problems. The fetch
 * does not throw for a failure of the source: it gives `{ ok: false }`. It throws only when the signal of the caller
 * aborts.
 *
 * Each fetch is one conditional GET (`poll` of polite-crawler) of the index, and one GET of each new message, at most
 * `perFetch` of them. The other new messages wait for the next fetch. The fetch gives no cursor.
 *
 * - A failure of the index fails the fetch. A cut index, or an answer that is not an index, also deletes the condition.
 * - A failure of a host stops the requests of the fetch, because the next requests to the host fail too.
 * - A refused message, or a cut message, counts one failed try. The fetch goes on to the next message.
 * - A fetch with a failure and no new observation fails. A fetch with new observations gives them.
 * - The fetch does not follow a link to another base. It sets the message aside at once.
 *
 * The outcome is complete when the fetch has the observation of each entry of the index. Then a snapshot feed gives
 * each observation of the index, and a stream feed gives only the new observations.
 */
export function createCapFeedFetch(options: CapFeedFetchOptions): (input: CapFeedFetchInput, signal?: FetchSignal) => Promise<FetchOutcome> {
  const { feed } = options;
  const problems = feedProblems(feed);
  if (problems.length > 0) throw new Error(`The config of the CAP feed ${feed.id} has problems: ${problems.join(". ")}.`);
  const indexBase = httpsBase(feed.url) ?? feed.url;
  const indexUrl = new URL(feed.url);
  const indexPath = `${indexUrl.pathname}${indexUrl.search}`;
  const bases = new Set([indexBase, ...(feed.messageBases ?? [])]);
  const perFetch = feed.perFetch ?? DEFAULT_PER_FETCH;
  const now = options.pace.now;
  const requesters = new Map<string, Requester>();
  const requesterOf = (base: string): Requester => {
    const known = requesters.get(base);
    if (known !== undefined) return known;
    const requester = createRequester({
      source: feed.id,
      pace: options.pace,
      transport: options.transport,
      baseUrl: base,
      headers: { accept: acceptAny(ACCEPT), "user-agent": options.userAgent },
      ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      limits: options.limits,
    });
    requesters.set(base, requester);
    return requester;
  };
  // The value of the index is the refusals of its new entries. An index that did not change has none.
  const indexes = createChangeReader<readonly FetchFailure[]>(requesterOf(indexBase));
  // The messages of the last index by their link, in its order, and a lossy problem of the last index: an entry with no link.
  let entries = new Map<string, EntryState>();
  let lossy = false;

  /** This function reads the index, and it puts its entries in the state. It gives the refusals of the new entries. */
  const takeIndex = (body: string): ParsedDocument<readonly FetchFailure[]> => {
    const read = readCapIndex(body);
    if (!read.ok) return read.malformed ? MALFORMED_BODY : { ok: false, kind: "server", message: `the answer is not the index of a CAP feed (${read.reason})` };
    lossy = read.problems.some((problem) => problem.lossy === true);
    const refused: FetchFailure[] = [];
    const next = new Map<string, EntryState>();
    for (const entry of read.entries) {
      const marks = marksOf(entry);
      const known = entries.get(entry.link);
      if (known !== undefined && marks.isSubsetOf(known.marks)) {
        next.set(entry.link, known);
        continue;
      }
      const link = URL.canParse(entry.link, feed.url) ? new URL(entry.link, feed.url).href : undefined;
      const base = link === undefined ? undefined : httpsBase(link);
      if (link === undefined || base === undefined || !bases.has(base)) {
        refused.push({ kind: "refused", message: `the link ${entry.link} of the entry ${entry.id} is not on a base of the feed` });
        next.set(entry.link, { marks, url: link ?? entry.link, base: undefined, given: false, failures: SET_ASIDE_AFTER });
        continue;
      }
      next.set(entry.link, { marks, url: link, base, given: false, failures: 0 });
    }
    entries = next;
    return { ok: true, value: refused };
  };

  return async (_input, signal) => {
    const index = await indexes.get({ path: indexPath, what: `the index of the CAP feed ${feed.title}`, parse: ({ body }) => takeIndex(body) }, signal);
    if (!index.ok) return index;
    let failure: FetchFailure | undefined = index.value?.[0];
    let asked = 0;
    for (const state of entries.values()) {
      if (asked >= perFetch) break;
      if (state.observation !== undefined || state.base === undefined || state.failures >= SET_ASIDE_AFTER) continue;
      asked += 1;
      const url = new URL(state.url);
      const requested = await requesterOf(state.base).send({ path: `${url.pathname}${url.search}`, what: `a message of the CAP feed ${feed.title}`, optional: true }, signal);
      if (!requested.ok) {
        failure = requested.failure;
        // Only an answer to this message counts against it. A host that rests tells nothing about the message.
        if (requested.failure.kind !== "refused" || requested.notSent !== undefined) break;
        state.failures += 1;
        continue;
      }
      if (!splitFeed(requested.answer.reply.body).whole) {
        failure = { kind: MALFORMED_BODY.kind, message: `${MALFORMED_BODY.message}: ${requested.url}` };
        state.failures += 1;
        continue;
      }
      state.observation = observationOf(feed, requested.answer.reply, requested.url, now(), requested.latency);
    }
    const states = [...entries.values()];
    const fresh = states.flatMap((state) => (state.observation !== undefined && !state.given ? [state.observation] : []));
    if (failure !== undefined && fresh.length === 0) return { ok: false, failure };
    for (const state of states) if (state.observation !== undefined) state.given = true;
    const complete = !lossy && states.every((state) => state.observation !== undefined);
    const all = states.flatMap((state) => (state.observation === undefined ? [] : [state.observation]));
    return { ok: true, observations: feed.listing === "snapshot" && complete ? all : fresh, complete };
  };
}
