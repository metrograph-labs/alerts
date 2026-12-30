import { describe, expect, it } from "vitest";
import * as entry from "./index.ts";

describe("the entry", () => {
  it("exports the requester, its measured limits, the maps of failures and the Accept helpers (AL-288)", () => {
    expect(Object.keys(entry).sort()).toEqual(["ANY_TYPE", "DATA_GOV_KEY_ERRORS", "DEFAULT_MIN_INTERVAL_MS", "DEFAULT_TIMEOUT_MS", "MAX_DETAIL", "REQUEST_LIMITS", "REQUEST_LIMIT_CEILING", "REQUEST_TIMES_NEEDED", "REQUEST_TIME_WINDOW", "acceptAny", "admits", "createRequester", "dataGovFailure", "failureOf", "liveRequestLimit", "passesWithTime", "problemDetail", "secretsOfUrl", "takesAnyType"]);
  });
});
