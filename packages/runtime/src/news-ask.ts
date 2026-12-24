/**
 * This module holds the port of the language models of the news reader (AL-34). The models are the models of the Anthropic API.
 *
 * - The port has no API key. The host proves its identity with the token of its own cloud, and the API gives an access token with
 *   a short life (`@procedures/llm/federation`). The file `secrets.env` holds the ids of the federation rule. No id is a secret.
 * - One call of the port is one request at most. The ladder holds the worst cost of one request against the cap before the call.
 *   Thus the port does not ask a second time, and it does not ask a different model.
 * - The package of the models loads at the first call. A copy with no cap of the news reader does not load it.
 * - Each call has a client span and two measures, with the names of the semantic conventions of generative AI.
 *   No signal holds a text of the news, of the prompt or of the answer.
 */
import type { SecretLookup } from "@mark1russell7/alerts";
import type { Ask, AskRequest, AskResponse, Usage } from "@mark1russell7/alerts-news-reader";
import { err, ok, type Result } from "@mark1russell7/optional";
import { metrics, SpanKind, SpanStatusCode, trace, type Attributes, type Meter, type Tracer } from "@opentelemetry/api";
import { UNLIMITED_CAPABILITY } from "@procedures/client";
import type { FetchFunction } from "@procedures/llm";
import type { FederationRule } from "@procedures/llm/federation";
import { SERVICE_NAME } from "./telemetry.ts";

/** The names of the ids of the federation rule in `secrets.env`. They are the standard variables of the Anthropic API. */
export const NEWS_MODEL_KEYS = {
  federationRuleId: "ANTHROPIC_FEDERATION_RULE_ID",
  organizationId: "ANTHROPIC_ORGANIZATION_ID",
  serviceAccountId: "ANTHROPIC_SERVICE_ACCOUNT_ID",
  workspaceId: "ANTHROPIC_WORKSPACE_ID",
} as const;

/** The histogram of the time of each call of a model, in seconds. Its count is the rate, and `error.type` gives the errors. */
export const MODEL_DURATION_METRIC = "gen_ai.client.operation.duration";

/** The histogram of the tokens of each call of a model. The attribute `gen_ai.token.type` tells input from output. */
export const MODEL_TOKENS_METRIC = "gen_ai.client.token.usage";

/** The time limit of one call of a model. It is below the time limit of a fetch of the news source. */
export const NEWS_ASK_LIMIT_MS = 30_000;

/**
 * This function gives the federation rule of the language models from the keys of the copy.
 *
 * - With no rule id, it gives `undefined`. The copy then has no language model.
 * - A rule id with no organization is an error, because each exchange of a token then fails.
 */
export function newsModelRule(secret: SecretLookup): Result<FederationRule | undefined, readonly string[]> {
  const read = (field: keyof FederationRule): string | undefined => secret(NEWS_MODEL_KEYS[field])?.trim() || undefined;
  const federationRuleId = read("federationRuleId");
  if (federationRuleId === undefined) return ok(undefined);
  const organizationId = read("organizationId");
  if (organizationId === undefined) return err([`The secret store has ${NEWS_MODEL_KEYS.federationRuleId} and no value for ${NEWS_MODEL_KEYS.organizationId}. The language models of the news reader need the two ids.`]);
  return ok({ federationRuleId, organizationId, serviceAccountId: read("serviceAccountId"), workspaceId: read("workspaceId") });
}

/** The options of `newsModelAsk`. */
export interface NewsModelOptions {
  /** The fetch of the metadata server, of the token exchange and of the models. */
  readonly fetch: FetchFunction;
  /** The time of the end of an access token, in milliseconds since the epoch. The default is the clock of the computer. */
  readonly now?: () => number;
  /** The time limit of one call. The default is `NEWS_ASK_LIMIT_MS`. */
  readonly timeoutMs?: number;
}

