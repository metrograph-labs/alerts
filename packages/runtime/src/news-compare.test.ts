import { BASE_LINE_RUNG, LABELLED_ITEMS, LABELLED_TIME, type ReaderScore } from "@mark1russell7/alerts-news-reader";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { describe, expect, it } from "vitest";
import { MODEL_TOKENS_METRIC, NEWS_MODEL_KEYS } from "./news-ask.ts";
import { compareNewsModels, NEWS_COMPARE_COST_ATTRIBUTE, NEWS_COMPARE_KEY, NEWS_COMPARE_OUTCOME_ATTRIBUTE, newsCompareVerdict, newsComparisonLines } from "./news-compare.ts";
import { CALL_DURATION_METRIC } from "./procedure-signals.ts";
import { startTelemetry } from "./telemetry.ts";

// Each server of these tests is a fake. No request leaves the process, and each id and each token is made up.
const KEYS: Readonly<Record<string, string>> = { [NEWS_MODEL_KEYS.federationRuleId]: "secret-rule", [NEWS_MODEL_KEYS.organizationId]: "secret-org" };
const secret = (name: string): string | undefined => KEYS[name];
const now = (): number => LABELLED_TIME;
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** This function gives a host whose models know the label of each item. `broken` tells which models fail. */
function host(broken: (model: string) => boolean = () => false) {
  const models: string[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "metadata.google.internal") return new Response("header.identity.signature");
    if (pathname === "/v1/oauth/token") return json(200, { access_token: "secret-access", token_type: "Bearer", expires_in: 600 });
    const body = String(init.body);
    const { model } = JSON.parse(body) as { model: string };
    models.push(model);
    if (broken(model)) return json(500, { type: "error", error: { type: "api_error", message: "Fault" } });
    const kind = LABELLED_ITEMS.find((one) => body.includes(JSON.stringify(one.item.title).slice(1, -1)))?.kind ?? null;
    const answer = { kind: kind ?? "met.flood", place: "", probability: kind === null ? 0.02 : 0.95, reason: "test" };
    return json(200, { id: "msg-1", type: "message", role: "assistant", model, content: [{ type: "text", text: JSON.stringify(answer) }], stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 60 } });
  };
  return { fetch, models };
}

const score = (more: Partial<ReaderScore>): ReaderScore => ({ name: "one", n: 40, hits: 36, rate: 0.9, low: 0.77, high: 0.96, cost: 1, unread: 0, causes: {}, ...more });

describe("the paid comparison of the news reader", () => {
  it("asks the real port for each reader and gives a record with the verdict", async () => {
    const { fetch, models } = host();
    const compared = await compareNewsModels({ secret, fetch, now, cap: 10 });
    if (compared.tag === "err") throw new Error(compared.error);
    const { value } = compared;
    expect(value).toMatchObject({ format: "news-compare/1", at: new Date(LABELLED_TIME).toISOString(), cap: 10, verdict: "worth", ladder: { name: "ladder", unread: 0 }, base: { name: BASE_LINE_RUNG.name, unread: 0, hits: LABELLED_ITEMS.length } });
    expect(models.filter((model) => model === BASE_LINE_RUNG.model)).toHaveLength(LABELLED_ITEMS.length);
    expect(models.length).toBeGreaterThan(LABELLED_ITEMS.length);
    expect(newsComparisonLines(value)).toHaveLength(3);
  });

  it("gives no verdict when a model fails, although the items with no event then look right", async () => {
    const compared = await compareNewsModels({ secret, fetch: host(() => true).fetch, now, cap: 10 });
    if (compared.tag === "err") throw new Error(compared.error);
    expect(compared.value.verdict).toBe("unread");
    expect(compared.value.base.hits).toBeGreaterThan(0);
    expect(compared.value.base.unread).toBe(LABELLED_ITEMS.length);
    // The record names the cause also with no export of the signals.
    expect(compared.value.failures).toEqual({ API_ERROR: compared.value.base.unread + compared.value.ladder.unread });
    expect(newsComparisonLines(compared.value).join(" ")).toContain("Failed calls, API_ERROR");
  });

  it("stops at the cap, and a stop gives no verdict", async () => {
    const { fetch, models } = host();
    const compared = await compareNewsModels({ secret, fetch, now, cap: 0.2 });
    if (compared.tag === "err") throw new Error(compared.error);
    expect(compared.value.verdict).toBe("unread");
    expect(compared.value.ladder.cost + compared.value.base.cost).toBeLessThanOrEqual(0.2);
    const asked = models.filter((model) => model === BASE_LINE_RUNG.model).length;
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThan(LABELLED_ITEMS.length);
  });

  it("has one cap when the month ends in the run", async () => {
    let time = Date.UTC(2026, 11, 31, 23, 59);
    // Each look at the clock is one month later. A count for each month then starts again at each read.
    const later = (): number => (time += 31 * 86_400_000);
    const compared = await compareNewsModels({ secret, fetch: host().fetch, now: later, cap: 0.2 });
    if (compared.tag === "err") throw new Error(compared.error);
    expect(compared.value.ladder.cost + compared.value.base.cost).toBeLessThanOrEqual(0.2);
    expect(compared.value.base.causes.capped).toBeGreaterThan(0);
    expect(compared.value.base.cost).toBeGreaterThan(0);
  });

  it.each([
    ["a cap of 0", secret, 0],
    ["a cap that is no number", secret, Number.NaN],
    ["no rule", () => undefined, 1],
    ["a rule with no organization", (name: string) => (name === NEWS_MODEL_KEYS.federationRuleId ? "secret-rule" : undefined), 1],
  ] as const)("sends no request with %s", async (_name, keys, cap) => {
    const refused = await compareNewsModels({ secret: keys, cap, now, fetch: () => Promise.reject(new Error("The test sent a request.")) });
    expect(refused.tag).toBe("err");
    expect(JSON.stringify(refused)).not.toContain("secret-rule");
  });

  it("calls a ladder worth its cost only when it costs less and its hit rate is not clearly lower", () => {
    const base = score({});
    expect(newsCompareVerdict(score({ cost: 0.1 }), base)).toBe("worth");
    expect(newsCompareVerdict(score({ cost: 1 }), base)).toBe("not-worth");
    expect(newsCompareVerdict(score({ cost: 0.1, low: 0.5, high: 0.76 }), base)).toBe("not-worth");
    expect(newsCompareVerdict(score({ cost: 0.1 }), score({ unread: 1 }))).toBe("unread");
  });
});

