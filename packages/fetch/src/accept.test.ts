import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { acceptAny, admits, ANY_TYPE, takesAnyType } from "./accept.ts";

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

  it("compares the parameters of a range, and a range with more parameters is more specific", () => {
    expect(admits("text/csv;header=present", "text/csv")).toBe(false);
    expect(admits("text/csv;header=present", "text/csv;header=absent")).toBe(false);
    expect(admits('text/csv; Header="Present"', "text/csv; charset=utf-8; header=present")).toBe(true);
    expect(admits("text/csv, text/csv;header=absent;q=0", "text/csv;header=absent")).toBe(false);
    expect(admits("text/csv;header=absent;q=0, text/csv", "text/csv")).toBe(true);
    expect(admits("text/csv;q=0.5;ext=1", "text/csv")).toBe(true);
    expect(admits("text/csv;", "text/csv")).toBe(true);
    expect(admits("*/*", "no type")).toBe(false);
  });

  it("does not divide a quoted text at a comma, a semicolon or an escaped quote", () => {
    expect(admits('text/a;title="x, text/b", text/c', "text/b")).toBe(false);
    expect(admits('text/a;title="x, text/b", text/c', "text/c")).toBe(true);
    expect(admits('text/a;title="x;q=0"', 'text/a;title="x;q=0"')).toBe(true);
    expect(admits('text/a;title="a\\"b, text/b"', 'text/a;title="a\\"b, text/b"')).toBe(true);
    expect(admits('text/a, text/b;title="x', "text/b")).toBe(false);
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

  it("adds the last range to a header that names each subtype of one type only", () => {
    expect(takesAnyType("application/*")).toBe(false);
    expect(acceptAny("application/*")).toBe(`application/*, ${ANY_TYPE}`);
    expect(takesAnyType("*/*;version=1")).toBe(false);
  });

  it("gives the last range alone for an empty header, and removes each range that refuses a type", () => {
    expect(acceptAny("")).toBe(ANY_TYPE);
    expect(acceptAny("application/json, */*;q=0")).toBe(`application/json, ${ANY_TYPE}`);
    expect(acceptAny("*/*, text/html;q=0")).toBe("*/*");
  });

  const token = fc.constantFrom("application", "text", "*", "json", "html", "x-feed");
  const value = fc.oneof(fc.constantFrom("utf-8", "1"), fc.string().map((text) => JSON.stringify(text)));
  const param = fc.tuple(fc.constantFrom("charset", "title", "q", "Q"), value).map(([name, text]) => `;${name}=${text}`);
  const weight = fc.constantFrom("", ";q=0", ";q=0.5", ";q=1", ";q=x", "; Q=0.000");
  const range = fc.tuple(token, token, fc.array(param, { maxLength: 2 }), weight).map(([type, subtype, params, q]) => `${type}/${subtype}${params.join("")}${q}`);
  const header = fc.oneof(fc.array(range, { maxLength: 4 }).map((ranges) => ranges.join(", ")), fc.string(), fc.string({ unit: fc.constantFrom('"', ",", ";", "/", "*", "a", "q", "=", "0", "\\") }));

  it("admits each type after one use, and a second use changes nothing", () => {
    fc.assert(
      fc.property(header, token, token, (accept, type, subtype) => {
        const any = acceptAny(accept);
        expect(takesAnyType(any)).toBe(true);
        expect(admits(any, `${type}/${subtype}`)).toBe(true);
        expect(acceptAny(any)).toBe(any);
      }),
    );
  });
});
