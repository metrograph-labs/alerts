/**
 * This package holds the fetch parts that the sources of the alert system share. Each source asks its servers through polite-crawler.
 *
 * - The requester sends one GET or one POST at the pace of the host, with a time limit. `hostRests` gives the hosts that rest.
 * - The reader of a document adds the 304 rule, the bad-body rule and the observation to a GET.
 * - The map of failures gives the failure of an answer that is not a success, also from the error codes of a service.
 * - The measured limits give the time limit of a request from the times of the requests before it.
 * - The `Accept` helpers make a header that each server takes.
 *
 * The entry `/events` has the bounded read of a stream of server-sent events.
 */

export { acceptAny, admits, takesAnyType } from "./accept.ts";
export { type CodeRule, errorCode, errorCodes, type ErrorCode, errorItemsDetail, type FailureCodes, failureByCode, textsIn } from "./codes.ts";
export {
  type BadDocument,
  createChangeReader,
  createDocumentReader,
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
} from "./document.ts";
export { type Detail, problemDetail } from "./failure.ts";
export {
  liveRequestLimit,
  type MeasuredTime,
  REQUEST_TIME_WINDOW,
  REQUEST_TIMES_NEEDED,
  type RequestLimitOptions,
  type RequestLimits,
  type RequestTime,
} from "./limits.ts";
export type { RequestEnd, RequestFault, RequestObserver, RequestPace } from "./pace.ts";
export {
  createRequester,
  type ConditionalGet,
  DEFAULT_TIMEOUT_MS,
  type Failed,
  type Post,
  type Request,
  type RequestPath,
  type Requested,
  type Requester,
  type RequesterOptions,
} from "./request.ts";
export { type HostRest, hostRests } from "./rest.ts";
export { secretsOfUrl } from "./url-secrets.ts";
