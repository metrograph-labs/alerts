/**
 * The port of a model call. The news reader names no model service and no SDK. The runtime gives a function of this
 * type, for example a call of the structured answer procedure of `@procedures/llm`.
 */
import type { Effort } from "./item.ts";

/** The request of one model call. */
export interface AskRequest {
  /** The model identifier, for example `claude-haiku-5-5`. */
  readonly model: string;
  /** The effort level. A request with no level uses the default level of the model. */
  readonly effort?: Effort;
  /** The system text. */
  readonly system: string;
  /** The user text: the news item. */
  readonly user: string;
  /** The JSON schema of the answer. */
  readonly schema: object;
  /** The maximum count of output tokens. */
  readonly maxTokens: number;
}

/** The token counts of one model call. */
export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** The response of one model call: the answer as an unknown value, and the token counts. */
export interface AskResponse {
  /** The answer of the model. The news reader examines it before it uses it. */
  readonly answer: unknown;
  /** The token counts of the call. */
  readonly usage: Usage;
}

/** The port of a model call. The promise rejects when the call fails. */
export type Ask = (request: AskRequest, signal?: AbortSignal) => Promise<AskResponse>;
