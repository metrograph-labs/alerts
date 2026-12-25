import type { ChannelId, PersonId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { CHANNEL_ID } from "./descriptor.ts";
import type { OutageList } from "./outage.ts";
import { ACK_PRESS_TEXTS, ackPressKey, CHECK_IN_PRESS_MAP, CHECK_IN_PRESS_TEXTS, type CheckInPressItem } from "./checkin-press.ts";
import {
  checkInRuntimeHandler,
  recordCheckInPress,
  type CheckInRuntimeContext,
  type RuntimeSyncMaps,
  OUTAGE_LIST_ASSET,
  readOutageList,
  runtimeHandler,
  runtimeGlobalsOf,
  runtimePorts,
  twilioGlobals,
  type RuntimeCallOptions,
  type RuntimeCalls,
  type RuntimeContext,
  type RuntimeGlobals,
  type RuntimeMessages,
  type RuntimeResponse,
  type RuntimeTextOptions,
} from "./twilio-runtime.ts";

// Fake numbers only: 555-0100 to 555-0199 are numbers of fiction.
const FROM = "+15555550100";
const TEXT_FROM = "+15555550101";
const steps = (count: number): ChannelId[] => Array.from({ length: count }, () => CHANNEL_ID);
const LIST: OutageList = {
  version: "v1",
  message: "The alert system is down.",
  people: [{ person: "person-1" as PersonId, to: "+15555550123", chain: { steps: steps(2) } }],
  repeats: 2,
  ringSeconds: 45,
  maxCalls: 10,
  capWindow: 3_600_000,
  month: { maxCalls: 250, timeZone: "America/Chicago" },
};

const assetsOf = (text: string): Readonly<Record<string, { open(): string }>> => ({ [OUTAGE_LIST_ASSET]: { open: () => text } });

interface FakeClient {
  readonly calls: RuntimeCalls;
  readonly messages: RuntimeMessages;
  readonly created: RuntimeCallOptions[];
  readonly updated: (readonly [string, unknown])[];
  readonly listed: unknown[];
  readonly texts: RuntimeTextOptions[];
  readonly textsListed: unknown[];
}

/** A fake client of Twilio. A text list that is an error makes the read of the texts fail with it. */
function fakeClient(dates: readonly (Date | null)[] = [], textDates: readonly (Date | null)[] | Error = []): FakeClient {
  const created: RuntimeCallOptions[] = [];
  const updated: (readonly [string, unknown])[] = [];
  const listed: unknown[] = [];
  const texts: RuntimeTextOptions[] = [];
  const textsListed: unknown[] = [];
  const messages: RuntimeMessages = {
    create: async (options) => {
      texts.push(options);
      return { sid: "SM0000" };
    },
    list: async (options) => {
      textsListed.push(options);
      if (textDates instanceof Error) throw textDates;
      return textDates.map((dateCreated) => ({ dateCreated }));
    },
  };
  const calls: RuntimeCalls = Object.assign((sid: string) => ({ update: async (options: unknown) => void updated.push([sid, options]) }), {
    create: async (options: RuntimeCallOptions) => {
      created.push(options);
      return { sid: "CA0000" };
    },
    list: async (options: unknown) => {
      listed.push(options);
      return dates.map((dateCreated) => ({ dateCreated }));
    },
  });
  return { calls, messages, created, updated, listed, texts, textsListed };
}

function contextOf(client: FakeClient, fields: Partial<RuntimeContext> = {}): RuntimeContext {
  return { DOMAIN_NAME: "outage-0000.twil.io", OUTAGE_TOKEN: "token-0000", OUTAGE_FROM: FROM, getTwilioClient: () => ({ calls: client.calls, messages: client.messages }), ...fields };
}

interface FakeResponse extends RuntimeResponse {
  readonly status: number[];
  readonly headers: [string, string][];
  readonly bodies: string[];
}

function fakeResponse(): FakeResponse {
  const status: number[] = [];
  const headers: [string, string][] = [];
  const bodies: string[] = [];
  return {
    status,
    headers,
    bodies,
    setStatusCode: (code) => void status.push(code),
    appendHeader: (name, value) => void headers.push([name, value]),
    setBody: (body) => void bodies.push(body),
  };
}

function globalsOf(text: string, lines: string[], response: FakeResponse): RuntimeGlobals {
  return { assets: () => assetsOf(text), response: () => response, now: () => 60_000_000, log: (line) => lines.push(line) };
}

describe("readOutageList", () => {
  it("reads and checks the list of the Asset", () => {
    expect(readOutageList(assetsOf(JSON.stringify(LIST)))).toEqual(LIST);
  });

  it("throws for an absent Asset, for a text that is not JSON, for a wrong field and for a list with problems", () => {
    expect(() => readOutageList({})).toThrow(`The service has no Asset ${OUTAGE_LIST_ASSET}.`);
    // The parse error of JSON quotes the text. The error of the read must not hold the number.
    expect(() => readOutageList(assetsOf('{"to":"+15555550123",'))).toThrow(/^The Asset \/outage-list\.json is not valid JSON\.$/u);
    expect(() => readOutageList(assetsOf(JSON.stringify({ ...LIST, extra: 1 })))).toThrow(/is not a list/u);
    expect(() => readOutageList(assetsOf(JSON.stringify({ ...LIST, repeats: 9 })))).toThrow("The list has problems: The repeats are not a whole number from 1 to 5.");
  });
});

describe("runtimePorts", () => {
  const globals: RuntimeGlobals = { assets: () => assetsOf(JSON.stringify(LIST)), response: fakeResponse, now: () => 7, log: () => undefined };

  it("starts a call from the number of the environment, with the end status at the moved callback", async () => {
    const client = fakeClient();
    await runtimePorts(contextOf(client), globals).call({ to: "+15555550123", twiml: "<Response/>", statusCallback: "https://outage-0000.twil.io/ended?x=1", ringSeconds: 45 });
    expect(client.created).toEqual([
      {
        to: "+15555550123",
        from: FROM,
        twiml: "<Response/>",
        statusCallback: "https://outage-0000.twil.io/ended?x=1",
        statusCallbackMethod: "POST",
        statusCallbackEvent: ["completed"],
        timeout: 45,
      },
    ]);
  });

  it("reads the newest calls of the number, and keeps each call with a time", async () => {
    const client = fakeClient([new Date(5_000), null, new Date(3_000)]);
    expect(await runtimePorts(contextOf(client), globals).recent(10)).toEqual([5_000, 3_000]);
    expect(client.listed).toEqual([{ from: FROM, limit: 10 }]);
  });

  it("adds the newest texts of the sender of texts to the recent calls", async () => {
    const client = fakeClient([new Date(5_000)], [new Date(4_000), null]);
    expect(await runtimePorts(contextOf(client, { OUTAGE_TEXT_FROM: TEXT_FROM }), globals).recent(10)).toEqual([5_000, 4_000]);
    expect(client.textsListed).toEqual([{ from: TEXT_FROM, limit: 10 }]);
    const noSender = fakeClient([new Date(5_000)], [new Date(4_000)]);
    expect(await runtimePorts(contextOf(noSender), globals).recent(10)).toEqual([5_000]);
    expect(noSender.textsListed).toEqual([]);
  });

  it("counts the calls only when the read of the texts fails, and the log line has no number", async () => {
    const lines: string[] = [];
    const client = fakeClient([new Date(5_000)], new Error(`The From number ${TEXT_FROM} is not valid. Digits ${TEXT_FROM.slice(1)}.`));
    const ports = runtimePorts(contextOf(client, { OUTAGE_TEXT_FROM: TEXT_FROM }), { ...globals, log: (line) => lines.push(line) });
    expect(await ports.recent(10)).toEqual([5_000]);
    expect(lines).toEqual(["The read of the recent texts failed, so the caps count the calls only: The From number [number] is not valid. Digits [number]."]);
  });

  it("sends a text from the sender of texts, and refuses a text when the environment has no sender", async () => {
    const client = fakeClient();
    await runtimePorts(contextOf(client, { OUTAGE_TEXT_FROM: TEXT_FROM }), globals).text({ to: "+15555550123", body: "The alert system is down." });
    expect(client.texts).toEqual([{ to: "+15555550123", from: TEXT_FROM, body: "The alert system is down." }]);
    await expect(runtimePorts(contextOf(client), globals).text({ to: "+15555550123", body: "x" })).rejects.toThrow("The environment has no variable OUTAGE_TEXT_FROM.");
  });

  it("moves the status callback of a live call", async () => {
    const client = fakeClient();
    await runtimePorts(contextOf(client), globals).move("CA0001", "https://outage-0000.twil.io/ended?acked=1");
    expect(client.updated).toEqual([["CA0001", { statusCallback: "https://outage-0000.twil.io/ended?acked=1", statusCallbackMethod: "POST" }]]);
  });

  it("refuses a call and a read when the environment has no number", async () => {
    const ports = runtimePorts(contextOf(fakeClient(), { OUTAGE_FROM: undefined }), globals);
    await expect(ports.recent(1)).rejects.toThrow("The environment has no variable OUTAGE_FROM.");
    await expect(ports.call({ to: "+15555550123", twiml: "", statusCallback: "", ringSeconds: 45 })).rejects.toThrow("OUTAGE_FROM");
  });
});

describe("runtimeHandler", () => {
  it("gives the reply of the adapter as a response of the runtime", async () => {
    const client = fakeClient();
    const response = fakeResponse();
    const lines: string[] = [];
    const handler = runtimeHandler("entry", () => globalsOf(JSON.stringify(LIST), lines, response));
    const result = await new Promise<RuntimeResponse | undefined>((resolve, reject) => {
      handler(contextOf(client), { token: "token-0000", status: "down" }, (error, reply) => (error === null ? resolve(reply) : reject(error)));
    });
    expect(result).toBe(response);
    expect(response.status).toEqual([200]);
    expect(response.headers).toEqual([["Content-Type", "application/json"]]);
    expect(response.bodies).toEqual([JSON.stringify({ calls: 1 })]);
    expect(client.created).toHaveLength(1);
    expect(client.created[0]!.statusCallback.startsWith("https://outage-0000.twil.io/ended?")).toBe(true);
  });

  it("gives an error when the context has no domain", async () => {
    const handler = runtimeHandler("ended", () => globalsOf(JSON.stringify(LIST), [], fakeResponse()));
    const error = await new Promise<unknown>((resolve) => handler(contextOf(fakeClient(), { DOMAIN_NAME: undefined }), {}, resolve));
    expect(error).toEqual(new Error("The context has no DOMAIN_NAME."));
  });
});

// A fake of the maps of a Sync service. Each write and each make goes to a list. The answers are fake errors of the helper library.
function fakeMaps(writes: readonly unknown[] = [], makes: readonly unknown[] = []) {
  const written: { readonly map: string; readonly key: string; readonly data: object; readonly itemTtl: number }[] = [];
  const made: string[] = [];
  let write = 0;
  let make = 0;
  const answer = (outcome: unknown): Promise<unknown> => (outcome === undefined ? Promise.resolve({}) : Promise.reject(outcome));
  const maps = Object.assign(
    (map: string) => ({
      syncMapItems: {
        create: (options: { readonly key: string; readonly data: object; readonly itemTtl: number }) => {
          written.push({ map, ...options });
          return answer(writes[write++]);
        },
      },
    }),
    {
      create: (options: { readonly uniqueName: string }) => {
        made.push(options.uniqueName);
        return answer(makes[make++]);
      },
    },
  ) as RuntimeSyncMaps;
  return { maps, written, made };
}

const fault = (status: number, code: number): Error => Object.assign(new Error(`HTTP ${String(status)}`), { status, code });
const ITEM: CheckInPressItem = { key: `slot-b.daily.CA${"0".repeat(32)}`, data: { checkIn: "daily", copy: "slot-b", at: "2026-01-02T03:04:05.000Z" }, ttl: 3_600 };

describe("recordCheckInPress", () => {
  it("writes the item to the map of the presses with its TTL (AL-278)", async () => {
    const { maps, written, made } = fakeMaps();
    await recordCheckInPress(maps, ITEM);
    expect(written).toEqual([{ map: CHECK_IN_PRESS_MAP, key: ITEM.key, data: ITEM.data, itemTtl: 3_600 }]);
    expect(made).toEqual([]);
  });

  it("takes an item that exists as a success: HTTP 409 or the code 54208", async () => {
    for (const error of [fault(409, 54208), fault(409, 0), fault(400, 54208)]) {
      const { maps, written } = fakeMaps([error]);
      await expect(recordCheckInPress(maps, ITEM)).resolves.toBeUndefined();
      expect(written).toHaveLength(1);
    }
  });

  it("makes the map when it does not exist, and writes again; a map that another write made is a success", async () => {
    const first = fakeMaps([fault(404, 20404)]);
    await recordCheckInPress(first.maps, ITEM);
    expect(first.made).toEqual([CHECK_IN_PRESS_MAP]);
    expect(first.written).toHaveLength(2);
    const raced = fakeMaps([fault(404, 20404), fault(409, 54208)], [fault(409, 54301)]);
    await expect(recordCheckInPress(raced.maps, ITEM)).resolves.toBeUndefined();
    expect(raced.written).toHaveLength(2);
  });

  it("throws each other failure", async () => {
    await expect(recordCheckInPress(fakeMaps([fault(401, 20003)]).maps, ITEM)).rejects.toThrow("HTTP 401");
    await expect(recordCheckInPress(fakeMaps([fault(404, 20404)], [fault(500, 0)]).maps, ITEM)).rejects.toThrow("HTTP 500");
    await expect(recordCheckInPress(fakeMaps([fault(404, 20404), fault(429, 20429)]).maps, ITEM)).rejects.toThrow("HTTP 429");
    await expect(recordCheckInPress(fakeMaps(["no object"]).maps, ITEM)).rejects.toBe("no object");
  });
});

describe("checkInRuntimeHandler", () => {
  const event = { checkin: "daily", copy: "slot-b", Digits: "1", CallSid: `CA${"0".repeat(32)}` };

  function contextWith(service: string | undefined, maps: RuntimeSyncMaps) {
    const services: string[] = [];
    const context: CheckInRuntimeContext = {
      CHECKIN_SYNC_SERVICE: service,
      getTwilioClient: () => ({
        sync: {
          v1: {
            services: (sid: string) => {
              services.push(sid);
              return { syncMaps: maps };
            },
          },
        },
      }),
    };
    return { context, services };
  }

  it("writes the press to the Sync service of the variable, and says the text taken (AL-278)", async () => {
    const response = fakeResponse();
    const handler = checkInRuntimeHandler(() => globalsOf(JSON.stringify(LIST), [], response));
    const { maps, written } = fakeMaps();
    // A fake SID of a Sync service.
    const { context, services } = contextWith(`IS${"0".repeat(32)}`, maps);
    const reply = await new Promise<RuntimeResponse | undefined>((resolve, reject) => handler(context, event, (error, answer) => (error === null ? resolve(answer) : reject(error))));
    expect(reply).toBe(response);
    expect(services).toEqual([`IS${"0".repeat(32)}`]);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ map: CHECK_IN_PRESS_MAP, key: `slot-b.daily.${event.CallSid}`, itemTtl: 3_600 });
    expect(response.headers).toEqual([["Content-Type", "text/xml"]]);
    expect(response.bodies[0]).toContain(CHECK_IN_PRESS_TEXTS.taken);
  });

  it("writes the press of an alert call to the same map with a TTL of one day", async () => {
    const response = fakeResponse();
    const handler = checkInRuntimeHandler(() => globalsOf(JSON.stringify(LIST), [], response));
    const { maps, written } = fakeMaps();
    const { context } = contextWith(`IS${"0".repeat(32)}`, maps);
    await new Promise<unknown>((resolve) => handler(context, { ack: "1", Digits: "1", CallSid: event.CallSid }, (_error, answer) => resolve(answer)));
    expect(written).toEqual([expect.objectContaining({ map: CHECK_IN_PRESS_MAP, key: ackPressKey(event.CallSid), itemTtl: 86_400 })]);
    expect(response.bodies[0]).toContain(ACK_PRESS_TEXTS.taken);
  });

  it("says the text refused when the context has no Sync service, and writes nothing", async () => {
    const response = fakeResponse();
    const handler = checkInRuntimeHandler(() => globalsOf(JSON.stringify(LIST), [], response));
    const { maps, written } = fakeMaps();
    for (const service of [undefined, ""]) {
      const { context } = contextWith(service, maps);
      await new Promise<unknown>((resolve) => handler(context, event, (_error, answer) => resolve(answer)));
    }
    expect(written).toEqual([]);
    expect(response.bodies).toHaveLength(2);
    for (const body of response.bodies) expect(body).toContain(CHECK_IN_PRESS_TEXTS.refused);
  });
});

