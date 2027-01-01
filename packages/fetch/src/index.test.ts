import { describe, expect, it } from "vitest";
import * as entry from "./index.ts";

describe("the entry", () => {
  it("exports the requester, the reader of documents, the rests of the hosts, the measured limits, the maps of failures and the Accept helpers (AL-288)", () => {
    expect(Object.keys(entry).sort()).toEqual(["DEFAULT_TIMEOUT_MS", "MALFORMED_BODY", "REQUEST_TIMES_NEEDED", "REQUEST_TIME_WINDOW", "acceptAny", "admits", "createChangeReader", "createDocumentReader", "createRequester", "errorCode", "errorCodes", "errorItemsDetail", "failureByCode", "hostRests", "liveRequestLimit", "parsedOr", "problemDetail", "readDocument", "secretsOfUrl", "takesAnyType", "textsIn"]);
  });
});
