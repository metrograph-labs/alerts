import { answerSchema, buildPrompt, INPUT_OVERHEAD_TOKENS, worstInputTokens, type AskRequest } from "@mark1russell7/alerts-news-reader";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { askFailure, MODEL_DURATION_METRIC, MODEL_TOKENS_METRIC, NEWS_MODEL_KEYS, newsModelAsk, newsModelRule, tracedAsk } from "./news-ask.ts";
import { startTelemetry } from "./telemetry.ts";

// Each server of these tests is a fake. No request leaves the process, and each id and each token is made up.
const RULE = { federationRuleId: "rule-test", organizationId: "org-test", serviceAccountId: "account-test", workspaceId: undefined };
const IDENTITY = "header.identity-of-the-host.signature";
const ACCESS = "access-token-of-the-test";
const ANSWER = { kind: "met.flood.flash", place: "a river valley town", probability: 0.9, reason: "roads closed by water" };
const KINDS = ["met.flood.flash", "none"];
const ITEM = { id: "news-1", title: "Flash flood closes roads", text: "Water is over the road.", url: "https://example.com/news-1", published: 0, feed: "test" };
const PROMPT = buildPrompt(ITEM, KINDS);
const REQUEST: AskRequest = { model: "claude-haiku-5-5", effort: "low", system: PROMPT.system, user: PROMPT.user, schema: answerSchema(KINDS), maxTokens: 1024 };

interface Call {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const message = (value: unknown, more: object = {}): Response =>
  json(200, {
    id: "msg-1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: [{ type: "text", text: JSON.stringify(value) }],
    stop_reason: "end_turn",
    usage: { input_tokens: 700, output_tokens: 60, cache_read_input_tokens: 20, cache_creation_input_tokens: 3 },
    ...more,
  });

/** This function gives a fake host: the metadata server, the token exchange and the models, with the answers of the models in order. */
function fakeHost(answers: (() => Response | Promise<Response>)[], lifeSeconds = 600) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    calls.push({ url, headers: new Headers(init.headers), body: typeof init.body === "string" ? init.body : "" });
    const { hostname, pathname } = new URL(url);
    if (hostname === "metadata.google.internal") return new Response(IDENTITY);
    if (pathname === "/v1/oauth/token") return json(200, { access_token: ACCESS, token_type: "Bearer", expires_in: lifeSeconds });
    init.signal?.throwIfAborted();
    const answer = answers.shift();
    if (answer === undefined) throw new Error("The test has no answer for this request.");
    return answer();
  };
  return { fetch, calls, paths: () => calls.map(({ url }) => new URL(url).pathname.split("/").slice(-2).join("/")) };
}

const [IDENTITY_PATH, TOKEN_PATH, MODEL_PATH] = ["default/identity", "oauth/token", "v1/messages"];

describe("the rule of the language models of the news reader", () => {
  const secret = (keys: Readonly<Record<string, string>>) => (name: string) => keys[name];

  it("comes from the keys of the copy, and a rule with no organization is a problem with no value", () => {
    expect(newsModelRule(secret({}))).toEqual({ tag: "ok", value: undefined });
    expect(newsModelRule(secret({ [NEWS_MODEL_KEYS.federationRuleId]: " ", [NEWS_MODEL_KEYS.organizationId]: "org-test" }))).toEqual({ tag: "ok", value: undefined });
    const keys = { [NEWS_MODEL_KEYS.federationRuleId]: "rule-test", [NEWS_MODEL_KEYS.organizationId]: "org-test", [NEWS_MODEL_KEYS.serviceAccountId]: "account-test" };
    expect(newsModelRule(secret(keys))).toEqual({ tag: "ok", value: RULE });
    const half = newsModelRule(secret({ [NEWS_MODEL_KEYS.federationRuleId]: "rule-test" }));
    expect(half).toEqual({ tag: "err", error: [expect.stringContaining("ANTHROPIC_ORGANIZATION_ID")] });
    expect(JSON.stringify(half)).not.toContain("rule-test");
  });
});

