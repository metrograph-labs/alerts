import { describe, expect, it } from "vitest";
import * as entry from "./index.ts";

describe("the entry", () => {
  it("exports the requester, the reader of documents, the measured limits, the maps of failures and the Accept helpers (AL-288)", () => {
    expect(Object.keys(entry).sort()).toEqual(["ANY_TYPE", "DEFAULT_MIN_INTERVAL_MS", "DEFAULT_TIMEOUT_MS", "MALFORMED_BODY", "MAX_DETAIL", "REQUEST_LIMITS", "REQUEST_LIMIT_CEILING", "REQUEST_TIMES_NEEDED", "REQUEST_TIME_WINDOW", "acceptAny", "admits", "createChangeReader", "createDocumentReader", "createObserver", "createRequester", "errorCode", "errorCodes", "errorItems", "errorItemsDetail", "failureByCode", "failureOf", "liveRequestLimit", "parsedOr", "passesWithTime", "problemDetail", "readDocument", "secretsOfUrl", "takesAnyType", "textsIn", "transportOf"]);
  });
});
