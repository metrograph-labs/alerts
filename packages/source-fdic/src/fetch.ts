/**
 * The fetch function of the failed banks. It asks BankFind (`api.fdic.gov`) for the newest failures through polite-crawler. The
 * API needs no key. The request names no place and no bank of a person.
 */

import type { FetchOutcome, FetchSignal, Instant, Observation } from "@mark1russell7/alerts";
import { createRequester, type DocumentFacts, MALFORMED_BODY, type ParsedDocument, readDocument, type RequestLimits } from "@mark1russell7/alerts-fetch";
import type { Pace, Reply, Transport } from "polite-crawler/api";

import { closedDay, dayStart, FAILURE_FIELDS, FAILURE_TYPE, readFailure, readFailureList, type FailureRecord } from "./failure.ts";
import { FAILURE_LIFE_MS, SOURCE_ID } from "./map.ts";

/** The base URL of BankFind. */
export const FDIC_BASE_URL = "https://api.fdic.gov";

/** The count of the failures of one answer. The worst month since 2009 had 24 failures. */
export const FAILURES_PER_FETCH = 60;

/** The path of the newest failures. */
export const FAILURES_PATH: string = `/banks/failures?fields=${FAILURE_FIELDS.join(",")}&sort_by=FAILDATE&sort_order=DESC&limit=${String(FAILURES_PER_FETCH)}&format=json`;

/** The content type of each observation: the JSON of one `FailureRecord`. */
export const FAILURE_CONTENT_TYPE = "application/json";

/** The options of the fetch function. */
export interface FdicFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The base URL. The default is `FDIC_BASE_URL`. A test gives a different URL. */
  readonly baseUrl?: string;
  /** The shortest time between two requests to the host, in milliseconds. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/**
 * This function tells if a record gives an observation. A bank that got assistance stays open, so it gives none. A failure older than
 * the life of its report gives none. A record with a day that does not parse gives one, so the map tells of the problem.
 */
export function isRecent(record: FailureRecord, now: Instant): boolean {
  if (record.RESTYPE !== undefined && record.RESTYPE !== FAILURE_TYPE) return false;
  const day = closedDay(record.FAILDATE);
  return day === undefined || now - dayStart(day) < FAILURE_LIFE_MS;
}

/** The observations of one answer, and a mark that tells if the map can read each recent record. */
export interface FailureAnswer {
  readonly observations: readonly Observation[];
  readonly complete: boolean;
}

/**
 * This function parses one answer. A recent record that the map cannot read makes the answer not complete. Thus a change
 * of the format does not end the report of a failure that is in effect.
 */
export function readAnswer({ body }: Reply, { fetched, observation }: Pick<DocumentFacts, "fetched" | "observation">): ParsedDocument<FailureAnswer> {
  const list = readFailureList(body);
  if (!list.ok) return list.malformed ? MALFORMED_BODY : { ok: false, kind: "server", message: list.reason };
  const recent = list.records.filter((record) => isRecent(record, fetched));
  const observations = recent.map((record) => observation({ contentType: FAILURE_CONTENT_TYPE, body: JSON.stringify(record) }));
  const complete = recent.every((record) => !("bad" in readFailure(record)));
  return { ok: true, value: { observations, complete } };
}

/**
 * This function makes the fetch function. The fetch does not throw for a failure of the source: it gives `{ ok: false }`. It throws only
 * when the signal of the caller aborts. Each fetch is one GET.
 */
export function createFdicFetch(options: FdicFetchOptions): (signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: SOURCE_ID,
    pace: options.pace,
    transport: options.transport,
    baseUrl: options.baseUrl ?? FDIC_BASE_URL,
    headers: { accept: "application/json", "user-agent": options.userAgent },
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    limits: options.limits,
  });
  return async (signal) => {
    const answer = await readDocument(requester, { path: FAILURES_PATH, what: "the failed banks", parse: readAnswer }, undefined, signal);
    return answer.ok ? { ok: true, ...answer.value } : { ok: false, failure: answer.failure };
  };
}
