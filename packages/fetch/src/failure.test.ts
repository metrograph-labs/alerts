import { outcomeResult, type Answer, type Outcome, type Transport } from "polite-crawler/api";
import type { SourceId } from "@mark1russell7/alerts";
import { HostScheduler, MAX_STOP_MS } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { failureOf, MAX_DETAIL, passesWithTime, problemDetail } from "./failure.ts";
import { createRequester, type Requested } from "./request.ts";

const answer = (status: number, statusText: string, outcome: Outcome, retryAfterMs?: number, body = ""): Answer => ({
  reply: { status, statusText, headers: {}, body },
  classified: { outcome, retryAfterMs, note: undefined },
});

const NOW = Date.parse("2026-11-15T00:00:00.000Z");

/** This function gives the result of a request to a server that answers with one status and these headers. */
const answered = async (status: number, headers: Record<string, string> = {}): Promise<Extract<Requested, { ok: false }>> => {
  const clock = { now: () => NOW, sleep: async () => undefined };
  const transport: Transport = async () => ({ status, statusText: "", headers, body: "" });
  const requester = createRequester({ source: "test-api" as SourceId, pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport, baseUrl: "https://api.test", headers: {} });
  const result = await requester.send({ path: "/", what: "the root" });
  if (result.ok) throw new Error(`the status ${String(status)} is a success`);
  return result;
};

describe("the answers that pass with time", () => {
  it("agree with the rule of polite-crawler for each status from 400 to 599", async () => {
    const different: number[] = [];
    for (let status = 400; status <= 599; status += 1) {
      const result = await answered(status);
      const given = result.answer as Answer;
      const rule = outcomeResult({ outcome: given.classified.outcome, status });
      const passes = rule === "wait" || rule === "failure";
      const { kind } = result.failure;
      expect(["server", "rate-limited"].includes(kind), `the kind ${kind} of ${String(status)}`).toBe(passesWithTime(given));
      expect(kind === "rate-limited", String(status)).toBe(status === 429);
      if (passes !== passesWithTime(given)) different.push(status);
    }
    // The one exception, by its name: polite-crawler counts a 425 (too early) as an error of the client.
    expect(different.filter((status) => status !== 425)).toEqual([]);
  });

  it.each([[408], [425], [500], [503], [599]])("gives `server` for a %i, with the wait that the server asked for", async (status) => {
    expect((await answered(status, { "retry-after": "60" })).failure).toEqual({ kind: "server", message: String(status), retryAfter: 60_000 });
  });
});

describe("the wait that a server asks for", () => {
  it.each([
    ["the year 9999", "Fri, 31 Dec 9999 23:59:59 GMT"],
    ["400 digits", "9".repeat(400)],
  ])("is at most the longest stop of a host, for %s", async (_name, value) => {
    for (const status of [429, 503]) {
      const { failure } = await answered(status, { "retry-after": value });
      expect(failure).toMatchObject({ retryAfter: MAX_STOP_MS });
    }
  });
});