/** This function gives the port of the language models for a federation rule. It sends no request before the first call. */
export function newsModelAsk(rule: FederationRule, options: NewsModelOptions): Ask {
  const { fetch, now, timeoutMs = NEWS_ASK_LIMIT_MS } = options;
  const open = async (): Promise<Ask> => {
    const [{ DEFAULT_LLM_SETTINGS, llmStructured }, { federatedCredential, googleIdentityToken }] = await Promise.all([import("@procedures/llm"), import("@procedures/llm/federation")]);
    // The credential keeps its access token between the calls, thus it is made one time.
    const credential = federatedCredential({ ...rule, identityToken: googleIdentityToken({ fetch }), fetch, ...(now === undefined ? {} : { now }) });
    const settings = { ...DEFAULT_LLM_SETTINGS, credential, env: () => ({}), fetch, fallback: false, retries: 0 };
    return async ({ user, effort, schema, ...request }, signal) => {
      const input = { ...request, prompt: user, ...(effort === undefined ? {} : { effort }), schema: { ...schema }, constrained: true, retries: 0, requestRetries: 0, timeoutMs };
      const { value, usage } = await llmStructured(input, signal === undefined ? undefined : { signal, capability: UNLIMITED_CAPABILITY }, settings);
      // The API counts the cached tokens apart. The port asks for no cache, but the sum loses no token if the API gives a count.
      return { answer: value, usage: { inputTokens: usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens, outputTokens: usage.outputTokens } };
    };
  };
  let opened: Promise<Ask> | undefined;
  return async (request, signal) => (await (opened ??= open()))(request, signal);
}

/** The options of `tracedAsk`. */
export interface AskTelemetryOptions {
  /** The meter of the measures. The default is the meter of the global provider at the call of `tracedAsk`. */
  readonly meter?: Meter;
  /** The tracer of the span of each call. The default is the tracer `alerts-runtime` of the global tracer provider. */
  readonly tracer?: Tracer;
}

/** This function gives the kind of a failure for the signals: the code of the error, or its name. It gives no message. */
export function askFailure(error: unknown): string {
  if (!(error instanceof Error)) return "_OTHER";
  return "code" in error && typeof error.code === "string" && /^[A-Z][A-Z0-9_]*$/.test(error.code) ? error.code : error.name;
}

/** This function gives a port with a span and the measures for each call. The answer and the error of `ask` do not change. */
export function tracedAsk(ask: Ask, options: AskTelemetryOptions = {}): Ask {
  const meter = options.meter ?? metrics.getMeter(SERVICE_NAME);
  const tracer = options.tracer ?? trace.getTracer(SERVICE_NAME);
  const durations = meter.createHistogram(MODEL_DURATION_METRIC, {
    unit: "s",
    description: "The duration of each call of a language model.",
    advice: { explicitBucketBoundaries: [0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28, 2.56, 5.12, 10.24, 20.48, 40.96, 81.92] },
  });
  const tokens = meter.createHistogram(MODEL_TOKENS_METRIC, {
    unit: "{token}",
    description: "The tokens of the input and of the output of each call of a language model.",
    advice: { explicitBucketBoundaries: [1, 4, 16, 64, 256, 1024, 4096, 16_384, 65_536, 262_144, 1_048_576] },
  });
  const spent = (span: { setAttributes(attributes: Attributes): unknown }, call: Attributes, usage: Usage): void => {
    span.setAttributes({ "gen_ai.usage.input_tokens": usage.inputTokens, "gen_ai.usage.output_tokens": usage.outputTokens });
    tokens.record(usage.inputTokens, { ...call, "gen_ai.token.type": "input" });
    tokens.record(usage.outputTokens, { ...call, "gen_ai.token.type": "output" });
  };
  return (request: AskRequest, signal?: AbortSignal): Promise<AskResponse> => {
    const call: Attributes = { "gen_ai.operation.name": "chat", "gen_ai.provider.name": "anthropic", "gen_ai.request.model": request.model };
    return tracer.startActiveSpan(`chat ${request.model}`, { kind: SpanKind.CLIENT, attributes: { ...call, "gen_ai.request.max_tokens": request.maxTokens } }, async (span) => {
      const start = performance.now();
      let outcome: Attributes = {};
      try {
        const response = await ask(request, signal);
        spent(span, call, response.usage);
        return response;
      } catch (error) {
        // The signals get the kind only: the text of an API can quote a part of a request.
        const failed = askFailure(error);
        outcome = { "error.type": failed };
        span.setStatus({ code: SpanStatusCode.ERROR, message: failed });
        span.setAttributes(outcome);
        throw error;
      } finally {
        span.end();
        durations.record((performance.now() - start) / 1000, { ...call, ...outcome });
      }
    });
  };
}
