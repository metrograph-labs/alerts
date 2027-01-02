/**
 * This package holds the fetch parts that the sources of the alert system share. Each source asks its servers through polite-crawler.
 *
 * - The requester sends one GET or one POST at the pace of the host, with a time limit.
 * - The reader of a document adds the 304 rule, the bad-body rule and the observation to a GET.
 * - The map of failures gives the failure of an answer that is not a success.
 */

export { acceptAny, admits, ANY_TYPE, takesAnyType } from "./accept.ts";
export { type CodeRule, errorCode, errorCodes, type ErrorCode, type ErrorItem, errorItems, errorItemsDetail, type FailureCodes, failureByCode, textsIn } from "./codes.ts";
export {
  type BadDocument,
  createChangeReader,
  createDocumentReader,
  createObserver,
  type DocumentAnswer,
  type DocumentCopy,
  type DocumentFacts,
  type DocumentReader,
  type DocumentReaderOptions,
  type DocumentRequest,
  type KeptDocumentRequest,
  MALFORMED_BODY,
  type NoDocument,
  type ObservationPart,
  type ParsedDocument,
  parsedOr,
  type ReadDocument,
  readDocument,
  transportOf,
} from "./document.ts";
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
