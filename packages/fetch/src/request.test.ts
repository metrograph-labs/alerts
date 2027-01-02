import type { FetchSignal, SourceId } from "@mark1russell7/alerts";
import type { Condition, Exchange, Reply, Transport } from "polite-crawler/api";
import { fakeClock } from "@mark1russell7/algebra/clock";
import fc from "fast-check";
import { DEFAULT_POLICY } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { errorCode, failureByCode } from "./codes.ts";
import { problemDetail } from "./failure.ts";
import type { RequestLimits, RequestTime } from "./limits.ts";
import type { RequestEnd, RequestFault, RequestPace } from "./pace.ts";
import { createRequester, DEFAULT_TIMEOUT_MS, linkSignal, type RequesterOptions } from "./request.ts";
import { testPace } from "./testing.ts";

const START = Date.parse("2026-11-15T00:00:00.000Z");

const reply = (status: number, body = "", headers: Record<string, string> = {}): Reply => ({
  status,
  statusText: status === 200 ? "OK" : status === 304 ? "Not Modified" : "Error",
  headers,
  body,
});

type Step = Reply | ((exchange: Exchange, signal: AbortSignal | undefined) => Promise<Reply>);

/** A server that gives no answer. The transport ends with its own error, as a library does, and not with the reason of the abort. */
const hangs: Exclude<Step, Reply> = (_exchange, signal) =>
  new Promise<Reply>((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("the transport closed the socket")), { once: true }));

/** This function makes a requester whose transport gives the steps in turn, and then the last step again. */
const requesterWith = (steps: readonly Step[], options: Partial<RequesterOptions> = {}, parts: Partial<RequestPace> = {}) => {
  const sent: Exchange[] = [];
  const clock = testPace(START);
  let index = 0;
  const transport: Transport = async (exchange, signal) => {
    sent.push(exchange);
    const step = steps[Math.min(index++, steps.length - 1)];
    if (step === undefined) throw new Error("no step");
    return typeof step === "function" ? step(exchange, signal) : step;
  };
  const requester = createRequester({
    source: "test-api" as SourceId,
    pace: { ...clock.pace, ...parts },
    transport,
    baseUrl: "https://api.test/v1//",
    headers: { accept: "application/json", "user-agent": "alerts-tests" },
    minIntervalMs: 0,
    ...options,
  });
  return { requester, sent, clock };
};

