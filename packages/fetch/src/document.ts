/**
 * The reader of a document: one request whose body a source parses. Each source had these four steps by hand, and the copies
 * became different. The reader has them one time:
 *
 * 1. A conditional GET. The reader keeps the validators of an answer only together with its parsed body.
 * 2. The 304 rule. A 304 gives the kept document again. A 304 with no kept document is a fault of the connection.
 * 3. The bad-body rule. A body that does not parse is a failure, and it is not the base of a later 304.
 * 4. The observation. Its id, its source, its time and its URL come from the request, and the URL has no secret.
 */

import { observationId, type FetchFailure, type FetchSignal, type Instant, type Observation, type SourceId } from "@mark1russell7/alerts";
import { keptReplies, type Condition, type Conditions, type Reply } from "polite-crawler/api";

import type { Failed, RequestPath, Requester } from "./request.ts";

/** The parts of an observation that a source gives. */
export interface ObservationPart {
  /** The content type of the body of the observation. */
  readonly contentType: string;
  /** The body of the observation as text. */
  readonly body: string;
  /**
   * The URL that makes the id of the observation. Give a URL with no time in its query. The default is the URL of the request.
   */
  readonly idUrl?: string;
}

/** The facts of an answer that a source needs for its observations. */
export interface DocumentFacts {
  /** The URL of the request, with no secret of the requester. */
  readonly url: string;
  /** The status of the answer. It is 304 for a document that the reader gives again. */
  readonly status: number;
  /** The time of the transport, in milliseconds. */
  readonly latency: number;
  /** The time of the answer. */
  readonly fetched: Instant;
  /** This method makes an observation of the answer. */
  observation(part: ObservationPart): Observation;
}

/** The result of a parse that does not accept the body. The reader puts the URL of the document at the end of the message. */
export interface BadDocument {
  readonly ok: false;
  /**
   * The kind is `network` for a body that is cut or broken, and `server` for a whole body of a different form. It is `rate-limited` for
   * a server that tells of its limit in the body of a good status.
   */
  readonly kind: "network" | "server" | "rate-limited";
  readonly message: string;
}

/** The result of the parse of a body. */
export type ParsedDocument<T> = { readonly ok: true; readonly value: T } | BadDocument;

/** The result of a parse for a body that is cut or broken. A new try can give the whole body. */
export const MALFORMED_BODY: BadDocument = { ok: false, kind: "network", message: "truncated or malformed body" };

/**
 * This function gives the result of a parse: the value, or `MALFORMED_BODY` for the value `undefined`. Use it for a parser that gives
 * `undefined` for a bad body.
 */
export const parsedOr = <T>(value: T | undefined, bad: BadDocument = MALFORMED_BODY): ParsedDocument<T> => (value === undefined ? bad : { ok: true, value });

/** The request of one document, with the parser of its body. */
export interface DocumentRequest<T> extends RequestPath {
  /** The body of a POST. With a body, the request has no condition. */
  readonly body?: string;
  /**
   * The name of the document in the text of a failure of its body. Give it when the query can hold a key that the requester does not know. The default is the URL of the request.
   */
  readonly shown?: string;
  /**
   * The parser of the body. It gets the reply and the facts of the answer. When the reader keeps replies, the parser reads the kept
   * reply again after a 304, with the facts of the answer that had the body.
   */
  readonly parse: (reply: Reply, facts: DocumentFacts) => ParsedDocument<T> | Promise<ParsedDocument<T>>;
}

/** An earlier document, from a store of the caller. */
export interface DocumentCopy<T> {
  /** The validators of the answer that gave the document. With none, the request has no condition. */
  readonly condition?: Condition | undefined;
  /** This method gives the document, or `undefined` when the store lost it. It gets the URL of the request, with no secret. */
  readonly document: (url: string) => { readonly value: T } | undefined | Promise<{ readonly value: T } | undefined>;
}

/** A document: its value with the facts of the last answer. */
export interface ReadDocument<T> extends DocumentFacts {
  readonly ok: true;
  readonly value: T;
  /** The reply with the body. A document that the reader gives again after a 304 has none. */
  readonly reply?: Reply;
  /** The validators for the next request of the same URL. */
  readonly condition?: Condition;
}

/** A request with no document. */
export interface NoDocument {
  readonly ok: false;
  readonly failure: FetchFailure;
  /** The failed request. It is absent when the server answered, but the answer gave no document. */
  readonly requested?: Failed;
}

/**
 * This function gives the maker of the observations of one answer. Each source makes its observations with it, thus the id has the
 * same four parts in each source. Use it in a function that has no `DocumentFacts`, or for an answer of more than one request.
 */
export const createObserver =
  (source: SourceId, fetched: Instant, transport: Observation["transport"]): ((part: ObservationPart) => Observation) =>
  ({ contentType, body, idUrl }) => {
    const url = idUrl ?? transport.url;
    return { id: observationId({ source, contentType, ...(url === undefined ? {} : { url }), body }), source, fetched, contentType, body, transport };
  };

/** This function gives the transport of an answer, with the validators of the reply. An absent validator adds no field. */
export function transportOf({ status, headers }: Reply, url: string, latency: number): Observation["transport"] {
  const { etag, "last-modified": lastModified } = headers;
  return { url, status, latency, ...(etag === undefined ? {} : { etag }), ...(lastModified === undefined ? {} : { lastModified }) };
}

const bad = ({ kind, message }: BadDocument, url: string): NoDocument => ({ ok: false, failure: { kind, message: `${message}: ${url}` } });

/** This function makes the facts of an answer of a requester. */
function factsOf({ source }: Requester, url: string, status: number, latency: number, fetched: Instant): DocumentFacts {
  return {
    url,
    status,
    latency,
    fetched,
    observation: createObserver(source, fetched, { url, status, latency }),
  };
}