describe("failureOf", () => {
  it.each([
    [answer(429, "Too Many Requests", "rate-limited", 30_000), { kind: "rate-limited", message: "429 Too Many Requests", retryAfter: 30_000 }],
    [answer(429, "Too Many Requests", "rate-limited"), { kind: "rate-limited", message: "429 Too Many Requests" }],
    [answer(503, "Service Unavailable", "unavailable", 5000), { kind: "server", message: "503 Service Unavailable", retryAfter: 5000 }],
    [answer(500, "Internal Server Error", "error"), { kind: "server", message: "500 Internal Server Error" }],
    [answer(401, "Unauthorized", "blocked"), { kind: "auth", message: "401 Unauthorized" }],
    [answer(403, "Forbidden", "blocked"), { kind: "refused", message: "403 Forbidden" }],
    [answer(400, "Bad Request", "error"), { kind: "refused", message: "400 Bad Request" }],
    [answer(404, "Not Found", "not-found"), { kind: "refused", message: "404 Not Found (not-found)" }],
    [answer(304, "Not Modified", "not-modified"), { kind: "refused", message: "304 Not Modified (not-modified)" }],
    [answer(200, "OK", "challenge"), { kind: "refused", message: "200 OK (challenge)" }],
  ])("maps %j", (given, failure) => {
    expect(failureOf(given)).toEqual(failure);
  });

  it("gives the status code alone when the status text is empty", () => {
    expect(failureOf(answer(502, "", "unavailable"))).toEqual({ kind: "server", message: "502" });
  });

  it("adds the problem text that the reader finds", () => {
    const body = JSON.stringify({ title: "Bad Request", detail: 'Parameter "area" is invalid' });
    expect(failureOf(answer(400, "Error", "error", undefined, body), problemDetail)).toEqual({ kind: "refused", message: '400 Error: Parameter "area" is invalid' });
    expect(failureOf(answer(400, "Error", "error", undefined, "<html>no</html>"), problemDetail)).toEqual({ kind: "refused", message: "400 Error" });
  });

  it("removes the control characters of the problem text, and cuts a long text", () => {
    const evil = failureOf(answer(400, "Error", "error"), () => "line one\nline two\u0007");
    expect(evil).toEqual({ kind: "refused", message: "400 Error: line one line two" });
    const long = failureOf(answer(400, "Error", "error"), () => "x".repeat(MAX_DETAIL * 2));
    expect(long.message).toBe(`400 Error: ${"x".repeat(MAX_DETAIL)}`);
    expect(failureOf(answer(400, "Error", "error"), () => " \n ")).toEqual({ kind: "refused", message: "400 Error" });
  });

  it("removes the format characters and the separators of lines, and does not divide a character at the cut", () => {
    expect(failureOf(answer(400, "Error", "error"), () => "a\u202eb\u2028c\u2029d\u200be").message).toBe("400 Error: a b c d e");
    const long = failureOf(answer(400, "Error", "error"), () => `${"x".repeat(MAX_DETAIL - 1)}\u{1f6a8} and more`);
    expect(long.message).toBe(`400 Error: ${"x".repeat(MAX_DETAIL - 1)}`);
  });

  it("gives the new address of a redirect, clean and cut", () => {
    const moved = (location?: string): Answer => ({ reply: { status: 301, statusText: "Moved", headers: location === undefined ? {} : { location }, body: "" }, classified: { outcome: "redirect", retryAfterMs: undefined, note: undefined } });
    expect(failureOf(moved("https://new.test/feed\n")).message).toBe("301 Moved (redirect to https://new.test/feed)");
    expect(failureOf(moved(`/${"a".repeat(MAX_DETAIL * 2)}`)).message).toBe(`301 Moved (redirect to /${"a".repeat(MAX_DETAIL - 1)})`);
    expect(failureOf(moved("/?key=abc"), undefined, (text) => text.replace("abc", "***")).message).toBe("301 Moved (redirect to /?key=***)");
    expect(failureOf(moved()).message).toBe("301 Moved (redirect)");
    expect(failureOf({ ...moved("/b"), classified: { outcome: "not-found", retryAfterMs: undefined, note: undefined } }).message).toBe("301 Moved (not-found)");
  });

  it("gives the status line when the reader throws", () => {
    const throws = (): string => {
      throw new Error("no");
    };
    expect(failureOf(answer(500, "Internal Server Error", "error"), throws)).toEqual({ kind: "server", message: "500 Internal Server Error" });
  });
});

describe("problemDetail", () => {
  it("reads the text detail of a problem document", () => {
    expect(problemDetail(JSON.stringify({ type: "about:blank", detail: "the detail" }))).toBe("the detail");
  });

  it.each(["", "{", "[]", "null", '"text"', JSON.stringify({ title: "no detail" }), JSON.stringify({ detail: 42 })])("gives no text for %j", (body) => {
    expect(problemDetail(body)).toBeUndefined();
  });
});
