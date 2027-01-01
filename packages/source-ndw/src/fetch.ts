/**
 * The fetch function of the NDW source. It reads the file of the current road situations of NDW
 * (`opendata.ndw.nu/actueel_beeld.xml.gz`) through polite-crawler. The file is a DATEX II situation publication, version
 * 3, in gzip. The request holds no place of the watch.
 *
 * The fetch counts the valid records of each group at the time of the publication, for the country and for each
 * province. It gives the counts as one observation. The id of an observation has the URL of the file and the counts. Thus two fetches of one publication give
 * one observation, and the runtime keeps it one time. The log keeps the counts, not the file of approximately 3.5 MB.
 *
 * The fetch also gives one observation for each valid accident, closure and obstruction whose location reaches a watched
 * place with a position. A place has a position only when the owner shares it with this source.
 */

import { gunzipSync } from "node:zlib";
import { type FetchOutcome, type FetchSignal, type Instant, type Watch } from "@mark1russell7/alerts";
import { createDocumentReader, createRequester, type RequestLimits } from "@mark1russell7/alerts-fetch";
import { isValidAt, readSituationPublication, RECORD_GROUPS, recordGroup, type RecordGroup, type SituationPublication } from "@mark1russell7/alerts-format-datex";
import { errorMessage } from "@mark1russell7/text";
import type { Pace, Transport } from "polite-crawler/api";

import { countBody, SOURCE_ID, type GroupCounts, type ProvinceCounts } from "./map.ts";
import { PROVINCE_CODES, provinceOf } from "./province.ts";
import { reachesPlace, recordBody, reportRecords, type LocatedRecord } from "./record.ts";

/** The base URL of the open data of NDW. */
export const NDW_BASE_URL = "https://opendata.ndw.nu";

/** The path of the file of the current road situations. */
export const SITUATIONS_PATH = "/actueel_beeld.xml.gz";

/** The content type of the body of each observation. */
export const BODY_TYPE = "application/json";

/** The shortest time between two requests to the host. NDW publishes no limit. */
export const MIN_INTERVAL_MS = 60_000;

/** The longest time of one request: the file is approximately 300 kB in gzip. */
export const TIMEOUT_MS = 30_000;

/**
 * The largest size of the file after gunzip. A read on 2026-11-25 gave 3.5 MB. A larger file is not the file of the
 * current situations, and the limit keeps a gzip bomb out of the memory of the runtime.
 */
export const MAX_XML_BYTES: number = 64 * 1024 * 1024;

/** The options of the fetch function of the NDW source. */
export interface NdwFetchOptions {
  /** The pace of polite-crawler: the host scheduler and the clock. */
  readonly pace: Pace;
  /** The transport that sends each request. It does not follow redirects. */
  readonly transport: Transport;
  /** The `User-Agent` header. The instance gives it from its settings. */
  readonly userAgent: string;
  /** The base URL. The default is `NDW_BASE_URL`. A test gives a different URL. The fetch removes the slashes at its end. */
  readonly baseUrl?: string;
  /** The shortest time between two requests to the host, in milliseconds. The default is `MIN_INTERVAL_MS`. */
  readonly minIntervalMs?: number;
  /** The longest time of one request, in milliseconds. The default is `TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** The limits from the measured request times. With them, `timeoutMs` is the floor of the limit of each request. */
  readonly limits?: RequestLimits;
}

/** The input of the fetch function, as the contract gives it. */
export interface NdwFetchInput {
  readonly watch: Watch;
}

/** The counts of one publication. */
export interface PublicationCounts extends ProvinceCounts {
  readonly published: Instant;
  readonly country: string;
  readonly groups: GroupCounts;
  readonly unreal: number;
  readonly faults: number;
}

/** This function gives a count of 0 for each group. */
const noCounts = (): Record<RecordGroup, number> => Object.fromEntries(RECORD_GROUPS.map((group) => [group, 0])) as Record<RecordGroup, number>;

/**
 * This function counts the records of each group that are valid at the time of the publication. It also counts them in
 * each province: a record goes to the province of the first point of its location (`provinceOf`). A record with no
 * location or with a first point in no province goes to `unplaced`. The function is pure.
 */
