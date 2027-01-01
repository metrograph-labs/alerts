import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { xmlFault, xmlParser } from "./well-formed.ts";

describe("xmlFault", () => {
  it("names an empty text, and gives the place of a fault with no false column", () => {
    expect([xmlFault(""), xmlFault(" \n ")]).toEqual(["the text is empty", "the text is empty"]);
    for (const text of ["<a>", "<a></b>", "x", "<a b></a>", "<a></a><b></b>"]) {
      expect(xmlFault(text), text).toMatch(/^the XML is not well formed: .+ \(line \d+(?:, column \d+)?\)$/);
    }
    expect(xmlFault("<a/>")).toBeUndefined();
  });
});

describe("xmlParser", () => {
  const read = xmlParser({});

  it("keeps each value as a text, and decodes only the entities of XML", () => {
    expect(read("<a>048019</a>")).toEqual({ ok: true, document: { a: "048019" } });
    expect(read("<a>&amp;&#39;&nbsp;</a>")).toEqual({ ok: true, document: { a: "&'&nbsp;" } });
  });

  it("does not read a document with the version of the document before it", () => {
    const one = '<?xml version="1.0"?><a>x&#x1;y</a>';
    const expected = xmlParser({})(one);
    const reader = xmlParser({});
    reader('<?xml version="1.1"?><a>x&#x1;y</a>');
    expect(reader(one)).toEqual(expected);
  });

  it("gives a fault for a text on which the parser throws, and throws for no text", () => {
    expect(read("<:/")).toMatchObject({ ok: false, fault: expect.stringContaining("the XML is not well formed") });
    fc.assert(fc.property(fc.oneof(fc.string(), fc.string().map((text) => `<a>${text}</a>`)), (text) => void [xmlFault(text), read(text)]));
  });
});
