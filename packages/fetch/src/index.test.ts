import { describe, expect, it } from "vitest";
import * as entry from "./index.ts";

describe("the entry", () => {
  it("exports the requester, the map of failures and the Accept helpers (AL-288)", () => {
    expect(Object.keys(entry).sort()).toEqual(["ANY_TYPE", "DEFAULT_MIN_INTERVAL_MS", "DEFAULT_TIMEOUT_MS", "MAX_DETAIL", "acceptAny", "admits", "createRequester", "failureOf", "problemDetail", "takesAnyType"]);
  });
});