describe("the port of the language models", () => {
  it("sends no request before the first call, and proves the host with one exchange for many calls", async () => {
    const host = fakeHost([() => message(ANSWER), () => message(ANSWER)]);
    const ask = newsModelAsk(RULE, { fetch: host.fetch });
    expect(host.calls).toEqual([]);
    // The usage is the sum of each input count, thus the cap does not lose a token.
    expect(await ask(REQUEST)).toEqual({ answer: ANSWER, usage: { inputTokens: 723, outputTokens: 60 } });
    await ask(REQUEST);
    expect(host.paths()).toEqual([IDENTITY_PATH, TOKEN_PATH, MODEL_PATH, MODEL_PATH]);
    const exchange = JSON.parse(host.calls[1]!.body) as Record<string, unknown>;
    expect(exchange).toMatchObject({ assertion: IDENTITY, federation_rule_id: "rule-test", organization_id: "org-test", service_account_id: "account-test" });
    const sent = host.calls[2]!;
    expect(sent.headers.get("authorization")).toBe(`Bearer ${ACCESS}`);
    expect(sent.headers.get("x-api-key")).toBeNull();
    const body = JSON.parse(sent.body) as { model: string; max_tokens: number; output_config: { effort: string }; system: string };
    expect(body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 1024, output_config: { effort: "low" } });
    // The text that the port adds to the system text is in the overhead of the worst cost of the ladder.
    expect(Buffer.byteLength(body.system) - Buffer.byteLength(REQUEST.system)).toBeLessThan(INPUT_OVERHEAD_TOKENS);
    expect(worstInputTokens(REQUEST)).toBeGreaterThan(Buffer.byteLength(body.system) + Buffer.byteLength(REQUEST.user));
  });

  it("gets a new access token after the end of the old one", async () => {
    let time = 1_000_000;
    const host = fakeHost([() => message(ANSWER), () => message(ANSWER)]);
    const ask = newsModelAsk(RULE, { fetch: host.fetch, now: () => time });
    await ask(REQUEST);
    time += 600_000;
    await ask(REQUEST);
    expect(host.paths()).toEqual([IDENTITY_PATH, TOKEN_PATH, MODEL_PATH, IDENTITY_PATH, TOKEN_PATH, MODEL_PATH]);
  });

  // The ladder holds the worst cost of one request. A second request, or a request to a different model, costs more than the hold.
  it.each([
    ["an overload", () => json(529, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }), "API_ERROR"],
    ["a fault of the server", () => json(500, { type: "error", error: { type: "api_error", message: "Fault" } }), "API_ERROR"],
    ["a lost connection", () => Promise.reject(new TypeError("fetch failed")), "CONNECTION"],
    ["an answer that the schema refuses", () => message({ probability: "high" }), "INVALID_OUTPUT"],
    ["a refusal of the model", () => message(ANSWER, { content: [], stop_reason: "refusal" }), "REFUSAL"],
    ["an answer that stops at the token limit", () => message(ANSWER, { stop_reason: "max_tokens" }), "MAX_TOKENS"],
  ] as const)("makes one request only after %s, and the error holds no token", async (_name, answer, code) => {
    const host = fakeHost([answer, () => message(ANSWER), () => message(ANSWER), () => message(ANSWER)]);
    const error = await newsModelAsk(RULE, { fetch: host.fetch })(REQUEST).catch((thrown: unknown) => thrown);
    expect(askFailure(error)).toBe(code);
    expect(host.paths().filter((path) => path === MODEL_PATH)).toHaveLength(1);
    for (const secret of [ACCESS, IDENTITY]) expect(String(error)).not.toContain(secret);
  });

  it("stops a call at the abort of the caller", async () => {
    const host = fakeHost([() => message(ANSWER)]);
    const stop = new AbortController();
    stop.abort();
    await expect(newsModelAsk(RULE, { fetch: host.fetch })(REQUEST, stop.signal)).rejects.toThrow();
    expect(host.paths()).not.toContain(MODEL_PATH);
  });

  it("stops a call at its time limit", async () => {
    const host = fakeHost([]);
    const slow = (url: string, init: RequestInit): Promise<Response> =>
      url.endsWith("/v1/messages") ? new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error))) : host.fetch(url, init);
    const error = await newsModelAsk(RULE, { fetch: slow, timeoutMs: 20 })(REQUEST).catch((thrown: unknown) => thrown);
    expect(askFailure(error)).toBe("TIMEOUT");
  });
});

describe("the signals of the language models", () => {
  it("gives each call a client span, its time, its tokens and its failure, and no text", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const context = startTelemetry({ version: "0.0.0-test", copy: "copy-a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    const reader = new PullMetricReader();
    const meter = new MeterProvider({ readers: [reader] }).getMeter("test");
    const host = fakeHost([() => message(ANSWER), () => json(500, { type: "error", error: { type: "api_error", message: "Fault near Flash flood" } })]);
    try {
      const ask = tracedAsk(newsModelAsk(RULE, { fetch: host.fetch }), { meter });
      expect((await ask(REQUEST)).answer).toEqual(ANSWER);
      await expect(ask(REQUEST)).rejects.toThrow("Fault");
      const spans = (await capture.spans()).filter((span) => span.name === "chat claude-haiku-5-5");
      expect(spans.map((span) => [span.kind, span.attributes["gen_ai.usage.input_tokens"], span.attributes["gen_ai.usage.output_tokens"], span.attributes["error.type"], span.status.code])).toEqual([
        [SpanKind.CLIENT, 723, 60, undefined, SpanStatusCode.UNSET],
        [SpanKind.CLIENT, undefined, undefined, "API_ERROR", SpanStatusCode.ERROR],
      ]);
      const { readings } = await collectReadings(reader, Date.UTC(2026, 11, 1));
      const signals = JSON.stringify([readings, spans.map((span) => [span.name, span.attributes, span.events, span.status])]);
      for (const part of [MODEL_DURATION_METRIC, MODEL_TOKENS_METRIC, 'type=\\"input', 'type=\\"output', "API_ERROR"]) expect(signals).toContain(part);
      for (const part of ["Flash flood", "river", ACCESS, IDENTITY]) expect(signals).not.toContain(part);
    } finally {
      await context.shutdown();
    }
  });
});
