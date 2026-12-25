/**
 * The Sync side of the press of the check-in reminders (AL-278). The deploy makes sure that the Sync service and the map of
 * the presses exist. The runtime of a copy reads its own presses from the map.
 *
 * - The press Function writes each press to the map (`checkin-press.ts`). No copy opens a public port for it.
 * - A read that cannot read each page is a failure, not a part of the list.
 * - The requests and the extractors of Sync come from `@procedures/notify/twilio-sync`, their home.
 * - No failure holds a key of the account. The messages of Twilio name the resource, not a key.
 */

import type { Instant } from "@mark1russell7/alerts";
import { readRecord } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";
import { callTwilio, type TwilioCredentials, type TwilioFailure, type TwilioFetch, type TwilioRequest, type TwilioResponse } from "@procedures/notify/twilio";
import { ackPressKey, CHECK_IN_PRESS_MAP, CHECK_IN_SYNC_SERVICE } from "./checkin-press.ts";
import { callFailureOf } from "./map.ts";
import {
  extractTwilioSyncMap,
  extractTwilioSyncMapItems,
  extractTwilioSyncMapMade,
  extractTwilioSyncService,
  extractTwilioSyncServices,
  twilioSyncMapFetchRequest,
  twilioSyncMapItemListRequest,
  twilioSyncMapRequest,
  twilioSyncNextPageRequest,
  twilioSyncServiceListRequest,
  twilioSyncServiceRequest,
  type TwilioSyncMapItem,
  type TwilioSyncPage,
} from "@procedures/notify/twilio-sync";

/** The time limit of one request to Twilio Sync. */
export const CHECK_IN_SYNC_TIMEOUT_MS = 10_000;

/** The most pages of one read of the presses or of the services. Each page has at most 100 entries. */
export const CHECK_IN_SYNC_PAGE_LIMIT = 10;

/** One press of the key 1 in a reminder call, as the map holds it. */
export interface CheckInPress {
  /** The key of the item in the map. It is different for each call. */
  readonly key: string;
  readonly checkIn: string;
  readonly copy: string;
  /** The time of the press. */
  readonly at: Instant;
  /** The time that Twilio deletes the item. */
  readonly expiresAt?: Instant;
  /** The digits of a check-in that asks for its code. */
  readonly code?: string;
}

/** The options of the read of the presses. */
export interface CheckInPressReadOptions {
  readonly credentials: TwilioCredentials;
  readonly fetch: TwilioFetch;
  /** The SID of the Sync service of the presses. The outage deploy gives it. */
  readonly service: string;
  /** The id of this copy. The read gives only the presses of this copy. */
  readonly copy: string;
  /** The read gives only the presses at this time or later. */
  readonly since: Instant;
  /** The time limit of one page. The default is `CHECK_IN_SYNC_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** The most pages of one read. The default is `CHECK_IN_SYNC_PAGE_LIMIT`. */
  readonly pageLimit?: number;
}

/** The result of a read of the presses: the presses, the oldest first, or the reason of the failure. */
export type CheckInPressReading = { readonly ok: true; readonly presses: readonly CheckInPress[] } | { readonly ok: false; readonly message: string };

/** The options of the read of the press of one alert call. */
export type AckPressReadOptions = Pick<CheckInPressReadOptions, "credentials" | "fetch" | "service" | "timeoutMs" | "pageLimit"> & {
  /** The SID of the call. */
  readonly call: string;
};

/** The result of a read of the press of one alert call: the time of the press, no press, or the reason of the failure. */
export type AckPressReading = { readonly ok: true; readonly at?: Instant } | { readonly ok: false; readonly message: string };

/** The options of the step that makes sure that the Sync service and the map of the presses exist. */
export interface CheckInSyncOptions {
  readonly credentials: TwilioCredentials;
  readonly fetch: TwilioFetch;
  /** The time limit of each request. The default is `CHECK_IN_SYNC_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** This port gets one line for each change. */
  readonly log?: (line: string) => void;
}

/** The result of the Sync step: the SID of the Sync service of the presses, or the reason of the failure. */
export type CheckInSyncResult = { readonly ok: true; readonly service: string } | { readonly ok: false; readonly message: string };