describe("twilioGlobals", () => {
  it("throws outside the Functions runtime, and names both absent globals", () => {
    expect(() => twilioGlobals()).toThrow("The Functions runtime does not give Runtime and Twilio.");
  });
});

describe("runtimeGlobalsOf", () => {
  const response = fakeResponse();
  const runtime = { getAssets: () => ({ [OUTAGE_LIST_ASSET]: { open: () => JSON.stringify(LIST) } }) };
  const twilio = { Response: class {} };

  it("names each absent part", () => {
    expect(() => runtimeGlobalsOf(undefined, twilio)).toThrow("The Functions runtime does not give Runtime.");
    expect(() => runtimeGlobalsOf({}, twilio)).toThrow("The Functions runtime does not give Runtime.getAssets.");
    expect(() => runtimeGlobalsOf(runtime, {})).toThrow("The Functions runtime does not give Twilio.Response.");
    expect(() => runtimeGlobalsOf(1, null)).toThrow("The Functions runtime does not give Runtime.getAssets and Twilio.Response.");
  });

  it("reads the Assets and makes a response with the values that it gets", () => {
    const globals = runtimeGlobalsOf(runtime, { Response: function Response() { return response; } });
    expect(Object.keys(globals.assets())).toEqual([OUTAGE_LIST_ASSET]);
    expect(globals.response()).toBe(response);
  });
});
