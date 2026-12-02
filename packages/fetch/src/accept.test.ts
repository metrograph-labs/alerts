import { describe, expect, it } from "vitest";

import { acceptAny, admits, ANY_TYPE, takesAnyType } from "./index.ts";

describe("admits", () => {
  it("admits a type that a range names, with the weight of the most specific range (RFC 9110)", () => {
    expect(admits("application/json", "application/json")).toBe(true);
    expect(admits("application/json", "text/html")).toBe(false);
    expect(admits("text/*", "text/csv; charset=utf-8")).toBe(true);
    expect(admits("*/*;q=0.1", "application/protocol-buffer")).toBe(true);
    expect(admits("text/csv, text/plain;q=0.9", "application/octet-stream")).toBe(false);
    expect(admits("*/*, text/html;q=0", "text/html")).toBe(false);
    expect(admits("TEXT/XML;Q=0.8", "text/xml")).toBe(true);
    expect(admits("application/json;q=x", "application/json")).toBe(false);
    expect(admits("", "application/json")).toBe(false);
  });
});

describe("acceptAny", () => {
  it("adds the last range of each type once, and keeps an Accept that takes each type (AL-288)", () => {
    expect(acceptAny("application/json")).toBe(`application/json, ${ANY_TYPE}`);
    expect(acceptAny("application/json, */*;q=0.5")).toBe("application/json, */*;q=0.5");
    expect(acceptAny(acceptAny("text/csv"))).toBe(acceptAny("text/csv"));
    expect(takesAnyType(acceptAny("application/rss+xml, application/xml;q=0.9"))).toBe(true);
    expect(takesAnyType("application/rss+xml, application/xml;q=0.9")).toBe(false);
    expect(takesAnyType("*/*;q=0")).toBe(false);
  });
});
