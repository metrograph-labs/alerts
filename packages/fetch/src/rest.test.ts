import type { SourceId } from "@mark1russell7/alerts";
import type { Reply, Transport } from "polite-crawler/api";
import { HostScheduler, MAX_STOP_MS } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { errorCode, failureByCode } from "./codes.ts";
import { createRequester, type RequesterOptions } from "./request.ts";

const START = Date.parse("2026-11-15T00:00:00.000Z");
const HOUR = 3_600_000;
const LIMIT = 1000;

const reply = (status: number, headers: Record<string, string> = {}, body = ""): Reply => ({ status, statusText: "", headers, body });

/**
 * This function makes requesters on one scheduler. The clock moves only with a wait of the scheduler, so `slept` is the time
 * that the requests waited. The server gives the replies in turn, and then the last one again.
 */
const bench = (replies: readonly (Reply | (() => Promise<Reply>))[]) => {
  const state = { time: START, slept: 0, sent: 0 };
  const clock = {
    now: () => state.time,
    sleep: async (ms: number) => {
      state.time += ms;
      state.slept += ms;
    },
  };
  const scheduler = new HostScheduler(clock, 4);
  const transport: Transport = async () => {
    const next = replies[Math.min(state.sent++, replies.length - 1)] as Reply | (() => Promise<Reply>);
    return typeof next === "function" ? next() : next;
  };
  const requester = (options: Partial<RequesterOptions> = {}) =>
    createRequester({ source: "test-api" as SourceId, pace: { scheduler, now: clock.now }, transport, baseUrl: "https://api.test", headers: {}, minIntervalMs: 0, timeoutMs: LIMIT, ...options });
  return { state, scheduler, requester, advance: (ms: number) => void (state.time += ms) };
};

const ask = { path: "/", what: "the root" };

