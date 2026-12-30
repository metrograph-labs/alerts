/**
 * The failures of the API gateway `api.data.gov`. The API of EIA and other APIs of the United States use this gateway for their keys.
 */

import type { FetchFailure } from "@mark1russell7/alerts";

import type { Failed } from "./request.ts";

/**
 * The error codes of the API gateway `api.data.gov` for a key that it does not accept. The gateway gives each code with
 * the status 403.
 */
export const DATA_GOV_KEY_ERRORS: readonly string[] = ["API_KEY_MISSING", "API_KEY_INVALID", "API_KEY_DISABLED", "API_KEY_UNAUTHORIZED"];

/**
 * This function gives the failure of a request. A 403 with a key error code (`DATA_GOV_KEY_ERRORS`) is `auth`: the key is bad, and
 * a new try does not help. Each other failure stays as the requester gives it. Give this function as the option `refine` of the requester.
 */
export function dataGovFailure(requested: Failed): FetchFailure {
  const reply = requested.answer?.reply;
  if (reply?.status !== 403) return requested.failure;
  let code: unknown;
  try {
    code = (JSON.parse(reply.body) as { error?: { code?: unknown } } | null)?.error?.code;
  } catch {
    return requested.failure;
  }
  return typeof code === "string" && DATA_GOV_KEY_ERRORS.includes(code) ? { kind: "auth", message: requested.failure.message } : requested.failure;
}
