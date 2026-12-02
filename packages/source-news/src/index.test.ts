import { describe, expect, it } from "vitest";

import { unknownKinds } from "@mark1russell7/alerts";

import * as entry from "./index.ts";

describe("the entry", () => {
  it("gives the procedures of the source, and each kind is in the taxonomy", () => {
    expect(entry.createNewsSource).toBeTypeOf("function");
    expect(entry.NEWS_DESCRIPTOR.id).toBe(entry.SOURCE_ID);
    expect(entry.NEWS_DESCRIPTOR.kinds.length).toBeGreaterThan(0);
    expect(unknownKinds(entry.NEWS_DESCRIPTOR.kinds)).toEqual([]);
  });
});