describe("createRequester", () => {
  it("sends the option read to the transport, and gives the bytes of the answer", async () => {
    const bytes = new Uint8Array([10, 3, 50, 46, 48]);
    const { requester, sent } = requesterWith([{ ...reply(200, "", { "content-type": "application/x-protobuf" }), bytes }]);
    const result = await requester.send({ path: "/alerts.pb", what: "the alerts", read: "bytes" });
    expect(sent[0]?.read).toBe("bytes");
    expect(result.ok && result.answer.reply.bytes).toEqual(bytes);
    await requester.send({ path: "/alerts.json", what: "the alerts" });
    expect(sent[1]).not.toHaveProperty("read");
  });

  it("removes the slashes at the end of the base URL, and sends a GET with the headers", async () => {
    const { requester, sent } = requesterWith([reply(200, "{}")]);
    expect(requester.baseUrl).toBe("https://api.test/v1");
    expect(requester.host).toBe("api.test");
    expect(requester.timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
    const result = await requester.send({ path: "/alerts?x=1", what: "the alerts" });
    expect(result).toMatchObject({ ok: true, url: "https://api.test/v1/alerts?x=1" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "GET", url: "https://api.test/v1/alerts?x=1", body: null });
    expect(sent[0]?.headers).toMatchObject({ accept: "application/json", "user-agent": "alerts-tests" });
  });

  it("keeps one second between two requests to a host, when the source gives no interval", async () => {
    const { requester, clock } = requesterWith([reply(200, "{}")], { minIntervalMs: undefined as never });
    const times: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      await requester.send({ path: "/", what: "the root" });
      times.push(clock.now() - START);
    }
    expect(times).toEqual([0, 1000, 2000]);
  });

  it("gives the latency of the transport", async () => {
    const steps: Step[] = [];
    const { requester, clock } = requesterWith(steps);
    steps.push(async () => {
      clock.move(25);
      return reply(200, "{}");
    });
    const result = await requester.send({ path: "/", what: "the root" });
    expect(result).toMatchObject({ ok: true, latency: 25 });
  });

  it("sends the validators with a store of conditions, and a 304 is a success", async () => {
    const { requester, sent } = requesterWith([reply(200, "{}", { etag: '"v1"' }), reply(304)]);
    const conditions = new Map<string, Condition>();
    const first = await requester.send({ path: "/a", what: "a", conditions });
    expect(first).toMatchObject({ ok: true });
    expect(conditions.get("https://api.test/v1/a")?.etag).toBe('"v1"');
    const second = await requester.send({ path: "/a", what: "a", conditions });
    expect(sent[1]?.headers["if-none-match"]).toBe('"v1"');
    expect(second.ok && second.answer.classified.outcome).toBe("not-modified");
  });

  it("gives a failure for a 304 with no store of conditions", async () => {
    const result = await requesterWith([reply(304)]).requester.send({ path: "/a", what: "a" });
    expect(result).toMatchObject({ ok: false, url: "https://api.test/v1/a", failure: { kind: "refused", message: "304 Not Modified (not-modified)" } });
    expect(!result.ok && result.answer?.reply.status).toBe(304);
  });

  it("maps an answer that is not a success with the reader of the problem text", async () => {
    const body = JSON.stringify({ detail: "bad area" });
    const { requester } = requesterWith([reply(400, body)], { detail: problemDetail });
    expect(await requester.send({ path: "/a", what: "a" })).toMatchObject({ ok: false, failure: { kind: "refused", message: "400 Error: bad area" } });
    const plain = requesterWith([reply(400, body)]).requester;
    expect(await plain.send({ path: "/a", what: "a" })).toMatchObject({ ok: false, failure: { kind: "refused", message: "400 Error" } });
  });

  it("gives the failure network when the transport throws", async () => {
    const broken = requesterWith([
      async () => {
        throw new Error("connection reset");
      },
    ]).requester;
    const result = await broken.send({ path: "/a", what: "a" });
    expect(result).toMatchObject({ ok: false, failure: { kind: "network" } });
    expect(!result.ok && result.failure.message).toContain("connection reset");
  });

  it("sends a POST with the body, and the message of a failure has no secret", async () => {
    const key = "key-5e1c7a";
    const refusal = JSON.stringify({ errors: [{ message: `Unsupported API key: ${key}`, code: 21 }] });
    const firstError = (text: string): string | undefined => (JSON.parse(text) as { errors: { message: string }[] }).errors[0]?.message;
    const { requester, sent } = requesterWith([reply(403, refusal)], { detail: firstError, secrets: [key], headers: { "content-type": "application/json" } });
    const body = JSON.stringify({ api_key: key });
    const result = await requester.send({ path: "/get-mag-alert", what: "the current alert", body });
    expect(sent).toEqual([{ method: "POST", url: "https://api.test/v1/get-mag-alert", headers: { "content-type": "application/json" }, body }]);
    expect(result).toMatchObject({ ok: false, failure: { kind: "refused" } });
    expect(!result.ok && result.failure.message).toContain("Unsupported API key");
    expect(!result.ok && result.failure.message).not.toContain(key);
    expect(!result.ok && result.answer?.reply.status).toBe(403);
  });

  it("removes the secrets from the message of an error of the transport", async () => {
    const key = "key-5e1c7a";
    const broken = requesterWith(
      [
        async () => {
          throw new Error(`the body ${key} was cut`);
        },
      ],
      { secrets: [key] },
    ).requester;
    const result = await broken.send({ path: "/a", what: "a", body: "{}" });
    expect(result).toMatchObject({ ok: false, failure: { kind: "network" } });
    expect(!result.ok && result.failure.message).toContain("was cut");
    expect(!result.ok && result.failure.message).not.toContain(key);
  });

  it("gives the failure timeout at the end of the time limit", async () => {
    const slow = requesterWith([hangs], { timeoutMs: 20 }).requester;
    expect(await slow.send({ path: "/a", what: "a" })).toEqual({
      ok: false,
      url: "https://api.test/v1/a",
      failure: { kind: "timeout", message: "no answer in 20 ms: https://api.test/v1/a" },
    });
  });

  it("throws the reason of the caller at an abort, and not the error of the transport", async () => {
    const controller = new AbortController();
    const reason = new Error("the caller stops");
    const { requester } = requesterWith([
      (exchange, signal) => {
        const answer = hangs(exchange, signal);
        controller.abort(reason);
        return answer;
      },
    ]);
    await expect(requester.send({ path: "/a", what: "a" }, controller.signal)).rejects.toBe(reason);
  });
});

