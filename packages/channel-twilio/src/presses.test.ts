import { readdirSync, readFileSync } from "node:fs";
import type { TwilioFetch } from "@procedures/notify/twilio";
import { describe, expect, it } from "vitest";
import { ackPressKey } from "./checkin-press.ts";
import { checkInPressOf, ensureCheckInSync, readAckPress, readCheckInPresses, type CheckInPressReadOptions } from "./presses.ts";

// Fake credentials and fake SIDs: no value is real.
const CREDENTIALS = { accountSid: `AC${"0".repeat(32)}`, secret: "fake-secret" };
const SERVICE = `IS${"1".repeat(32)}`;
const CALL = (n: number): string => `CA${String(n).padStart(32, "0")}`;
const T0 = Date.UTC(2026, 0, 2, 3, 0, 0);
const SECOND = 1_000;
const ITEMS = `https://sync.twilio.com/v1/Services/${SERVICE}/Maps/presses/Items`;

type Answer = { status: number; body: unknown } | Error;

/** A fake Twilio Sync server: it records each method and address, and gives the next answer. */
const server = (...answers: Answer[]) => {
  const sent: string[] = [];
  const fetch: TwilioFetch = async (url, init) => {
    sent.push(`${init.method} ${url}`);
    const answer = answers.shift() ?? { status: 500, body: {} };
    if (answer instanceof Error) throw answer;
    return { status: answer.status, text: async () => JSON.stringify(answer.body), headers: { get: () => null } };
  };
  return { fetch, sent };
};

const item = (copy: string, checkIn: string, n: number, at: number) => ({ key: `${copy}.${checkIn}.${CALL(n)}`, data: { checkIn, copy, at: new Date(at).toISOString() }, date_expires: new Date(at + 3_600 * SECOND).toISOString() });
const page = (items: unknown[], next?: string) => ({ status: 200, body: { items, meta: { next_page_url: next ?? null } } });
const options = (fetch: TwilioFetch, extra: Partial<CheckInPressReadOptions> = {}): CheckInPressReadOptions => ({ credentials: CREDENTIALS, fetch, service: SERVICE, copy: "slot-b", since: T0, ...extra });

describe("checkInPressOf", () => {
  it("gives the press of an item with the check-in, the copy and an ISO time (AL-278)", () => {
    expect(checkInPressOf({ key: `slot-b.daily.${CALL(1)}`, data: { checkIn: "daily", copy: "slot-b", at: "2026-01-02T03:00:00.000Z" }, expiresAt: T0 + 3_600 * SECOND })).toEqual({
      key: `slot-b.daily.${CALL(1)}`,
      checkIn: "daily",
      copy: "slot-b",
      at: T0,
      expiresAt: T0 + 3_600 * SECOND,
    });
  });

  it("gives the code of a press that has one, and no press for a code that is not a text", () => {
    const data = { checkIn: "daily", copy: "slot-b", at: "2026-01-02T03:00:00.000Z" };
    const entry = { key: `slot-b.daily.${CALL(1)}` };
    expect(checkInPressOf({ ...entry, data: { ...data, code: "4711" } })).toMatchObject({ checkIn: "daily", code: "4711" });
    expect(checkInPressOf({ ...entry, data })).not.toHaveProperty("code");
    expect(checkInPressOf({ ...entry, data: { ...data, code: 4711 } })).toBeUndefined();
  });

  it("gives undefined for an item of another form or with a key of another copy", () => {
    expect(checkInPressOf({ key: "x", data: null })).toBeUndefined();
    expect(checkInPressOf({ key: "x", data: { checkIn: "daily", copy: "slot-b" } })).toBeUndefined();
    expect(checkInPressOf({ key: `slot-b.daily.${CALL(1)}`, data: { checkIn: "daily", copy: "slot-b", at: "not a time" } })).toBeUndefined();
    expect(checkInPressOf({ key: `slot-a.daily.${CALL(1)}`, data: { checkIn: "daily", copy: "slot-b", at: "2026-01-02T03:00:00.000Z" } })).toBeUndefined();
  });
});

