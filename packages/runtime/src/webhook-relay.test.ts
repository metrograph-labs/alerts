/**
 * The tests of the webhook relay of the copies. A real host of the relay is on the loopback, a fake hub is the receiver, and
 * the sender is the webhook channel of another copy. The hub checks each signature, as a receiver of Standard Webhooks does.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createSocketServer, type AddressInfo, type Server as SocketServer } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COPY_FORMAT, type CopySettings } from "@mark1russell7/alerts";
import { parseWebhookSecrets, sendWebhookEvent, verifyWebhook, WEBHOOK_HEADERS, type WebhookFetch, type WebhookSecret } from "@mark1russell7/alerts-channel-webhook";
import { fakeClock } from "@mark1russell7/algebra/clock";
import { embeddedProcess, type ServiceBuilder } from "@mark1russell7/service";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { EXCHANGE_TOKEN_LENGTH } from "./exchange-http.ts";
import { holdPath, holdText } from "./hold.ts";
import { hostFolder } from "./host.ts";
import { openRelay, relayKeeper, relaySetup, RELAY_RETRY, RelayProblem, webhookRelayHost, type OpenRelay, type RelayHostOptions } from "./webhook-relay-host.ts";
import { RELAY_BASE_PATH, RELAY_BODY_LIMIT, relayBaseUrl, relayedFetch, webhookRelay, type RelayRequest } from "./webhook-relay.ts";

/** The start of a service in the process of the test, as the entry gives it. */
const startInside = (declared: ServiceBuilder) => declared.run({ process: embeddedProcess(), telemetry: false });

const TOKEN = "fake-copy-token-".padEnd(EXCHANGE_TOKEN_LENGTH, "0");
const OTHER_TOKEN = "fake-other-token-".padEnd(EXCHANGE_TOKEN_LENGTH, "1");

/** This function gives fake secrets: fixed bytes in the form of Standard Webhooks. */
function secretsOf(byte: number): readonly WebhookSecret[] {
  const parsed = parseWebhookSecrets(`whsec_${Buffer.alloc(32, byte).toString("base64")}`);
  if (!parsed.ok) throw new Error(parsed.problem);
  return parsed.secrets;
}
const SECRETS = secretsOf(7);
const WRONG = secretsOf(9);

const ends: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const end of ends.splice(0).reverse()) await end();
});