describe("the measured limits of a requester", () => {
  /** This function gives limits with one fixed limit, and the record of their calls. */
  const fixedLimits = (limit: number) => {
    const asked: [SourceId, number][] = [];
    const noted: [SourceId, RequestTime][] = [];
    const limits: RequestLimits = {
      limit: (source, hand) => {
        asked.push([source, hand]);
        return limit;
      },
      note: (source, time) => noted.push([source, time]),
    };
    return { limits, asked, noted };
  };

  it("asks for the limit with the hand limit of the source, and gives the time of each success back", async () => {
    const { limits, asked, noted } = fixedLimits(60_000);
    const { requester, clock } = requesterWith([async () => (clock.move(1234), reply(200, "[]"))], { limits, timeoutMs: 30_000 });
    expect(requester.timeoutMs).toBe(30_000);
    expect(await requester.send({ path: "/a", what: "a" })).toMatchObject({ ok: true, latency: 1234 });
    expect(asked).toEqual([["test-api", 30_000]]);
    expect(noted).toEqual([["test-api", { ms: 1234, answered: true }]]);
  });

  it("gives the hand limit of the package to the limits when the source gives none", async () => {
    const { limits, asked } = fixedLimits(60_000);
    await requesterWith([reply(200)], { limits }).requester.send({ path: "/a", what: "a" });
    expect(asked).toEqual([["test-api", DEFAULT_TIMEOUT_MS]]);
  });

  it("gives the time of a 304 answer of a conditional request back", async () => {
    const { limits, noted } = fixedLimits(60_000);
    const conditions = { get: () => ({ etag: '"1"' }) as Condition, set: () => undefined };
    expect(await requesterWith([reply(304)], { limits }).requester.send({ path: "/a", what: "a", conditions })).toMatchObject({ ok: true });
    expect(noted).toHaveLength(1);
  });

  it("stops a request at the measured limit, names it in the failure, and notes a request with no answer", async () => {
    const { limits, noted } = fixedLimits(20);
    const { requester } = requesterWith([hangs], { limits, timeoutMs: 10 });
    expect(await requester.send({ path: "/a", what: "a" })).toMatchObject({ ok: false, failure: { kind: "timeout", message: "no answer in 20 ms: https://api.test/v1/a" } });
    expect(noted).toEqual([["test-api", { ms: 20, answered: false }]]);
  });

  it("keeps the hand limit for an optional request, and does not note its time", async () => {
    const { limits, asked, noted } = fixedLimits(60_000);
    const { requester, clock } = requesterWith([hangs, reply(200)], { limits, timeoutMs: 20 });
    expect(await requester.send({ path: "/a", what: "a", optional: true })).toMatchObject({ ok: false, failure: { kind: "timeout", message: "no answer in 20 ms: https://api.test/v1/a" } });
    // The backoff of the host after the first request ends.
    clock.move(10_000);
    expect(await requester.send({ path: "/a", what: "a", optional: true })).toMatchObject({ ok: true });
    expect([asked, noted]).toEqual([[], []]);
  });

  it("notes no time for an error answer, a fault of the network or the abort of the caller", async () => {
    const { limits, noted } = fixedLimits(60_000);
    const controller = new AbortController();
    const fault: Step = async () => {
      throw new Error("connection reset");
    };
    const stopped: Step = (exchange, signal) => {
      const answer = hangs(exchange, signal);
      controller.abort(new Error("the caller stops"));
      return answer;
    };
    const { requester } = requesterWith([reply(500), fault, stopped], { limits });
    expect(await requester.send({ path: "/a", what: "a" })).toMatchObject({ ok: false, failure: { kind: "server" } });
    expect(await requester.send({ path: "/a", what: "a" })).toMatchObject({ ok: false, failure: { kind: "network" } });
    await expect(requester.send({ path: "/a", what: "a" }, controller.signal)).rejects.toThrow("the caller stops");
    expect(noted).toEqual([]);
  });
});

