/**
 * This package holds the fetch parts that the sources of the alert system share. Each source asks
 * its servers through polite-crawler. The first part is the requester: one GET or one POST at the
 * pace of the host, with a time limit. The limit can come from the measured times of the source. The second part is the map from an answer to a failure of a fetch. The store of
 * the last full answer of each URL, for the replay of a 304 answer, is `keptReplies` of `polite-crawler/api`.
 */

export { acceptAny, admits, ANY_TYPE, takesAnyType } from "./accept.ts";
export { DATA_GOV_KEY_ERRORS, dataGovFailure } from "./data-gov.ts";
export { failureOf, MAX_DETAIL, passesWithTime, problemDetail, type Detail } from "./failure.ts";
export {
  liveRequestLimit,
  type MeasuredTime,
  REQUEST_LIMIT_CEILING,
  REQUEST_LIMITS,
  REQUEST_TIME_WINDOW,
  REQUEST_TIMES_NEEDED,
  type RequestLimitOptions,
  type RequestLimits,
  type RequestTime,
} from "./limits.ts";
export {
  createRequester,
  type ConditionalGet,
  DEFAULT_MIN_INTERVAL_MS,
  DEFAULT_TIMEOUT_MS,
  type Failed,
  type Post,
  type Request,
  type RequestPath,
  type Requested,
  type Requester,
  type RequesterOptions,
} from "./request.ts";
export { secretsOfUrl } from "./url-secrets.ts";