/** This function starts a server on a free loopback port, and it gives the URL of the receiver. */
async function listening(server: Server | SocketServer): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  ends.push(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/hooks/alerts`;
}

const bodyOf = async (request: IncomingMessage): Promise<string> => {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts).toString("utf8");
};

/** A hub that makes one notice for the role `alerts` from each new signed request. */
async function hub() {
  const notices: Array<{ role: string; title: string }> = [];
  const requests: Array<{ body: string; id: string }> = [];
  const ids = new Set<string>();
  const url = await listening(
    createServer((request: IncomingMessage, response: ServerResponse) => {
      void (async () => {
        const body = await bodyOf(request);
        const headers = new Headers(request.headers as Record<string, string>);
        const id = headers.get(WEBHOOK_HEADERS.id) ?? "";
        requests.push({ body, id });
        const check = await verifyWebhook({ headers, body }, SECRETS, Date.now());
        if (check.ok && !ids.has(id)) notices.push({ role: "alerts", title: (JSON.parse(body) as { data: { title: string } }).data.title });
        if (check.ok) ids.add(id);
        response.writeHead(check.ok ? 204 : 401).end();
      })();
    }),
  );
  return { url, notices, requests };
}

/** This function starts the relay of the home copy for a receiver. */
async function relayFor(url: string, more: Partial<RelayHostOptions> = {}): Promise<{ readonly relayUrl: string; readonly relay: OpenRelay }> {
  const relay = await openRelay({ listen: { host: "127.0.0.1", port: 0 }, token: TOKEN, receiver: { url, secrets: SECRETS }, fetch, userAgent: "alerts-runtime (test)", wall: () => Date.now(), ...more }, startInside);
  ends.push(relay.stop);
  return { relay, relayUrl: relay.address.slice(0, -RELAY_BASE_PATH.length) };
}

const noDirect: WebhookFetch = async () => {
  throw new Error("The request went direct.");
};

/** This function sends one alert of the cloud copy through the relay. */
function send(relayUrl: string, url: string, more: { readonly secrets?: readonly WebhookSecret[]; readonly token?: string; readonly id?: string; readonly timeoutMs?: number; readonly now?: () => number; readonly title?: string } = {}) {
  return sendWebhookEvent(
    { secrets: more.secrets ?? SECRETS, fetch: relayedFetch({ relayUrl, token: more.token ?? TOKEN, direct: noDirect }), userAgent: "alerts-runtime (test)", timeoutMs: more.timeoutMs, now: more.now },
    { url, type: "alert.message", id: more.id ?? "key-1", data: { title: more.title ?? "Flood Warning – é" } },
  );
}

describe("the webhook relay of a copy", () => {
  it("gives a signed alert of the cloud copy to the hub, and the hub makes one notice for the role alerts", async () => {
    const receiver = await hub();
    const { relayUrl } = await relayFor(receiver.url);
    expect(await send(relayUrl, receiver.url)).toMatchObject({ ok: true });
    expect(receiver.notices).toEqual([{ role: "alerts", title: "Flood Warning – é" }]);
    // The same message of the home copy has the same id. Thus the hub makes no second notice.
    expect(await sendWebhookEvent({ secrets: SECRETS, fetch }, { url: receiver.url, type: "alert.message", id: "key-1", data: { title: "Flood Warning – é" } })).toMatchObject({ ok: true });
    expect(receiver.requests.map((request) => request.id)).toEqual(["key-1", "key-1"]);
    expect(receiver.notices).toHaveLength(1);
  });

  it("refuses a wrong signature and an old one, and the hub gets no request", async () => {
    const receiver = await hub();
    const { relayUrl } = await relayFor(receiver.url);
    expect(await send(relayUrl, receiver.url, { secrets: WRONG })).toMatchObject({ ok: false, kind: "auth" });
    expect(await send(relayUrl, receiver.url, { now: () => Date.now() - 10 * 60_000 })).toMatchObject({ ok: false, kind: "auth" });
    expect(receiver.requests).toEqual([]);
  });

  it("refuses a changed body", async () => {
    const receiver = await hub();
    const { relayUrl } = await relayFor(receiver.url);
    const through = relayedFetch({ relayUrl, token: TOKEN, direct: noDirect });
    const changed: WebhookFetch = (url, init) => through(url, { ...init, body: (init.body ?? "").replace("Flood", "Blood") });
    expect(await sendWebhookEvent({ secrets: SECRETS, fetch: changed }, { url: receiver.url, type: "alert.message", id: "key-1", data: { title: "Flood" } })).toMatchObject({ ok: false, kind: "auth" });
    expect(receiver.requests).toEqual([]);
  });

  it("gives each signed text to the receiver with no change, and no text with a change in one field", async () => {
    const url = "http://127.0.0.1:8099/hooks/receiver";
    await fc.assert(
      fc.asyncProperty(fc.string({ unit: "binary" }), fc.stringMatching(/^[a-z0-9-]{1,40}$/u), fc.constantFrom("id", "timestamp", "signature", "body"), async (title, id, field) => {
        const sent: Array<{ headers: Record<string, string>; body: string | undefined }> = [];
        const relay = webhookRelay({
          receiver: { url, secrets: SECRETS },
          fetch: async (_url, init) => {
            sent.push({ headers: init.headers, body: init.body });
            return { status: 204, text: async () => "", headers: { get: () => null } };
          },
          userAgent: "test",
          wall: () => 1_775_066_400_000,
        });
        // The channel signs the request, and this fetch keeps it.
        let signed: RelayRequest | undefined;
        const keep: WebhookFetch = async (_url, { headers, body }) => {
          signed = { url, id: headers[WEBHOOK_HEADERS.id]!, timestamp: headers[WEBHOOK_HEADERS.timestamp]!, signature: headers[WEBHOOK_HEADERS.signature]!, body: body! };
          return { status: 204, text: async () => "", headers: { get: () => null } };
        };
        await sendWebhookEvent({ secrets: SECRETS, fetch: keep, now: () => 1_775_066_400_000 }, { url, type: "alert.message", id, data: { title } });
        expect(await relay(signed!)).toEqual({ status: 204 });
        expect(sent).toEqual([{ body: signed!.body, headers: expect.objectContaining({ [WEBHOOK_HEADERS.id]: id, [WEBHOOK_HEADERS.timestamp]: signed!.timestamp, [WEBHOOK_HEADERS.signature]: signed!.signature }) }]);
        // A new time in the tolerance needs a new signature too.
        const changed = { id: `${id}0`, timestamp: String(Number(signed!.timestamp) + 1), signature: `v1,${Buffer.alloc(32, 1).toString("base64")}`, body: `${signed!.body} ` }[field];
        expect(await relay({ ...signed!, [field]: changed })).toEqual({ status: 401 });
        expect(sent).toHaveLength(1);
      }),
      { numRuns: 60 },
    );
  });

  it("refuses a call with another token or with no token, before the check of the signature", async () => {
    const receiver = await hub();
    const { relayUrl } = await relayFor(receiver.url);
    expect(await send(relayUrl, receiver.url, { token: OTHER_TOKEN })).toMatchObject({ ok: false, kind: "auth" });
    // This fetch removes the header Authorization, and it keeps the status of each answer.
    const statuses: number[] = [];
    const bare: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      headers.delete("authorization");
      const response = await fetch(input, { ...init, headers });
      statuses.push(response.status);
      return response;
    };
    const through = relayedFetch({ relayUrl, token: TOKEN, direct: noDirect, fetch: bare });
    expect(await sendWebhookEvent({ secrets: SECRETS, fetch: through }, { url: receiver.url, type: "alert.message", id: "key-1", data: {} })).toMatchObject({ ok: false, kind: "auth" });
    expect(statuses).toEqual([401]);
    expect(receiver.requests).toEqual([]);
  });

  it("sends only to the receiver of its own copy", async () => {
    const receiver = await hub();
    const other = await hub();
    const { relayUrl } = await relayFor(receiver.url);
    expect(await send(relayUrl, other.url)).toMatchObject({ ok: false });
    expect([...receiver.requests, ...other.requests]).toEqual([]);
  });

  it("refuses a body above the limit, and the hub gets no request", async () => {
    const receiver = await hub();
    const { relayUrl } = await relayFor(receiver.url);
    expect(await send(relayUrl, receiver.url, { title: "x".repeat(RELAY_BODY_LIMIT) })).toMatchObject({ ok: false });
    expect(receiver.requests).toEqual([]);
  });

  it("gives the status and the wait of a receiver that is busy", async () => {
    const url = await listening(createServer((_request, response) => response.writeHead(429, { "retry-after": "7" }).end()));
    const { relayUrl } = await relayFor(url);
    expect(await send(relayUrl, url)).toMatchObject({ ok: false, kind: "rate-limited", retryAfter: 7_000 });
  });

  it.each([
    ["resets the connection", (server: SocketServer) => server.on("connection", (socket) => socket.once("data", () => socket.resetAndDestroy()))],
    ["cuts its answer", (server: SocketServer) => server.on("connection", (socket) => socket.once("data", () => socket.end("HTTP/1.1 204 No")))],
  ])("gives a failure that goes again when the receiver %s", async (_name, fault) => {
    const url = await listening(fault(createSocketServer()));
    const { relayUrl } = await relayFor(url);
    expect(await send(relayUrl, url)).toMatchObject({ ok: false, kind: "rate-limited" });
  });

  it("gives a failure that goes again when the receiver stalls, and when the relay is down", async () => {
    const sockets = new Set<{ destroy(): void }>();
    const stalled = createSocketServer((socket) => void sockets.add(socket));
    const url = await listening(stalled);
    ends.push(async () => sockets.forEach((socket) => socket.destroy()));
    const { relayUrl, relay } = await relayFor(url, { limit: 100 });
    expect(await send(relayUrl, url)).toMatchObject({ ok: false, kind: "rate-limited" });
    const slow = await relayFor(url, { limit: 2_000 });
    expect(await send(slow.relayUrl, url, { timeoutMs: 100 })).toMatchObject({ ok: false, kind: "timeout" });
    await relay.stop();
    expect(await send(relayUrl, url)).toMatchObject({ ok: false, kind: "network" });
  });

  it("sends a request for an https receiver direct", async () => {
    const direct: string[] = [];
    const through = relayedFetch({
      relayUrl: "http://127.0.0.1:1",
      token: TOKEN,
      direct: async (url) => {
        direct.push(url);
        return { status: 204, text: async () => "", headers: { get: () => null } };
      },
    });
    expect(await sendWebhookEvent({ secrets: SECRETS, fetch: through }, { url: "https://hooks.example.test/a", type: "alert.message", id: "key-1", data: {} })).toMatchObject({ ok: true });
    expect(direct).toEqual(["https://hooks.example.test/a"]);
  });

  it("adds its base path to the URL of the copy", () => {
    for (const url of ["http://home.example.ts.net:4753", "http://home.example.ts.net:4753/"]) expect(relayBaseUrl(url)).toBe("http://home.example.ts.net:4753/relay");
    expect(relayBaseUrl("https://home.example.ts.net/alerts/")).toBe("https://home.example.ts.net/alerts/relay");
  });
});

describe("the relay of a supervisor", () => {
  const HOME: CopySettings = { format: COPY_FORMAT, id: "home", rank: 0, listen: { host: "100.64.0.1", port: 4751 }, peers: [{ id: "cloud", url: "http://cloud.example.ts.net:4751" }], relayListen: { host: "100.64.0.1", port: 4753 } };
  const SECRET_TEXT = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
  const receiver = { url: "http://127.0.0.1:8099/hooks/receiver", secrets: SECRETS };
  const KEYS: Readonly<Record<string, string>> = { COPY_TOKEN: TOKEN, WEBHOOK_SECRET: SECRET_TEXT, SUPERVISOR_WEBHOOK_URL: receiver.url };
  const lookup = (more: Readonly<Record<string, string>>) => (name: string) => ({ ...KEYS, ...more })[name];

  /** This function gives a free loopback port. */
  async function freePort(): Promise<number> {
    const free = createSocketServer();
    await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
    const { port } = free.address() as AddressInfo;
    await new Promise((resolve) => free.close(resolve));
    return port;
  }

  /** This function makes the folder of a home copy with a relay, and gives the folder and the URL of its relay. */
  async function homeFolder(hubUrl: string) {
    const home = await mkdtemp(join(tmpdir(), "alerts-relay-"));
    ends.push(() => rm(home, { recursive: true, force: true }));
    const port = await freePort();
    const copy = JSON.stringify({ ...HOME, relayListen: { host: "127.0.0.1", port } });
    await writeFile(join(home, "copy.json"), copy);
    await writeFile(join(home, "secrets.env"), `COPY_TOKEN=${TOKEN}\nWEBHOOK_SECRET=${SECRET_TEXT}\nSUPERVISOR_WEBHOOK_URL=${hubUrl}\n`);
    return { home, copy, relayUrl: `http://127.0.0.1:${String(port)}` };
  }

  it("needs the field relayListen, the receiver and the token, and no problem holds a value", () => {
    const { relayListen, ...without } = HOME;
    expect(relaySetup(without, lookup({}))).toBeUndefined();
    expect(relaySetup(HOME, lookup({}))).toEqual({ listen: relayListen, token: TOKEN, receiver });
    const problems: ReadonlyArray<readonly [Record<string, string>, string]> = [
      [{ SUPERVISOR_WEBHOOK_URL: "" }, "The relay needs the key SUPERVISOR_WEBHOOK_URL"],
      [{ COPY_TOKEN: "short-value" }, "The relay needs the key COPY_TOKEN"],
      // A bad secret names its own key, and not the key of the URL.
      [{ WEBHOOK_SECRET: "whsec_short-value!" }, "The value of WEBHOOK_SECRET is not a list of secrets"],
    ];
    for (const [keys, text] of problems) {
      const thrown = (() => {
        try {
          return relaySetup(HOME, lookup(keys));
        } catch (error) {
          return error;
        }
      })();
      expect(thrown).toBeInstanceOf(RelayProblem);
      expect(String(thrown)).toContain(text);
      expect(String(thrown)).not.toContain("short-value");
    }
    expect(() => webhookRelayHost({ listen: HOME.relayListen!, token: "short-token", receiver, fetch, userAgent: "x", wall: () => 0 })).toThrow(/fewer than 32/u);
  });

  it("starts again after a failed start, writes one warning, and stops its retries", async () => {
    const clock = fakeClock(0);
    const lines: string[] = [];
    let starts = 0;
    let stops = 0;
    const keeper = relayKeeper({
      clock,
      log: (text) => lines.push(`log ${text}`),
      warn: (text) => lines.push(`warn ${text}`),
      open: async () => {
        starts += 1;
        if (starts < 3) throw new Error("listen EADDRNOTAVAIL: address not available 100.64.0.1:4753");
        return { address: "", stop: async () => void (stops += 1) };
      },
    });
    keeper.start();
    for (let wait = 0; wait < 3; wait += 1) {
      await keeper.idle();
      await clock.advance(RELAY_RETRY);
    }
    await keeper.idle();
    expect(starts).toBe(3);
    expect(lines).toEqual(["warn The webhook relay of this copy did not start. It starts again each 60 s. The cause is EADDRNOTAVAIL.", "log The webhook relay of this copy listens."]);
    expect(lines.join()).not.toContain("100.64");
    await keeper.stop();
    expect(stops).toBe(1);

    const broken = relayKeeper({ clock, log: () => undefined, warn: () => undefined, open: async () => Promise.reject(new Error(`start ${String((starts += 1))}`)) });
    broken.start();
    await broken.idle();
    await broken.stop();
    await clock.advance(3 * RELAY_RETRY);
    expect(starts).toBe(4);
  });

  it("gives an error when its port is in use, and listens after the port is free", async () => {
    const blocker = createSocketServer();
    await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
    const listen = { host: "127.0.0.1", port: (blocker.address() as AddressInfo).port };
    const options: RelayHostOptions = { listen, token: TOKEN, receiver, fetch, userAgent: "x", wall: () => Date.now() };
    await expect(openRelay(options, startInside)).rejects.toThrow(/EADDRINUSE/u);
    await new Promise((resolve) => blocker.close(resolve));
    const relay = await openRelay(options, startInside);
    expect(new URL(relay.address).port).toBe(String(listen.port));
    await relay.stop();
  });

  it("serves the relay from the supervisor while a hold keeps the runtime down, and stops it with the supervisor", async () => {
    const hubServer = await hub();
    const { home, relayUrl } = await homeFolder(hubServer.url);
    const { supervisor } = await import("./supervise.ts");
    // The hold mark of a deploy: the supervisor starts no runtime.
    await mkdir(hostFolder(home), { recursive: true });
    await writeFile(holdPath(hostFolder(home)), holdText({ token: "test", until: Date.now() + 10 * 60_000 }));
    const life = await startInside(supervisor(home, startInside));
    try {
      await life.started;
      await expect.poll(async () => (await send(relayUrl, hubServer.url)).ok, { timeout: 5_000 }).toBe(true);
      expect(hubServer.notices).toEqual([{ role: "alerts", title: "Flood Warning – é" }]);
    } finally {
      await life.shutdown("the test ended");
      await life.done;
    }
    expect(await send(relayUrl, hubServer.url)).toMatchObject({ ok: false, kind: "network" });
  });

  it("serves the relay with no telemetry when the file otel.env cannot be read, and tells the cause", async () => {
    const hubServer = await hub();
    const { home, relayUrl } = await homeFolder(hubServer.url);
    await mkdir(join(home, "otel.env"));
    const lines: string[] = [];
    const line = (text: string): void => void lines.push(text);
    const { relayOf } = await import("./supervise.ts");
    const relay = await relayOf(home, fakeClock(0), { log: line, warn: line, error: line }, startInside);
    ends.push(async () => relay?.stop());
    await relay?.ready();
    expect(lines).toEqual(["The webhook relay has no telemetry, because its start with the file otel.env failed. The cause is EISDIR.", "The webhook relay of this copy listens."]);
    expect(await send(relayUrl, hubServer.url)).toMatchObject({ ok: true });
  });

  it("starts the relay after a correction of a bad file, and has none with no field relayListen", async () => {
    const hubServer = await hub();
    const { home, copy, relayUrl } = await homeFolder(hubServer.url);
    const clock = fakeClock(0);
    const lines: string[] = [];
    const line = (text: string): void => void lines.push(text);
    const { relayOf } = await import("./supervise.ts");
    await writeFile(join(home, "copy.json"), copy.slice(1));
    const relay = await relayOf(home, clock, { log: line, warn: line, error: line }, startInside);
    ends.push(async () => relay?.stop());
    await relay?.ready();
    expect(lines).toEqual([expect.stringMatching(/did not start\. .*The file copy\.json/u)]);
    await writeFile(join(home, "copy.json"), copy);
    await clock.advance(RELAY_RETRY);
    await relay?.ready();
    expect(lines.slice(1)).toEqual(["The webhook relay of this copy listens."]);
    expect(await send(relayUrl, hubServer.url)).toMatchObject({ ok: true });
    await writeFile(join(home, "copy.json"), JSON.stringify({ format: COPY_FORMAT, id: "home", rank: 0 }));
    expect(await relayOf(home, clock, { log: line, warn: line, error: line }, startInside)).toBeUndefined();
  });
});