describe("readCheckInPresses", () => {
  it("reads each page, and gives the presses of this copy at or after since, the oldest first", async () => {
    const next = `${ITEMS}?PageSize=100&Page=1&PageToken=PT1`;
    const { fetch, sent } = server(
      page([item("slot-b", "daily", 3, T0 + 30 * SECOND), item("slot-a", "daily", 4, T0 + 10 * SECOND), item("slot-b", "daily", 5, T0 - SECOND)], next),
      page([item("slot-b", "evening", 6, T0 + 20 * SECOND), { key: "other", data: { note: 1 } }]),
    );
    const reading = await readCheckInPresses(options(fetch));
    expect(sent).toEqual([`GET ${ITEMS}?PageSize=100`, `GET ${next}`]);
    expect(reading).toEqual({
      ok: true,
      presses: [
        { key: `slot-b.evening.${CALL(6)}`, checkIn: "evening", copy: "slot-b", at: T0 + 20 * SECOND, expiresAt: T0 + 20 * SECOND + 3_600 * SECOND },
        { key: `slot-b.daily.${CALL(3)}`, checkIn: "daily", copy: "slot-b", at: T0 + 30 * SECOND, expiresAt: T0 + 30 * SECOND + 3_600 * SECOND },
      ],
    });
  });

  it("gives no press for a map that does not exist", async () => {
    const { fetch } = server({ status: 404, body: { code: 20404, message: "The requested resource was not found" } });
    expect(await readCheckInPresses(options(fetch))).toEqual({ ok: true, presses: [] });
  });

  it("fails the whole read when a page fails, a next page is not valid, or the pages pass the limit", async () => {
    const failed = server(page([item("slot-b", "daily", 1, T0)], `${ITEMS}?Page=1`), { status: 503, body: { message: "Service unavailable" } });
    const second = await readCheckInPresses(options(failed.fetch));
    expect(second).toEqual({ ok: false, message: expect.stringContaining("did not give page 2 of the presses (server)") });
    const foreign = server(page([], "https://example.net/v1/next"));
    expect(await readCheckInPresses(options(foreign.fetch))).toEqual({ ok: false, message: expect.stringContaining("The next page of the presses is not valid") });
    const long = server(page([], `${ITEMS}?Page=1`), page([], `${ITEMS}?Page=2`));
    expect(await readCheckInPresses(options(long.fetch, { pageLimit: 2 }))).toEqual({ ok: false, message: expect.stringContaining("more than 2 pages") });
    const lost = server(new Error("socket hang up"));
    expect(await readCheckInPresses(options(lost.fetch))).toMatchObject({ ok: false });
    expect(await readCheckInPresses(options(lost.fetch, { credentials: { accountSid: "XX", secret: "" } }))).toEqual({ ok: false, message: expect.stringContaining("no valid request") });
  });

  it("fails for an answer with HTTP 200 that is not a page of items, and gives no empty list", async () => {
    for (const body of [{}, { items: "none" }, []]) {
      const read = await readCheckInPresses(options(server({ status: 200, body }).fetch));
      expect(read).toMatchObject({ ok: false, message: expect.stringContaining("page 1 of the presses (server)") });
    }
  });

  it("holds no secret in a failure", async () => {
    const { fetch } = server({ status: 401, body: { code: 20003, message: "Authenticate" } });
    const reading = await readCheckInPresses(options(fetch));
    expect(reading.ok).toBe(false);
    expect(JSON.stringify(reading)).not.toContain(CREDENTIALS.secret);
  });
});

describe("readAckPress", () => {
  const ack = (n: number, data: unknown = { ack: true, at: new Date(T0).toISOString() }) => ({ key: ackPressKey(CALL(n)), data });
  const read = (n: number, ...answers: Answer[]) => {
    const { fetch, sent } = server(...answers);
    return readAckPress({ credentials: CREDENTIALS, fetch, service: SERVICE, call: CALL(n) }).then((reading) => ({ reading, sent }));
  };

  it("gives the time of the press of the call, also from a later page, and no press for another call", async () => {
    const next = `${ITEMS}?PageSize=100&Page=1&PageToken=PT1`;
    expect(await read(1, page([item("slot-b", "daily", 1, T0 + SECOND), ack(2)], next), page([ack(1)]))).toEqual({ reading: { ok: true, at: T0 }, sent: [`GET ${ITEMS}?PageSize=100`, `GET ${next}`] });
    // The press of a check-in on the same call does not acknowledge an alert.
    expect((await read(1, page([item("slot-b", "daily", 1, T0), ack(2)]))).reading).toEqual({ ok: true });
    expect((await read(1, { status: 404, body: { code: 20404 } })).reading).toEqual({ ok: true });
  });

  it("fails for a failed page, a bad time and a bad service, with no secret", async () => {
    for (const { reading } of [await read(1, { status: 503, body: {} }), await read(1, page([ack(1, { ack: true, at: "not a time" })])), await read(1, page([ack(1, { at: new Date(T0).toISOString() })]))]) {
      expect(reading.ok).toBe(false);
      expect(JSON.stringify(reading)).not.toContain(CREDENTIALS.secret);
    }
    expect(await readAckPress({ credentials: { accountSid: "XX", secret: "" }, fetch: server().fetch, service: SERVICE, call: CALL(1) })).toMatchObject({ ok: false, message: expect.stringContaining("no valid request") });
  });
});