/** A signal of the contract that is not an `AbortSignal`, with the count of its listeners. */
const foreign = () => {
  const listeners = new Set<() => void>();
  const signal: FetchSignal & { reason?: unknown } = {
    aborted: false,
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  };
  const abort = (reason: unknown): void => {
    Object.assign(signal, { aborted: true, reason });
    for (const listener of listeners) listener();
  };
  return { signal, abort, listeners };
};

describe("linkSignal", () => {
  it("keeps an AbortSignal as it is, and keeps no signal as no signal", () => {
    const controller = new AbortController();
    expect(linkSignal(controller.signal).stop).toBe(controller.signal);
    expect(linkSignal(undefined).stop).toBeUndefined();
  });

  it("links a signal of another kind: the AbortSignal aborts at its abort, with the same reason", () => {
    const { signal, abort } = foreign();
    const { stop } = linkSignal(signal);
    expect(stop?.aborted).toBe(false);
    const reason = new Error("The fetch ended at its limit.");
    abort(reason);
    expect(stop?.aborted).toBe(true);
    expect(stop?.reason).toBe(reason);
  });

  it("gives an aborted AbortSignal for a signal of another kind that aborted before", () => {
    const { signal, abort } = foreign();
    const reason = new Error("The runtime stops.");
    abort(reason);
    const { stop } = linkSignal(signal);
    expect(stop?.aborted).toBe(true);
    expect(stop?.reason).toBe(reason);
  });

  it("leaves no listener on the signal after a request", async () => {
    const { signal, abort, listeners } = foreign();
    const { requester } = requesterWith([reply(200), reply(500), hangs]);
    await requester.send({ path: "/a", what: "a" }, signal);
    await requester.send({ path: "/a", what: "a" }, signal);
    expect(listeners.size).toBe(0);
    const reason = new Error("The runtime stops.");
    const last = requester.send({ path: "/a", what: "a" }, signal);
    expect(listeners.size).toBe(1);
    abort(reason);
    await expect(last).rejects.toBe(reason);
    expect(listeners.size).toBe(0);
  });
});

describe("the options of a requester", () => {
  it.each([{ timeoutMs: 0 }, { timeoutMs: -1 }, { timeoutMs: Number.NaN }, { timeoutMs: Number.POSITIVE_INFINITY }, { timeoutMs: 2 ** 31 }, { minIntervalMs: -1 }, { minIntervalMs: Number.NaN }, { minIntervalMs: Number.POSITIVE_INFINITY }])(
    "refuses %j at the start",
    (options) => {
      expect(() => requesterWith([reply(200)], options)).toThrow(RangeError);
    },
  );

  it("rounds a time limit with a fraction up", () => {
    expect(requesterWith([reply(200)], { timeoutMs: 20.1 }).requester.timeoutMs).toBe(21);
  });

  it("uses the interval of the policy when the source gives none", async () => {
    const { requester, clock } = requesterWith([reply(200)], { minIntervalMs: undefined }, { policy: { ...DEFAULT_POLICY, apiIntervalMs: 7000 } });
    expect(requester.minIntervalMs).toBe(7000);
    await requester.send({ path: "/a", what: "a" });
    await requester.send({ path: "/a", what: "a" });
    expect(clock.now() - START).toBe(7000);
    expect(requesterWith([reply(200)], { minIntervalMs: undefined }).requester.minIntervalMs).toBe(DEFAULT_POLICY.apiIntervalMs);
    expect(requesterWith([reply(200)], { minIntervalMs: 250 }).requester.minIntervalMs).toBe(250);
  });
});

