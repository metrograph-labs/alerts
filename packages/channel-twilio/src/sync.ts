/**
 * The requests and the extractors of Twilio Sync for the press of the check-in reminders (AL-278). They cover the services,
 * the maps and the items of a map. The REST API of Sync is at `https://sync.twilio.com/v1`.
 *
 * A shortcut, with its reason and its end: these builders and extractors are general Twilio code. Their home is
 * `@procedures/notify`, and that package has no Sync entry yet. Item AL-279 moves them to
 * `@procedures/notify/twilio`, and then this module imports them from there.
 *
 * - The headers come from `twilioBalanceRequest` of `@procedures/notify/twilio`. That builder checks the credentials and makes
 *   the Basic authentication. This module does not make a second copy of that code.
 * - A request holds the credentials in its `authorization` header. No log line holds a request or its headers.
 */

import { twilioBalanceRequest, type TwilioCredentials, type TwilioFailure, type TwilioRequest, type TwilioResponse } from "@procedures/notify/twilio";

/** The base of the REST API of Twilio Sync. */
export const TWILIO_SYNC_API = "https://sync.twilio.com/v1";

/** The most entries in one page of a list of Sync. */
export const TWILIO_SYNC_PAGE_SIZE = 100;

/** The form of the SID of a Sync service: `IS` and 32 hexadecimal digits. */
export const TWILIO_SYNC_SERVICE_SID: RegExp = /^IS[0-9a-fA-F]{32}$/u;

/** One Sync service of a list. */
export interface TwilioSyncService {
  readonly sid: string;
  readonly friendlyName?: string;
  readonly uniqueName?: string;
}

/** One item of a Sync map. */
export interface TwilioSyncMapItem {
  readonly key: string;
  /** The JSON object of the item. */
  readonly data: unknown;
  /** The time that the item expires, in milliseconds. An item with no TTL does not have it. */
  readonly expiresAt?: number;
}

/** One page of a list of Sync: its entries and the address of the next page. */
export interface TwilioSyncPage<Item> {
  readonly ok: true;
  readonly items: readonly Item[];
  /** The address of the next page. The last page does not have it. */
  readonly nextPageUrl?: string;
}

/** The answer of a read of one Sync map: the map exists, or it does not (HTTP 404). */
export type TwilioSyncMapRead = { readonly ok: true; readonly exists: boolean };

// The headers with the Basic authentication of the credentials. The builder throws for credentials that do not have the forms of Twilio.
function headersOf(credentials: TwilioCredentials): Readonly<Record<string, string>> {
  return twilioBalanceRequest(credentials).headers;
}

function get(credentials: TwilioCredentials, url: string): TwilioRequest {
  return { url, method: "GET", headers: headersOf(credentials) };
}

function post(credentials: TwilioCredentials, url: string, fields: Readonly<Record<string, string>>): TwilioRequest {
  return { url, method: "POST", headers: { ...headersOf(credentials), "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() };
}

// A path part of an address, for example a SID or a unique name.
const part = (value: string): string => encodeURIComponent(value);

/** This function gives the request that reads one page of the Sync services of the account. */
export function twilioSyncServiceListRequest(credentials: TwilioCredentials): TwilioRequest {
  return get(credentials, `${TWILIO_SYNC_API}/Services?PageSize=${String(TWILIO_SYNC_PAGE_SIZE)}`);
}

/**
 * This function gives the request that makes one Sync service with a friendly name. The documents of Twilio give the unique
 * name of a service as a field that the REST API does not set. Thus the friendly name finds the service.
 */
export function twilioSyncServiceRequest(credentials: TwilioCredentials, friendlyName: string): TwilioRequest {
  return post(credentials, `${TWILIO_SYNC_API}/Services`, { FriendlyName: friendlyName });
}

/** This function gives the request that reads one Sync map, by its SID or its unique name. */
export function twilioSyncMapFetchRequest(credentials: TwilioCredentials, service: string, map: string): TwilioRequest {
  return get(credentials, `${TWILIO_SYNC_API}/Services/${part(service)}/Maps/${part(map)}`);
}

/** This function gives the request that makes one Sync map with a unique name. The map has no TTL. */
export function twilioSyncMapRequest(credentials: TwilioCredentials, service: string, uniqueName: string): TwilioRequest {
  return post(credentials, `${TWILIO_SYNC_API}/Services/${part(service)}/Maps`, { UniqueName: uniqueName });
}

/** This function gives the request that reads the first page of the items of a Sync map, in the order of their keys. */
export function twilioSyncMapItemListRequest(credentials: TwilioCredentials, service: string, map: string): TwilioRequest {
  return get(credentials, `${TWILIO_SYNC_API}/Services/${part(service)}/Maps/${part(map)}/Items?PageSize=${String(TWILIO_SYNC_PAGE_SIZE)}`);
}

/**
 * This function gives the request that reads the next page of a list of Sync, from the `nextPageUrl` of a page.
 *
 * @throws Error when the address is not in the API of `TWILIO_SYNC_API`. Thus the credentials go to no other host.
 */
export function twilioSyncNextPageRequest(credentials: TwilioCredentials, nextPageUrl: string): TwilioRequest {
  const url = new URL(nextPageUrl);
  const base = new URL(TWILIO_SYNC_API);
  if (url.protocol !== base.protocol || url.host !== base.host || !url.pathname.startsWith(`${base.pathname}/`)) throw new Error("The next page of the list is not an address of the API of Twilio Sync.");
  return get(credentials, url.href);
}

type Body = Readonly<Record<string, unknown>>;

function parse(text: string): Body | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Body) : undefined;
  } catch {
    return undefined;
  }
}