describe("the home of the Sync builders", () => {
  it("is @procedures/notify: no module of this package holds an address of the Sync API", () => {
    const folder = new URL(".", import.meta.url);
    const modules = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    expect(modules).toContain("presses.ts");
    expect(modules.filter((name) => readFileSync(new URL(name, folder), "utf8").includes("sync.twilio"))).toEqual([]);
  });
});

describe("ensureCheckInSync", () => {
  const SERVICES = "https://sync.twilio.com/v1/Services";
  const MAP = `${SERVICES}/${SERVICE}/Maps/presses`;

  it("finds the service by its name and reads the map: two requests, no change", async () => {
    const lines: string[] = [];
    const { fetch, sent } = server({ status: 200, body: { services: [{ sid: `IS${"2".repeat(32)}`, friendly_name: "other" }, { sid: SERVICE, friendly_name: "alerts-checkin" }], meta: {} } }, { status: 200, body: { sid: "MP0" } });
    expect(await ensureCheckInSync({ credentials: CREDENTIALS, fetch, log: (line) => void lines.push(line) })).toEqual({ ok: true, service: SERVICE });
    expect(sent).toEqual([`GET ${SERVICES}?PageSize=100`, `GET ${MAP}`]);
    expect(lines).toEqual([]);
  });

  it("makes the service and the map when they are missing", async () => {
    const lines: string[] = [];
    const { fetch, sent } = server({ status: 200, body: { services: [], meta: {} } }, { status: 201, body: { sid: SERVICE } }, { status: 404, body: { code: 20404 } }, { status: 201, body: { sid: "MP0" } });
    expect(await ensureCheckInSync({ credentials: CREDENTIALS, fetch, log: (line) => void lines.push(line) })).toEqual({ ok: true, service: SERVICE });
    expect(sent).toEqual([`GET ${SERVICES}?PageSize=100`, `POST ${SERVICES}`, `GET ${MAP}`, `POST ${SERVICES}/${SERVICE}/Maps`]);
    expect(lines).toEqual(["The Sync service alerts-checkin is new.", "The Sync map presses is new."]);
  });

  it("finds the service by its unique name too, and takes a map that another writer made", async () => {
    const { fetch } = server({ status: 200, body: { services: [{ sid: SERVICE, unique_name: "alerts-checkin" }], meta: {} } }, { status: 404, body: { code: 20404 } }, { status: 409, body: { code: 54301 } });
    expect(await ensureCheckInSync({ credentials: CREDENTIALS, fetch })).toEqual({ ok: true, service: SERVICE });
  });

  it("gives the failure of each step, with no secret", async () => {
    const steps: Answer[][] = [
      [{ status: 401, body: { message: "Authenticate" } }],
      [{ status: 200, body: { services: [], meta: {} } }, { status: 403, body: {} }],
      [{ status: 200, body: { services: [{ sid: SERVICE, friendly_name: "alerts-checkin" }], meta: {} } }, { status: 500, body: {} }],
      [{ status: 200, body: { services: [{ sid: SERVICE, friendly_name: "alerts-checkin" }], meta: {} } }, { status: 404, body: {} }, { status: 400, body: {} }],
    ];
    const messages = ["did not give page 1 of the Sync services", "did not make the service", "did not give the map", "did not make the map"];
    for (const [index, answers] of steps.entries()) {
      const { fetch } = server(...answers);
      const result = await ensureCheckInSync({ credentials: CREDENTIALS, fetch });
      expect(result).toEqual({ ok: false, message: expect.stringContaining(messages[index]!) });
      expect(JSON.stringify(result)).not.toContain(CREDENTIALS.secret);
    }
    expect(await ensureCheckInSync({ credentials: { accountSid: "XX", secret: "" }, fetch: server().fetch })).toEqual({ ok: false, message: expect.stringContaining("no valid request") });
  });
});
