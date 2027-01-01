import { describe, expect, it } from "vitest";

import { attributesOf, declaredNamespace, hasDoctype, localName, nextTag, prefixOf, xmlLapses, type Tag } from "./scan.ts";

describe("hasDoctype", () => {
  it.each([
    ["at the start of the text", "<!DOCTYPE html><a/>"],
    ["after the declaration of XML and a comment", "<?xml version='1.0'?><!-- x --><!DOCTYPE a [<!ENTITY e 'x'>]><a/>"],
    ["in the root element, where XML does not permit it", "<a b='>'><!DOCTYPE a><c/></a>"],
    ["after a declaration that is not a section", "<!ELEMENT a><!DOCTYPE a><a/>"],
  ])("finds a declaration %s", (_name, xml) => {
    expect(hasDoctype(xml)).toBe(true);
  });

  it.each([
    ["a text with no declaration", "<a/>"],
    ["a comment", "<!-- <!DOCTYPE a> --><a/>"],
    ["a CDATA section", "<a><![CDATA[<!DOCTYPE html><p>]]></a>"],
    ["a processing instruction", "<?x <!DOCTYPE a> ?><a/>"],
    ["the value of an attribute", "<a b='<!DOCTYPE a>'/>"],
    ["a section with no end", "<a><![CDATA[<!DOCTYPE html>"],
    ["a tag with no end", "<a b='<!DOCTYPE html>"],
  ])("does not find the characters in %s", (_name, xml) => {
    expect(hasDoctype(xml)).toBe(false);
  });
});

/** The tags of a text, in order: the kind, the name and the characters of each one. */
function tagsOf(xml: string): [kind: Tag["kind"], name: string, text: string][] {
  const tags: [Tag["kind"], string, string][] = [];
  for (let tag = nextTag(xml, 0); tag !== undefined; tag = nextTag(xml, tag.end)) tags.push([tag.kind, tag.name, xml.slice(tag.start, tag.end)]);
  return tags;
}

describe("nextTag", () => {
  it("gives the start tags, the end tags and the empty tags in order", () => {
    expect(tagsOf("x <a><b:c d='1' /><e\n f=\"2\"></e></a > y")).toEqual([
      ["open", "a", "<a>"],
      ["empty", "b:c", "<b:c d='1' />"],
      ["open", "e", "<e\n f=\"2\">"],
      ["close", "e", "</e>"],
      ["close", "a", "</a >"],
    ]);
    expect(tagsOf("<a/>")).toEqual([["empty", "a", "<a/>"]]);
  });

  it("skips a comment, a CDATA section, a processing instruction and a declaration", () => {
    expect(tagsOf("<?xml v='<p>'?><!DOCTYPE a><!-- <b> > --><a><![CDATA[<c> > ]] ></d>]]></a>").map(([kind, name]) => `${kind} ${name}`)).toEqual(["open a", "close a"]);
    // The begin of a section is not its end.
    expect(tagsOf("<!--><b>--><a/>").map(([, name]) => name)).toEqual(["a"]);
  });

  it("does not end a tag at a > in the value of an attribute, in the two kinds of quotes", () => {
    expect(tagsOf(`<a b="1 > '2" c='3 > "4'/><d/>`)).toEqual([
      ["empty", "a", `<a b="1 > '2" c='3 > "4'/>`],
      ["empty", "d", "<d/>"],
    ]);
  });

  it("starts at the given index", () => {
    expect(nextTag("<a><b>", 0)).toEqual({ start: 0, end: 3, name: "a", kind: "open" });
    expect(nextTag("<a><b>", 1)).toEqual({ start: 3, end: 6, name: "b", kind: "open" });
    expect(nextTag("<a><b>", 4)).toBeUndefined();
  });

  it.each(["", "text", "<", "<a", "<a b='>", "<!-- <a>", "<![CDATA[<a>", "<?x <a", "<!x"])("gives no tag for the cut text %j", (xml) => {
    expect(nextTag(xml, 0)).toBeUndefined();
  });
});