export function countsOf(publication: SituationPublication): PublicationCounts {
  const groups = noCounts();
  const provinces = Object.fromEntries(PROVINCE_CODES.map((code) => [code, noCounts()])) as Record<string, Record<RecordGroup, number>>;
  const unplaced = noCounts();
  for (const record of publication.records) {
    if (!isValidAt(record, publication.published)) continue;
    const group = recordGroup(record);
    groups[group] += 1;
    const first = record.location?.points[0];
    const province = first === undefined ? undefined : provinceOf([first.longitude, first.latitude]);
    (province === undefined ? unplaced : (provinces[province] ?? unplaced))[group] += 1;
  }
  return { published: publication.published, country: publication.country ?? "", groups, unreal: publication.unreal, faults: publication.faults.length, provinces, unplaced };
}

/**
 * The result of `readFile`. A situation publication gives its counts and the records that give a report. Another file
 * gives the reason of the refusal.
 */
export type FileRead =
  | { readonly ok: true; readonly counts: PublicationCounts; readonly records: readonly LocatedRecord[] }
  | { readonly ok: false; readonly reason: string };

/**
 * This function reads the bytes of the file: gzip, or XML when the transport removed the gzip. It does not throw. A gzip
 * that is cut, a text of more than `MAX_XML_BYTES` and a text that is not a situation publication give a reason.
 */
export function readFile(bytes: Uint8Array): FileRead {
  let xml: string;
  try {
    const zipped = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    if (!zipped && bytes.length > MAX_XML_BYTES) return { ok: false, reason: `the file has more than ${String(MAX_XML_BYTES)} bytes` };
    xml = Buffer.from(zipped ? gunzipSync(bytes, { maxOutputLength: MAX_XML_BYTES }) : bytes).toString("utf8");
  } catch (error) {
    return { ok: false, reason: `the gzip of the file does not read: ${errorMessage(error)}` };
  }
  const read = readSituationPublication(xml);
  return read.ok ? { ok: true, counts: countsOf(read.publication), records: reportRecords(read.publication) } : { ok: false, reason: read.reason };
}

/** The value of one answer: the body of the counts, and the records with a place. */
interface Publication {
  readonly body: string;
  readonly published: Instant;
  readonly country: string;
  readonly records: readonly LocatedRecord[];
}

/**
 * This function makes the fetch function of the NDW source. The fetch does not throw for a failure of the source: it gives
 * `{ ok: false }`. It throws only when the signal of the caller aborts.
 *
 * Each fetch is one conditional GET (`poll` of polite-crawler) of the file, with the `ETag` or `Last-Modified` of the last
 * full answer. A 304 answer has no body. Then the fetch gives the counts of the last full answer again, with the same id.
 */
export function createNdwFetch(options: NdwFetchOptions): (input: NdwFetchInput, signal?: FetchSignal) => Promise<FetchOutcome> {
  const requester = createRequester({
    source: SOURCE_ID,
    pace: options.pace,
    transport: options.transport,
    baseUrl: options.baseUrl ?? NDW_BASE_URL,
    headers: { accept: "application/gzip, application/xml;q=0.9", "user-agent": options.userAgent },
    minIntervalMs: options.minIntervalMs ?? MIN_INTERVAL_MS,
    timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
    limits: options.limits,
  });
  const reader = createDocumentReader<Publication>(requester, { keep: "value" });

  return async (input, signal) => {
    const document = await reader.get(
      {
        path: SITUATIONS_PATH,
        what: "the current road situations",
        read: "bytes",
        parse: ({ bytes }) => {
          const read = bytes === undefined ? undefined : readFile(bytes);
          if (read?.ok !== true) return { ok: false, kind: "network", message: `the answer is not a DATEX II situation publication: ${read?.reason ?? "no body"}` };
          const { counts, records } = read;
          // The body has the country of the file: the map refuses a country that is not the Netherlands.
          const body = countBody(counts.published, counts.country, counts.groups, counts.unreal, counts.faults, counts);
          return { ok: true, value: { body, published: counts.published, country: counts.country, records } };
        },
      },
      signal,
    );
    if (!document.ok) return document;
    const { body, published, country, records } = document.value;
    // The watch of each fetch decides the records: a 304 answer also gives the records of a new place.
    const near = records.filter((record) => reachesPlace(record.location, input.watch.places));
    const observations = [body, ...near.map((record) => recordBody(record, country))].map((text) => document.observation({ contentType: BODY_TYPE, body: text }));
    // The time of the publication is the time of the data: NDW writes the file each minute.
    return { ok: true, observations, complete: true, asOf: published };
  };
}