describe("one request", () => {
  it("joins its headers over the headers of the requester, and uses its own transport", async () => {
    const { requester, sent } = requesterWith([reply(200)]);
    const own: Exchange[] = [];
    const transport: Transport = async (exchange) => (own.push(exchange), reply(200, "own"));
    expect(await requester.send({ path: "/a", what: "a", headers: { accept: "text/csv", "last-event-id": "7" }, transport })).toMatchObject({ ok: true, answer: { reply: { body: "own" } } });
    await requester.send({ path: "/a", what: "a" });
    expect(own.map(({ headers }) => headers)).toEqual([{ accept: "text/csv", "user-agent": "alerts-tests", "last-event-id": "7" }]);
    expect(sent.map(({ headers }) => headers)).toEqual([{ accept: "application/json", "user-agent": "alerts-tests" }]);
  });

  it.each(["@evil.test/a", ".evil.test/a", ":8443/a", "a", "#a", "\\a"])("does not send the path %j, which can change the host", async (path) => {
    const { requester, sent } = requesterWith([reply(200)], { baseUrl: "https://api.test", secrets: ["evil"] });
    const result = await requester.send({ path, what: "the alerts" });
    expect(result).toMatchObject({ ok: false, failure: { kind: "refused", message: expect.stringContaining("the path of the alerts") as string } });
    expect(JSON.stringify(result)).not.toContain("evil");
    expect(sent).toEqual([]);
  });

  it("sends each request to the host of the base URL, for each path", async () => {
    const path = fc.oneof(fc.string(), fc.string({ unit: fc.constantFrom("/", "\\", "@", ":", ".", "?", "#", "a", "8") }), fc.webPath());
    await fc.assert(
      fc.asyncProperty(path, fc.constantFrom("https://api.test", "https://api.test/v1/"), async (given, baseUrl) => {
        const { requester, sent } = requesterWith([reply(200)], { baseUrl });
        const result = await requester.send({ path: given, what: "a" });
        for (const { url } of sent) expect(new URL(url).host).toBe("api.test");
        expect(sent.length).toBe(result.ok ? 1 : 0);
      }),
    );
  });

  it("gives the new address of a redirect with no secret and no control character", async () => {
    const { requester } = requesterWith([reply(301, "", { location: "https://new.test/a?key=s3cret\u0007" })], { secrets: ["s3cret"] });
    const result = await requester.send({ path: "/a", what: "a" });
    expect(result).toMatchObject({ ok: false, failure: { kind: "refused", message: expect.stringMatching(/^301 Error \(redirect to https:\/\/new\.test\/a\?key=[^)]*\)$/u) as string } });
    expect(JSON.stringify(result)).not.toContain("s3cret");
  });

  it("reads the problem text and the codes of an error answer with a body of bytes", async () => {
    const body = JSON.stringify({ detail: "the key s3cret is not valid", error: { code: "API_KEY_INVALID" } });
    const bytes = new TextEncoder().encode(body);
    const refine = failureByCode({ codesOf: errorCode, rules: [{ codes: ["API_KEY_INVALID"], kind: "auth" }] });
    const { requester } = requesterWith([{ ...reply(400), bytes }, { ...reply(200), bytes }], { detail: problemDetail, refine, secrets: ["s3cret"] });
    const result = await requester.send({ path: "/a", what: "a", read: "bytes" });
    expect(result).toMatchObject({ ok: false, failure: { kind: "auth", message: expect.stringMatching(/^400 Error: the key .* is not valid$/u) as string } });
    expect(!result.ok && result.failure.message).not.toContain("s3cret");
    // A success keeps its bytes only: a text of a large binary body costs memory.
    expect(await requester.send({ path: "/a", what: "a", read: "bytes" })).toMatchObject({ ok: true, answer: { reply: { body: "", bytes } } });
  });

  it("gives the failure timeout when the transport ends at its own shorter time limit", async () => {
    const noted: RequestTime[] = [];
    const limits: RequestLimits = { limit: () => 60_000, note: (_source, time) => void noted.push(time) };
    const ends = (error: Error): Step => async () => {
      clock.move(5000);
      throw error;
    };
    const late = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const { requester, clock } = requesterWith([ends(new Error("no answer in 5 s", { cause: late }))], { limits });
    expect(await requester.send({ path: "/a", what: "a" })).toMatchObject({ ok: false, failure: { kind: "timeout", message: "no answer in 5000 ms: https://api.test/v1/a" } });
    expect(noted).toEqual([{ ms: 5000, answered: false }]);
    const ring = new Error("a");
    ring.cause = ring;
    expect(await requesterWith([async () => Promise.reject(ring)]).requester.send({ path: "/a", what: "a" })).toMatchObject({ failure: { kind: "network" } });
  });
});