type Listing<Item> = { readonly ok: true; readonly items: readonly Item[] } | { readonly ok: false; readonly message: string };

/**
 * This function gives the press of one item of the map, or `undefined`. The data must have the check-in, the copy and an
 * ISO time, and the key must start with the copy and the check-in. Thus an item of another writer is not a press. A code that is not a text is not a press.
 */
export function checkInPressOf(item: TwilioSyncMapItem): CheckInPress | undefined {
  const data = readRecord(item.data);
  const checkIn = data?.["checkIn"];
  const copy = data?.["copy"];
  const atText = data?.["at"];
  if (typeof checkIn !== "string" || typeof copy !== "string" || typeof atText !== "string") return undefined;
  const code = data?.["code"];
  const at = Date.parse(atText);
  if (code !== undefined && typeof code !== "string") return undefined;
  if (!Number.isFinite(at) || !item.key.startsWith(`${copy}.${checkIn}.`)) return undefined;
  return { key: item.key, checkIn, copy, at, ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }), ...(code === undefined ? {} : { code }) };
}

const messageOf = (failure: TwilioFailure): string => callFailureOf(failure).message;

/**
 * This function reads each page of a list of Sync, up to the page limit, and gives all the entries. It gives the message of
 * the failure of a page. A next page that is not valid and more pages than the limit are failures too.
 */
async function readPages<Item>(
  options: { readonly fetch: TwilioFetch; readonly credentials: TwilioCredentials; readonly timeoutMs: number; readonly pageLimit: number },
  first: TwilioRequest,
  extract: (response: TwilioResponse) => TwilioSyncPage<Item> | TwilioFailure,
  what: string,
  signal: AbortSignal | undefined,
): Promise<Listing<Item>> {
  const items: Item[] = [];
  const call = signal === undefined ? { timeoutMs: options.timeoutMs } : { timeoutMs: options.timeoutMs, signal };
  let request = first;
  for (let page = 1; ; page++) {
    const result = await callTwilio(options.fetch, request, extract, call);
    if (!result.ok) return { ok: false, message: `Twilio Sync did not give page ${String(page)} of the ${what} (${result.kind}): ${messageOf(result)}` };
    items.push(...result.items);
    if (result.nextPageUrl === undefined) return { ok: true, items };
    if (page >= options.pageLimit) return { ok: false, message: `The ${what} have more than ${String(options.pageLimit)} pages. The read gives no part of the list.` };
    try {
      request = twilioSyncNextPageRequest(options.credentials, result.nextPageUrl);
    } catch (error) {
      return { ok: false, message: `The next page of the ${what} is not valid: ${errorMessage(error)}` };
    }
  }
}

// The order of two presses: the time, and then the key.
const byTime = (first: CheckInPress, second: CheckInPress): number => first.at - second.at || (first.key < second.key ? -1 : first.key > second.key ? 1 : 0);

/**
 * This function reads the presses of this copy from the map of the presses (AL-278). It reads each page, up to the page
 * limit. A map that does not exist gives no press. At the abort of the signal, it stops and throws.
 */
export async function readCheckInPresses(options: CheckInPressReadOptions, signal?: AbortSignal): Promise<CheckInPressReading> {
  let first: TwilioRequest;
  try {
    first = twilioSyncMapItemListRequest(options.credentials, options.service, CHECK_IN_PRESS_MAP);
  } catch (error) {
    return { ok: false, message: `The read of the presses has no valid request: ${errorMessage(error)}` };
  }
  const limits = { fetch: options.fetch, credentials: options.credentials, timeoutMs: options.timeoutMs ?? CHECK_IN_SYNC_TIMEOUT_MS, pageLimit: options.pageLimit ?? CHECK_IN_SYNC_PAGE_LIMIT };
  const read = await readPages(limits, first, extractTwilioSyncMapItems, "presses", signal);
  if (!read.ok) return read;
  const presses = read.items.flatMap((item) => {
    const press = checkInPressOf(item);
    return press !== undefined && press.copy === options.copy && press.at >= options.since ? [press] : [];
  });
  return { ok: true, presses: presses.sort(byTime) };
}

/**
 * This function reads the press of the key 1 in one alert call from the map of the presses. A map with no item of the call
 * gives no press. An item with a bad time is a failure, because the person pressed the key. At the abort of the signal, the
 * function stops and throws.
 */
