import { describe, expect, it } from "vitest";

import { hasDoctype } from "./scan.ts";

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