describe("the parts of a name", () => {
  it("are the prefix and the local name", () => {
    expect([localName("cap:alert"), localName("alert"), localName("a:b:c")]).toEqual(["alert", "alert", "b:c"]);
    expect([prefixOf("cap:alert"), prefixOf("alert"), prefixOf(":alert")]).toEqual(["cap", undefined, ""]);
  });
});

describe("declaredNamespace", () => {
  const read = (xml: string, prefix?: string): string | undefined => declaredNamespace(xml, nextTag(xml, 0) as Tag, prefix);

  it("gives the namespace of a prefix and the namespace of no prefix", () => {
    const xml = `<c:a xmlns="urn:one" xmlns:c='urn:two'>`;
    expect(read(xml)).toBe("urn:one");
    expect(read(xml, "c")).toBe("urn:two");
    expect(read(xml, "d")).toBeUndefined();
  });

  it("reads white space on the two sides of the equals sign, and a line break before the attribute", () => {
    expect(read(`<a\n\txmlns \n =\t "urn:one">`)).toBe("urn:one");
    expect(read(`<a xmlns="">`)).toBe("");
  });

  it("does not take an attribute whose name only ends or starts with the same characters", () => {
    expect(read(`<a myxmlns="urn:no" xmlnsx="urn:no">`)).toBeUndefined();
    expect(read(`<a myxmlns="urn:no" xmlns:b="urn:no" xmlns="urn:yes">`)).toBe("urn:yes");
    expect(read(`<a xmlns:cap2="urn:no" xmlns:cap="urn:yes">`, "cap")).toBe("urn:yes");
  });

  it.each(["<a xmlns=urn:one>", "<a xmlns>", "<a xmlns >", "<a b='1'>"])("gives nothing for %s", (xml) => {
    expect(read(xml)).toBeUndefined();
  });

  it("reads only the characters of its tag", () => {
    const xml = `<a><b xmlns="urn:two">`;
    expect(read(xml)).toBeUndefined();
    expect(declaredNamespace(xml, nextTag(xml, 3) as Tag, undefined)).toBe("urn:two");
  });
});

describe("attributesOf", () => {
  const of = (xml: string) => attributesOf(xml, nextTag(xml, 0) as Tag);

  it("gives each attribute of a tag, also a name in the quoted value of a different one", () => {
    expect([...of(`<a one="1" x:two = '2 three="3"' four="&quot;"/>`)]).toEqual([["one", "1"], ["x:two", '2 three="3"'], ["four", "&quot;"]]);
    expect([[...of("<a>")], [...of("<a/>")]]).toEqual([[], []]);
  });

  it("gives the namespace only from a real declaration", () => {
    const xml = `<a note='xmlns="urn:false"' xmlns="urn:true">`;
    expect(declaredNamespace(xml, nextTag(xml, 0) as Tag, undefined)).toBe("urn:true");
  });
});

describe("xmlLapses", () => {
  const messages = (xml: string) => xmlLapses(xml).map(({ message, changed }) => [message, changed]);

  it("gives no lapse for a text with the entities of XML, and for the sections that the parser does not decode", () => {
    expect(xmlLapses("<a b='&lt;&#39;'>&amp;&#x1F600;\t\r\n<![CDATA[&nbsp;]]><!-- &copy; --><?p &x;?></a>")).toEqual([]);
  });

  it("gives each entity with no declaration one time, from a text and from an attribute", () => {
    expect(messages('<a b="&copy;">&nbsp;&nbsp;</a>')).toEqual([["the text has an entity with no declaration: copy, nbsp", true]]);
  });

  it("gives a character that XML does not permit: in the text and as a reference", () => {
    const lapse = [["the text has a character that XML does not permit", true]];
    for (const text of ["\u0001", "&#0;", "&#x1F;", "&#xFFFF;", "&#xD800;", "&#x110000;"]) expect(messages(`<a>${text}</a>`), text).toEqual(lapse);
  });

  it("gives the end of a section outside a section as a lapse that changes no value", () => {
    expect(messages("<a>x ]]> y</a>")).toEqual([["the text has the characters ]]> outside a CDATA section", false]]);
  });
});