export async function readAckPress(options: AckPressReadOptions, signal?: AbortSignal): Promise<AckPressReading> {
  let first: TwilioRequest;
  try {
    first = twilioSyncMapItemListRequest(options.credentials, options.service, CHECK_IN_PRESS_MAP);
  } catch (error) {
    return { ok: false, message: `The read of the press has no valid request: ${errorMessage(error)}` };
  }
  const limits = { fetch: options.fetch, credentials: options.credentials, timeoutMs: options.timeoutMs ?? CHECK_IN_SYNC_TIMEOUT_MS, pageLimit: options.pageLimit ?? CHECK_IN_SYNC_PAGE_LIMIT };
  const read = await readPages(limits, first, extractTwilioSyncMapItems, "presses", signal);
  if (!read.ok) return read;
  const key = ackPressKey(options.call);
  const item = read.items.find((entry) => entry.key === key);
  if (item === undefined) return { ok: true };
  const data = readRecord(item.data);
  const at = data?.["ack"] === true && typeof data["at"] === "string" ? Date.parse(data["at"]) : Number.NaN;
  return Number.isFinite(at) ? { ok: true, at } : { ok: false, message: "The press of the call has no valid time." };
}

/**
 * This function makes sure that the Sync service `CHECK_IN_SYNC_SERVICE` and its map `CHECK_IN_PRESS_MAP` exist, and gives
 * the SID of the service. It does not throw, except the reason of `signal` at its abort.
 *
 * - The function finds the service by its friendly name or its unique name. It makes the service when no service has the name.
 * - The function makes the map when a read of the map gives HTTP 404. A map that another writer made is a success.
 */
export async function ensureCheckInSync(options: CheckInSyncOptions, signal?: AbortSignal): Promise<CheckInSyncResult> {
  const timeoutMs = options.timeoutMs ?? CHECK_IN_SYNC_TIMEOUT_MS;
  const call = signal === undefined ? { timeoutMs } : { timeoutMs, signal };
  const log = options.log ?? ((): void => undefined);
  let services: TwilioRequest;
  try {
    services = twilioSyncServiceListRequest(options.credentials);
  } catch (error) {
    return { ok: false, message: `The Sync step has no valid request: ${errorMessage(error)}` };
  }
  const limits = { fetch: options.fetch, credentials: options.credentials, timeoutMs, pageLimit: CHECK_IN_SYNC_PAGE_LIMIT };
  const listed = await readPages(limits, services, extractTwilioSyncServices, "Sync services", signal);
  if (!listed.ok) return listed;
  let service = listed.items.find((entry) => entry.friendlyName === CHECK_IN_SYNC_SERVICE || entry.uniqueName === CHECK_IN_SYNC_SERVICE)?.sid;
  if (service === undefined) {
    const made = await callTwilio(options.fetch, twilioSyncServiceRequest(options.credentials, CHECK_IN_SYNC_SERVICE), extractTwilioSyncService, call);
    if (!made.ok) return { ok: false, message: `Twilio Sync did not make the service ${CHECK_IN_SYNC_SERVICE} (${made.kind}): ${messageOf(made)}` };
    service = made.sid;
    log(`The Sync service ${CHECK_IN_SYNC_SERVICE} is new.`);
  }
  const map = await callTwilio(options.fetch, twilioSyncMapFetchRequest(options.credentials, service, CHECK_IN_PRESS_MAP), extractTwilioSyncMap, call);
  if (!map.ok) return { ok: false, message: `Twilio Sync did not give the map ${CHECK_IN_PRESS_MAP} (${map.kind}): ${messageOf(map)}` };
  if (!map.exists) {
    const made = await callTwilio(options.fetch, twilioSyncMapRequest(options.credentials, service, CHECK_IN_PRESS_MAP), extractTwilioSyncMapMade, call);
    if (!made.ok) return { ok: false, message: `Twilio Sync did not make the map ${CHECK_IN_PRESS_MAP} (${made.kind}): ${messageOf(made)}` };
    log(`The Sync map ${CHECK_IN_PRESS_MAP} is new.`);
  }
  return { ok: true, service };
}
