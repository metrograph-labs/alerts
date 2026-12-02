import type { TwilioResponse } from "@procedures/notify/twilio";
import { describe, expect, it } from "vitest";
import {
  extractTwilioSyncMap,
  extractTwilioSyncMapItems,
  extractTwilioSyncMapMade,
  extractTwilioSyncService,
  extractTwilioSyncServices,
  TWILIO_SYNC_SERVICE_SID,
  twilioSyncMapFetchRequest,
  twilioSyncMapItemListRequest,
  twilioSyncMapRequest,
  twilioSyncNextPageRequest,
  twilioSyncServiceListRequest,
  twilioSyncServiceRequest,
} from "./sync.ts";

// Fake credentials and fake SIDs: no value is real.
const CREDENTIALS = { accountSid: `AC${"0".repeat(32)}`, secret: "fake-secret" };
const SERVICE = `IS${"1".repeat(32)}`;
const BASIC = `Basic ${Buffer.from(`${CREDENTIALS.accountSid}:${CREDENTIALS.secret}`).toString("base64")}`;

const response = (status: number, body: unknown): TwilioResponse => ({ status, text: typeof body === "string" ? body : JSON.stringify(body) });

describe("the requests of Twilio Sync", () => {
  it("gives the addresses, the methods and the forms of the documents of Twilio Sync (AL-278)", () => {
    expect(twilioSyncServiceListRequest(CREDENTIALS)).toMatchObject({ url: "https://sync.twilio.com/v1/Services?PageSize=100", method: "GET" });
    expect(twilioSyncServiceRequest(CREDENTIALS, "alerts-checkin")).toMatchObject({ url: "https://sync.twilio.com/v1/Services", method: "POST", body: "FriendlyName=alerts-checkin" });
    expect(twilioSyncMapFetchRequest(CREDENTIALS, SERVICE, "presses")).toMatchObject({ url: `https://sync.twilio.com/v1/Services/${SERVICE}/Maps/presses`, method: "GET" });
    expect(twilioSyncMapRequest(CREDENTIALS, SERVICE, "presses")).toMatchObject({ url: `https://sync.twilio.com/v1/Services/${SERVICE}/Maps`, method: "POST", body: "UniqueName=presses" });
    expect(twilioSyncMapItemListRequest(CREDENTIALS, SERVICE, "presses")).toMatchObject({ url: `https://sync.twilio.com/v1/Services/${SERVICE}/Maps/presses/Items?PageSize=100`, method: "GET" });
    const posted = twilioSyncMapRequest(CREDENTIALS, SERVICE, "presses");
    expect(posted.headers).toMatchObject({ authorization: BASIC, "content-type": "application/x-www-form-urlencoded" });
    expect(TWILIO_SYNC_SERVICE_SID.test(SERVICE)).toBe(true);
  });

  it("escapes each path part", () => {
    expect(twilioSyncMapFetchRequest(CREDENTIALS, "a/b", "c d").url).toBe("https://sync.twilio.com/v1/Services/a%2Fb/Maps/c%20d");
  });

  it("throws for credentials that do not have the forms of Twilio", () => {
    expect(() => twilioSyncServiceListRequest({ accountSid: "XX", secret: "" })).toThrow();
  });

  it("gives the next page only on the host and the version of the API", () => {
    const next = `https://sync.twilio.com/v1/Services/${SERVICE}/Maps/presses/Items?PageSize=100&Page=1&PageToken=PT1`;
    expect(twilioSyncNextPageRequest(CREDENTIALS, next)).toMatchObject({ url: next, method: "GET" });
    for (const url of ["https://example.net/v1/Services", "http://sync.twilio.com/v1/Services", "https://sync.twilio.com/v2/Services", "https://sync.twilio.com.example.net/v1/Services"]) {
      expect(() => twilioSyncNextPageRequest(CREDENTIALS, url), url).toThrow(/not an address/u);
    }
  });
});

describe("the extractors of Twilio Sync", () => {
  it("reads a page of services with its next page, and leaves out a service with no SID", () => {
    const page = extractTwilioSyncServices(
      response(200, { services: [{ sid: SERVICE, friendly_name: "alerts-checkin", unique_name: null }, { friendly_name: "no sid" }], meta: { next_page_url: "https://sync.twilio.com/v1/Services?Page=1" } }),
    );
    expect(page).toEqual({ ok: true, items: [{ sid: SERVICE, friendlyName: "alerts-checkin" }], nextPageUrl: "https://sync.twilio.com/v1/Services?Page=1" });
    expect(extractTwilioSyncServices(response(200, { services: [], meta: { next_page_url: null } }))).toEqual({ ok: true, items: [] });
  });

  it("gives a failure with the kind, the status, the message and the code", () => {
    expect(extractTwilioSyncServices(response(401, { code: 20003, message: "Authenticate" }))).toEqual({ ok: false, kind: "auth", status: 401, errors: ["Authenticate"], code: 20003 });
    expect(extractTwilioSyncServices(response(429, {}))).toMatchObject({ ok: false, kind: "rate-limited" });
    expect(extractTwilioSyncServices(response(400, {}))).toMatchObject({ ok: false, kind: "refused" });
    expect(extractTwilioSyncServices(response(503, "not json"))).toMatchObject({ ok: false, kind: "server" });
    expect(extractTwilioSyncServices(response(200, "not json"))).toMatchObject({ ok: false, kind: "server", status: 502 });
    expect(extractTwilioSyncServices(response(200, { other: [] }))).toMatchObject({ ok: false, status: 502 });
  });

  it("reads a new service, and a map that exists, is missing or is new", () => {
    expect(extractTwilioSyncService(response(201, { sid: SERVICE }))).toEqual({ ok: true, sid: SERVICE });
    expect(extractTwilioSyncService(response(201, {}))).toMatchObject({ ok: false, status: 502 });
    expect(extractTwilioSyncMap(response(200, { sid: "MP0" }))).toEqual({ ok: true, exists: true });
    expect(extractTwilioSyncMap(response(404, { code: 20404 }))).toEqual({ ok: true, exists: false });
    expect(extractTwilioSyncMap(response(500, {}))).toMatchObject({ ok: false, kind: "server" });
    expect(extractTwilioSyncMapMade(response(201, { sid: "MP0" }))).toEqual({ ok: true, exists: true });
    expect(extractTwilioSyncMapMade(response(409, { code: 54301 }))).toEqual({ ok: true, exists: true });
    expect(extractTwilioSyncMapMade(response(403, {}))).toMatchObject({ ok: false, kind: "auth" });
  });

  it("reads a page of items with their expiry, and gives an empty last page for a missing map", () => {
    const page = extractTwilioSyncMapItems(
      response(200, {
        items: [{ key: "a", data: { x: 1 }, date_expires: "2026-01-02T04:04:05Z" }, { key: "b", data: null, date_expires: null }, { data: {} }],
        meta: { next_page_url: null },
      }),
    );
    expect(page).toEqual({ ok: true, items: [{ key: "a", data: { x: 1 }, expiresAt: Date.UTC(2026, 0, 2, 4, 4, 5) }, { key: "b", data: null }] });
    expect(extractTwilioSyncMapItems(response(404, { code: 20404 }))).toEqual({ ok: true, items: [] });
    expect(extractTwilioSyncMapItems(response(401, {}))).toMatchObject({ ok: false, kind: "auth" });
  });
});