const textOf = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** This function gives the failure of a response that is not a success. The kinds are the kinds of `@procedures/notify/twilio`. */
function failureOf(response: TwilioResponse, body: Body | undefined, fallback: string): TwilioFailure {
  const { status } = response;
  const kind = status === 429 ? "rate-limited" : status === 401 || status === 403 ? "auth" : status >= 400 && status < 500 ? "refused" : "server";
  const code = body?.["code"];
  return { ok: false, kind, status, errors: [textOf(body?.["message"]) ?? fallback], ...(typeof code === "number" && Number.isInteger(code) ? { code } : {}) };
}

// The JSON object of a success, or the failure of the response.
function sorted(response: TwilioResponse): { readonly ok: true; readonly body: Body } | TwilioFailure {
  const body = parse(response.text);
  if (response.status < 200 || response.status >= 300) return failureOf(response, body, `Twilio Sync gave HTTP ${String(response.status)}.`);
  if (body === undefined) return failureOf({ ...response, status: 502 }, undefined, "The answer of Twilio Sync is not a JSON object.");
  return { ok: true, body };
}

function pageOf<Item>(body: Body, key: string, item: (value: unknown) => Item | undefined): TwilioSyncPage<Item> | undefined {
  const list = body[key];
  if (!Array.isArray(list)) return undefined;
  const meta = body["meta"];
  const next = typeof meta === "object" && meta !== null ? textOf((meta as Body)["next_page_url"]) : undefined;
  const items = list.flatMap((value: unknown) => {
    const read = item(value);
    return read === undefined ? [] : [read];
  });
  return next === undefined ? { ok: true, items } : { ok: true, items, nextPageUrl: next };
}

const recordOf = (value: unknown): Body | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Body) : undefined);

/** This function reads one page of `twilioSyncServiceListRequest`. It does not throw. A service with no SID is not in the page. */
export function extractTwilioSyncServices(response: TwilioResponse): TwilioSyncPage<TwilioSyncService> | TwilioFailure {
  const sorting = sorted(response);
  if (!sorting.ok) return sorting;
  const page = pageOf(sorting.body, "services", (value): TwilioSyncService | undefined => {
    const fields = recordOf(value);
    const sid = textOf(fields?.["sid"]);
    if (sid === undefined) return undefined;
    const friendlyName = textOf(fields?.["friendly_name"]);
    const uniqueName = textOf(fields?.["unique_name"]);
    return { sid, ...(friendlyName === undefined ? {} : { friendlyName }), ...(uniqueName === undefined ? {} : { uniqueName }) };
  });
  return page ?? failureOf({ ...response, status: 502 }, undefined, "The answer of Twilio Sync has no list of services.");
}

/** This function reads the answer of `twilioSyncServiceRequest`: the new service. It does not throw. */
export function extractTwilioSyncService(response: TwilioResponse): ({ readonly ok: true } & TwilioSyncService) | TwilioFailure {
  const sorting = sorted(response);
  if (!sorting.ok) return sorting;
  const sid = textOf(sorting.body["sid"]);
  return sid === undefined ? failureOf({ ...response, status: 502 }, undefined, "The answer of Twilio Sync has no SID of the service.") : { ok: true, sid };
}

/** This function reads the answer of `twilioSyncMapFetchRequest`. A map that does not exist (HTTP 404) is not a failure. It does not throw. */
export function extractTwilioSyncMap(response: TwilioResponse): TwilioSyncMapRead | TwilioFailure {
  if (response.status === 404) return { ok: true, exists: false };
  const sorting = sorted(response);
  return sorting.ok ? { ok: true, exists: true } : sorting;
}

/** This function reads the answer of `twilioSyncMapRequest`. A map with the same unique name (HTTP 409) is a success. It does not throw. */
export function extractTwilioSyncMapMade(response: TwilioResponse): TwilioSyncMapRead | TwilioFailure {
  if (response.status === 409) return { ok: true, exists: true };
  const sorting = sorted(response);
  return sorting.ok ? { ok: true, exists: true } : sorting;
}

/**
 * This function reads one page of `twilioSyncMapItemListRequest` or of its next page. It does not throw.
 *
 * - A map that does not exist (HTTP 404) gives an empty last page.
 * - An item with no key is not in the page.
 */
export function extractTwilioSyncMapItems(response: TwilioResponse): TwilioSyncPage<TwilioSyncMapItem> | TwilioFailure {
  if (response.status === 404) return { ok: true, items: [] };
  const sorting = sorted(response);
  if (!sorting.ok) return sorting;
  const page = pageOf(sorting.body, "items", (value): TwilioSyncMapItem | undefined => {
    const fields = recordOf(value);
    const key = textOf(fields?.["key"]);
    if (key === undefined) return undefined;
    const expires = Date.parse(textOf(fields?.["date_expires"]) ?? "");
    return { key, data: fields?.["data"], ...(Number.isFinite(expires) ? { expiresAt: expires } : {}) };
  });
  return page ?? failureOf({ ...response, status: 502 }, undefined, "The answer of Twilio Sync has no list of items.");
}