describe("the clock of a requester", () => {
  it("ends the time limit on the clock of the pace, and stops its timer after an answer", async () => {
    const clock = fakeClock();
    const { requester } = requesterWith([reply(200), hangs], { timeoutMs: 30_000 }, { clock });
    await requester.send({ path: "/a", what: "a" });
    expect(clock.pending).toBe(0);
    const late = requester.send({ path: "/a", what: "a" });
    await clock.advance(30_000);
    expect(await late).toMatchObject({ ok: false, failure: { kind: "timeout", message: "no answer in 30000 ms: https://api.test/v1/a" } });
    expect(clock.pending).toBe(0);
  });

  it("does not measure a step of the wall clock", async () => {
    const mono = fakeClock();
    for (const step of [-3_600_000, 3_600_000]) {
      const state = { wall: START };
      const answers: Step = async () => {
        state.wall += step;
        mono.block(12.4);
        return reply(200);
      };
      const { requester } = requesterWith([answers], {}, { now: () => state.wall, clock: mono });
      expect(await requester.send({ path: "/a", what: "a" }), String(step)).toMatchObject({ ok: true, latency: 12 });
    }
  });

  it("gives no negative latency with the wall clock only", async () => {
    const state = { wall: START };
    const back: Step = async () => ((state.wall -= 60_000), reply(200));
    expect(await requesterWith([back], {}, { now: () => state.wall }).requester.send({ path: "/a", what: "a" })).toMatchObject({ ok: true, latency: 0 });
  });
});

describe("the observer of the requests", () => {
  it("gets the end of each request, with its time and its wait", async () => {
    const ends: RequestEnd[] = [];
    const controller = new AbortController();
    const steps: Step[] = [
      async () => (clock.move(40), reply(200)),
      async () => (clock.move(70), reply(503, "", { "retry-after": "1800" })),
      (exchange, signal) => {
        const answer = hangs(exchange, signal);
        controller.abort(new Error("the caller stops"));
        return answer;
      },
    ];
    const { requester, clock } = requesterWith(steps, { minIntervalMs: 1000 }, { observer: { onRequest: (end) => void ends.push(end) } });
    const common = { source: "test-api", host: "api.test", optional: false };
    await requester.send({ path: "/a", what: "a" });
    await requester.send({ path: "/a", what: "a", optional: true });
    // The host rests, so nothing goes to the server.
    await requester.send({ path: "/a", what: "a" });
    await requester.send({ path: "a", what: "a" });
    clock.move(1_800_000);
    await expect(requester.send({ path: "/a", what: "a" }, controller.signal)).rejects.toThrow("the caller stops");
    expect(ends).toEqual([
      { ...common, kind: "ok", status: 200, sent: true, ms: 40, waitedMs: 0 },
      { ...common, kind: "server", status: 503, sent: true, ms: 70, waitedMs: 1000, optional: true },
      { ...common, kind: "server", sent: false, ms: 0, waitedMs: 0 },
      { ...common, kind: "refused", sent: false, ms: 0, waitedMs: 0 },
      { ...common, kind: "aborted", sent: true, ms: 0, waitedMs: 0 },
    ]);
  });

  it("does not fail a request for a fault of a function of the caller, and reports each function one time", async () => {
    const faults: RequestFault[] = [];
    const breaks = (text: string) => (): never => {
      throw new Error(text);
    };
    const { requester } = requesterWith([reply(200)], { limits: { limit: breaks("no limit"), note: breaks("no note") } }, { observer: { onRequest: breaks("no metric"), onFault: (fault) => void faults.push(fault) } });
    for (let round = 0; round < 3; round += 1) expect(await requester.send({ path: "/a", what: "a" })).toMatchObject({ ok: true });
    expect(faults.map(({ source, at, error }) => [source, at, (error as Error).message])).toEqual([
      ["test-api", "limit", "no limit"],
      ["test-api", "note", "no note"],
      ["test-api", "onRequest", "no metric"],
    ]);
    const silent = requesterWith([reply(200)], { limits: { limit: breaks("no limit"), note: breaks("no note") } }, { observer: { onFault: breaks("no report") } }).requester;
    expect(await silent.send({ path: "/a", what: "a" })).toMatchObject({ ok: true });
  });

  it.each([Number.NaN, 0, -5])("uses the hand limit when the measured limit is %d", async (limit) => {
    const faults: RequestFault[] = [];
    const { requester } = requesterWith([hangs], { timeoutMs: 20, limits: { limit: () => limit, note: () => undefined } }, { observer: { onFault: (fault) => void faults.push(fault) } });
    expect(await requester.send({ path: "/a", what: "a" })).toMatchObject({ failure: { kind: "timeout", message: "no answer in 20 ms: https://api.test/v1/a" } });
    expect(faults).toMatchObject([{ at: "limit", error: expect.any(RangeError) as RangeError }]);
  });
});