/**
 * This function reads one document with one request. Give the last copy of the document when a store keeps it. A request with a copy is conditional, and a 304 gives the document of the copy. A failure with no
 * field `requested` tells that the copy must go, because the server does not confirm it. Only the abort of the caller throws.
 */
export async function readDocument<T>(
  requester: Requester,
  { parse, body, shown, ...request }: DocumentRequest<T>,
  copy?: DocumentCopy<T>,
  signal?: FetchSignal,
): Promise<ReadDocument<T> | NoDocument> {
  let condition = copy?.condition;
  const conditions: Conditions = { get: () => condition, set: (_url, next) => void (condition = next) };
  const requested = await requester.get(body === undefined ? { ...request, ...(copy === undefined ? {} : { conditions }) } : { ...request, body }, signal);
  if (!requested.ok) return { ok: false, failure: requested.failure, requested };
  const { url, answer, latency } = requested;
  const facts = factsOf(requester, url, answer.reply.status, latency, requester.now());
  const next = (): { readonly condition?: Condition } => (condition === undefined ? {} : { condition });
  if (answer.classified.outcome === "not-modified") {
    const kept = await copy?.document(url);
    if (kept === undefined) return bad({ ok: false, kind: "network", message: "a 304 answer with no earlier full answer" }, shown ?? url);
    return { ok: true, ...facts, value: kept.value, ...next() };
  }
  const parsed = await parse(answer.reply, facts);
  return parsed.ok ? { ok: true, ...facts, value: parsed.value, reply: answer.reply, ...next() } : bad(parsed, shown ?? url);
}

/** The options of a reader of documents. */
export interface DocumentReaderOptions {
  /**
   * The part of an answer that the reader keeps for a 304:
   *
   * - `value` keeps the parsed value. Use it for a small value.
   * - `reply` keeps the reply as compressed bytes and parses it again. Use it for a large document.
   * - `nothing` keeps nothing, and no request is conditional. Use it for a server with no validators.
   */
  readonly keep: "value" | "reply" | "nothing";
}

/** A request of a reader that keeps its documents. */
export interface KeptDocumentRequest<T> extends DocumentRequest<T> {
  /**
   * The name of the document in the reader. The reader keeps one answer for each name. Give a name when the path of a document changes
   * with the time. Then the answer of a new path replaces the answer of the old path. The default is the path.
   */
  readonly name?: string;
}

/** The result of a reader: the document, or the failure of the fetch. */
export type DocumentAnswer<T> = ReadDocument<T> | { readonly ok: false; readonly failure: FetchFailure };

/** The reader of the documents of one source. */
export interface DocumentReader<T> {
  /** This method reads one document. It throws only when the signal of the caller aborts. */
  get(request: KeptDocumentRequest<T>, signal?: FetchSignal): Promise<DocumentAnswer<T>>;
}

/** The last good answer of one document. */
interface Entry<T> {
  readonly path: string;
  readonly condition: Condition | undefined;
  /** The value, for a reader that keeps values. */
  readonly kept: { readonly value: T } | undefined;
}

/**
 * This function makes the reader of the documents of one requester. It keeps the last good answer of each document in memory.
 * A failed request keeps it, and an answer with no document removes it.
 */
export function createDocumentReader<T>(requester: Requester, { keep }: DocumentReaderOptions): DocumentReader<T> {
  return readerOf(requester, keep);
}

/**
 * This function makes a reader for a source that gives a document only one time, for example a list that only grows. A 304 tells
 * that nothing changed, and the value is then `undefined`. Thus the reader keeps the validators of a document, and not its value.
 */
export function createChangeReader<T>(requester: Requester): DocumentReader<T | undefined> {
  return readerOf<T | undefined>(requester, "value", { value: undefined });
}

/** This function makes a reader. With `unchanged`, the reader keeps that value in place of the value of each document. */
function readerOf<T>(requester: Requester, keep: DocumentReaderOptions["keep"], unchanged?: { readonly value: T }): DocumentReader<T> {
  const entries = new Map<string, Entry<T>>();
  const replies = keptReplies<{ readonly fetched: Instant; readonly latency: number }>();

  /** This function parses the kept reply of a document again. A reply that the store cannot read is no document. */
  const again = async (name: string, url: string, parse: DocumentRequest<T>["parse"]): Promise<{ readonly value: T } | undefined> => {
    const kept = await replies.get(name).catch(() => undefined);
    if (kept === undefined) return undefined;
    const parsed = await parse(kept.reply, factsOf(requester, url, kept.reply.status, kept.extra.latency, kept.extra.fetched));
    return parsed.ok ? parsed : undefined;
  };

  return {
    get: async ({ name: given, ...request }, signal) => {
      const name = given ?? request.path;
      const known = entries.get(name);
      const last = known?.path === request.path ? known : undefined;
      const copy: DocumentCopy<T> = {
        condition: last?.condition,
        document: (url) => (last !== undefined && keep === "reply" ? again(name, url, request.parse) : last?.kept),
      };
      const read = await readDocument(requester, request, keep === "nothing" ? undefined : copy, signal);
      if (!read.ok) {
        if (read.requested === undefined) {
          entries.delete(name);
          replies.delete(name);
        }
        return { ok: false, failure: read.failure };
      }
      if (keep === "nothing") return read;
      if (keep === "reply" && read.reply !== undefined) replies.keep(name, read.reply, { fetched: read.fetched, latency: read.latency });
      entries.set(name, { path: request.path, condition: read.condition, kept: keep === "reply" ? undefined : { value: unchanged === undefined ? read.value : unchanged.value } });
      return read;
    },
  };
}