describe("the signals of the comparison", () => {
  it("gives one span over the spans of the models, one log record and the histograms, with no id and no text of an item", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const records = new InMemoryLogRecordExporter();
    const context = startTelemetry({
      version: "0.0.0-test",
      copy: "copy-a",
      spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
      loggerProvider: (resource) => new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: records })] }),
      env: {},
    });
    const reader = new PullMetricReader();
    const meter = new MeterProvider({ readers: [reader] }).getMeter("test");
    const items = LABELLED_ITEMS.slice(0, 2);
    try {
      const compared = await compareNewsModels({ secret, fetch: host().fetch, now, cap: 10, items, meter });
      if (compared.tag === "err") throw new Error(compared.error);
      await compareNewsModels({ secret, fetch: host().fetch, now, cap: 0, items, meter });
      const spans = await capture.spans();
      const [paid, refused] = spans.filter((span) => span.name === NEWS_COMPARE_KEY);
      expect(paid!.attributes).toEqual({ "rpc.method": NEWS_COMPARE_KEY, [NEWS_COMPARE_OUTCOME_ATTRIBUTE]: compared.value.verdict, [NEWS_COMPARE_COST_ATTRIBUTE]: compared.value.ladder.cost + compared.value.base.cost });
      expect(refused!.attributes).toEqual({ "rpc.method": NEWS_COMPARE_KEY, [NEWS_COMPARE_OUTCOME_ATTRIBUTE]: "refused" });
      const chats = spans.filter((span) => span.name.startsWith("chat "));
      expect(chats.length).toBeGreaterThanOrEqual(items.length);
      expect(new Set(chats.map((span) => span.spanContext().traceId))).toEqual(new Set([paid!.spanContext().traceId]));
      const logged = records.getFinishedLogRecords().filter((record) => record.eventName === NEWS_COMPARE_KEY);
      expect(logged.map((record) => [record.severityText, record.spanContext?.spanId])).toEqual([
        ["INFO", paid!.spanContext().spanId],
        ["WARN", refused!.spanContext().spanId],
      ]);
      const readings = JSON.stringify((await collectReadings(reader, LABELLED_TIME)).readings);
      for (const part of [CALL_DURATION_METRIC, MODEL_TOKENS_METRIC, NEWS_COMPARE_KEY]) expect(readings).toContain(part);
      const signals = readings + JSON.stringify([spans.map((span) => [span.name, span.attributes, span.events]), logged.map((record) => [record.body, record.attributes])]);
      for (const hidden of ["secret-", ...items.map((one) => one.item.title)]) expect(signals).not.toContain(hidden);
    } finally {
      await context.shutdown();
    }
  });
});