describe("a request of a host that rests", () => {
  it("gives the failure at once, with the time of the next try, after a 503", async () => {
    const { state, requester } = bench([reply(503, { "retry-after": "1800" })]);
    const api = requester();
    await api.get(ask);
    const second = await api.get(ask);
    expect(state).toMatchObject({ slept: 0, sent: 1 });
    expect(second).toEqual({
      ok: false,
      url: "https://api.test/",
      failure: { kind: "server", message: "not sent, api.test rests until 2026-11-15T00:30:00.000Z: 503", retryAfter: 1_800_000 },
      notSent: { nextTry: START + 1_800_000 },
    });
  });

  it.each([
    [401, {}, { kind: "auth" }, HOUR],
    [403, {}, { kind: "refused" }, HOUR],
    [429, { "retry-after": "7200" }, { kind: "rate-limited", retryAfter: 2 * HOUR - 300_000 }, 2 * HOUR],
  ])("gives the cause of the stop after a %i, also for a different source of the host", async (status, headers, cause, stop) => {
    const { state, requester, advance } = bench([reply(status, headers)]);
    await requester().get(ask);
    advance(300_000);
    const later = await requester({ source: "other-api" as SourceId }).get(ask);
    expect(later).toMatchObject({ ok: false, failure: cause, notSent: { nextTry: START + stop } });
    expect(!later.ok && later.failure.message).toContain(new Date(START + stop).toISOString());
    expect(!later.ok && later.failure.message).toContain(String(status));
    expect(state).toMatchObject({ slept: 0, sent: 1 });
  });

  it("keeps the cause that the source reads from the answer", async () => {
    const { requester } = bench([reply(403, {}, '{"error":{"code":"API_KEY_INVALID"}}')]);
    const api = requester({ refine: failureByCode({ codesOf: errorCode, rules: [{ codes: ["API_KEY_INVALID"], kind: "auth" }] }) });
    expect(await api.get(ask)).toMatchObject({ failure: { kind: "auth" } });
    expect(await api.get(ask)).toMatchObject({ failure: { kind: "auth" }, notSent: {} });
  });

  it("keeps a fault of the network and the end of the time limit as the cause of a backoff", async () => {
    const resets = async (): Promise<Reply> => {
      throw new Error("connection reset");
    };
    const { state, requester } = bench([resets]);
    await requester().get(ask);
    expect(await requester().get(ask)).toMatchObject({ failure: { kind: "network", message: expect.stringContaining("connection reset") as string }, notSent: {} });
    expect(state).toMatchObject({ slept: 0, sent: 1 });

    const silent: Transport = (_exchange, signal) => new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason as Error), { once: true }));
    const slow = bench([]).requester({ transport: silent, timeoutMs: 20 });
    await slow.get(ask);
    expect(await slow.get(ask)).toMatchObject({ failure: { kind: "timeout", message: expect.stringContaining("no answer in 20 ms") as string }, notSent: {} });
  });

  it("gives the failure to each request that waits behind the one that failed", async () => {
    const { state, requester } = bench([reply(503, { "retry-after": "1800" })]);
    const results = await Promise.all([requester(), requester(), requester()].map((api) => api.get(ask)));
    expect(results.map((result) => (result.ok ? "ok" : result.failure.kind))).toEqual(["server", "server", "server"]);
    expect(results.map((result) => !result.ok && result.notSent !== undefined)).toEqual([false, true, true]);
    expect(state).toMatchObject({ slept: 0, sent: 1 });
  });

  it("asks again at the end of the rest, and then the host has no cause", async () => {
    const { state, requester, advance } = bench([reply(503, { "retry-after": "1800" }), reply(200)]);
    const api = requester();
    await api.get(ask);
    advance(1_800_000);
    expect((await api.get(ask)).ok).toBe(true);
    expect((await api.get(ask)).ok).toBe(true);
    expect(state).toMatchObject({ slept: 0, sent: 3 });
  });

  it("waits for a rest that is not longer than its limit, and for the pace of the source", async () => {
    const short = bench([reply(503, { "retry-after": "1" }), reply(200)]);
    const api = short.requester();
    await api.get(ask);
    expect((await api.get(ask)).ok).toBe(true);
    expect(short.state).toMatchObject({ slept: LIMIT, sent: 2 });

    const slow = bench([reply(200), reply(404), reply(200)]);
    const paced = slow.requester({ minIntervalMs: 60_000 });
    // A request with a shorter pace waits for the pace of the other one too. The pace is no fault, and a 404 is none.
    expect((await paced.get(ask)).ok).toBe(true);
    expect(await slow.requester().get(ask)).toMatchObject({ failure: { kind: "refused" } });
    expect((await paced.get(ask)).ok).toBe(true);
    expect(slow.state).toMatchObject({ slept: 60_000, sent: 3 });
  });

  it("gives the reason of a stop that a different user of the scheduler made", async () => {
    for (const [reason, kind] of [["blocked", "refused"], ["asked to wait 7200 s", "rate-limited"], ["5 failures in a row", "network"]] as const) {
      const { state, scheduler, requester } = bench([reply(200)]);
      scheduler.stop("api.test", reason);
      expect(await requester().get(ask)).toMatchObject({ ok: false, failure: { kind, message: expect.stringContaining(reason) as string }, notSent: { nextTry: START + MAX_STOP_MS } });
      expect(state).toMatchObject({ slept: 0, sent: 0 });
    }
  });

  it("does not wait longer than its limit for a different user of the scheduler, and the late turn sends nothing", async () => {
    const { state, scheduler, requester } = bench([reply(200)]);
    let free = (): void => undefined;
    const other = scheduler.run("api.test", () => new Promise<{ value: undefined; delayMs: number }>((resolve) => (free = () => resolve({ value: undefined, delayMs: 0 }))));
    const api = requester({ timeoutMs: 20 });
    expect(await api.get(ask)).toEqual({ ok: false, url: "https://api.test/", failure: { kind: "timeout", message: "not sent, api.test was not free in 20 ms" }, notSent: {} });
    free();
    await other;
    expect((await api.get(ask)).ok).toBe(true);
    expect(state.sent).toBe(1);
  });

  it("ends the wait at the abort of the caller, and lets the next request go", async () => {
    let free = (): void => undefined;
    const { state, requester } = bench([() => new Promise<Reply>((resolve) => (free = () => resolve(reply(200)))), reply(200)]);
    const api = requester({ timeoutMs: 60_000 });
    const first = api.get(ask);
    const controller = new AbortController();
    const second = api.get(ask, controller.signal);
    const third = api.get(ask);
    controller.abort(new Error("the caller stops"));
    await expect(second).rejects.toThrow("the caller stops");
    free();
    expect((await first).ok).toBe(true);
    expect((await third).ok).toBe(true);
    expect(state.sent).toBe(2);
  });
});
