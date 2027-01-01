/**
 * A scanner of the tags of an XML text. It finds the tags in order and skips comments, CDATA sections,
 * processing instructions and declarations. It does not check the XML: the reader does that.
 */

/** One tag of an XML text: its place, its name and its kind. */
export interface Tag {
  /** The index of the `<` of the tag. */
  readonly start: number;
  /** The index after the `>` of the tag. */
  readonly end: number;
  /** The name of the element, with its prefix. */
  readonly name: string;
  /** `open` is a start tag, `close` is an end tag, `empty` is a tag that ends with `/>`. */
  readonly kind: "open" | "close" | "empty";
}

/** The ends of the parts of an XML text that hold no tag. */
const SKIPS: readonly (readonly [begin: string, end: string])[] = [
  ["<!--", "-->"],
  ["<![CDATA[", "]]>"],
  ["<?", "?>"],
  ["<!", ">"],
];

const isNameEnd = (char: string): boolean => char === ">" || char === "/" || char.trim() === "";

/**
 * This function finds the next tag at or after the index `from`. A text that stops in a tag gives
 * `undefined`. A `>` in a quoted value of an attribute does not end the tag.
 */
export function nextTag(xml: string, from: number): Tag | undefined {
  let at = xml.indexOf("<", from);
  scan: while (at >= 0) {
    for (const [begin, end] of SKIPS) {
      if (!xml.startsWith(begin, at)) continue;
      const close = xml.indexOf(end, at + begin.length);
      if (close < 0) return undefined;
      at = xml.indexOf("<", close + end.length);
      continue scan;
    }
    const closing = xml[at + 1] === "/";
    const nameStart = at + (closing ? 2 : 1);
    let index = nameStart;
    while (index < xml.length && !isNameEnd(xml[index] as string)) index += 1;
    const name = xml.slice(nameStart, index);
    let quote: string | undefined;
    for (; index < xml.length; index += 1) {
      const char = xml[index] as string;
      if (quote !== undefined) {
        if (char === quote) quote = undefined;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        const kind = closing ? "close" : xml[index - 1] === "/" ? "empty" : "open";
        return { start: at, end: index + 1, name, kind };
      }
    }
    return undefined;
  }
  return undefined;
}

/** The sections of an XML text whose content is not markup: a comment, a CDATA section and a processing instruction. */
const SECTIONS: readonly (readonly [begin: string, end: string])[] = SKIPS.filter(([begin]) => begin !== "<!");

/**
 * This function tells if an XML text has a document type declaration. The same characters can be only a text, for example in the
 * HTML page of an item of a feed. Such a text is in a comment, a CDATA section, a processing instruction or an attribute.
 */
export function hasDoctype(xml: string): boolean {
  if (!xml.includes("<!DOCTYPE")) return false;
  let at = xml.indexOf("<");
  while (at >= 0) {
    if (xml.startsWith("<!DOCTYPE", at)) return true;
    const section = SECTIONS.find(([begin]) => xml.startsWith(begin, at));
    let end: number;
    if (section !== undefined) {
      const close = xml.indexOf(section[1], at + section[0].length);
      // The rest of the text is in the section. The check of the form of the XML refuses such a text.
      if (close < 0) return false;
      end = close + section[1].length;
    } else if (xml.startsWith("<!", at)) end = at + 2;
    else end = nextTag(xml, at)?.end ?? xml.length;
    at = xml.indexOf("<", end);
  }
  return false;
}

/** This function gives the name of an element without its prefix: `cap:alert` gives `alert`. */
export function localName(name: string): string {
  return name.slice(name.indexOf(":") + 1);
}

/** This function gives the prefix of the name of an element, or `undefined` for a name with no prefix. */
export function prefixOf(name: string): string | undefined {
  const colon = name.indexOf(":");
  return colon < 0 ? undefined : name.slice(0, colon);
}

const isBlank = (char: string | undefined): boolean => char !== undefined && char.trim() === "";

/**
 * This function gives the attributes of a start tag, in order, with their texts as the document has them. It reads the quotes, so
 * a name in the value of an attribute is no attribute. An attribute with no quoted value is absent. The first of two equal names wins.
 */
export function attributesOf(xml: string, tag: Tag): ReadonlyMap<string, string> {
  const attributes = new Map<string, string>();
  const end = tag.end - 1;
  let at = tag.start + 1 + tag.name.length;
  const skipBlanks = (): void => {
    while (at < end && isBlank(xml[at])) at += 1;
  };
  while (at < end) {
    skipBlanks();
    const start = at;
    while (at < end && xml[at] !== "=" && !isBlank(xml[at])) at += 1;
    const name = xml.slice(start, at);
    skipBlanks();
    if (xml[at] !== "=") continue;
    at += 1;
    skipBlanks();
    const quote = xml[at];
    if (quote !== '"' && quote !== "'") continue;
    const close = xml.indexOf(quote, at + 1);
    if (close < 0) break;
    if (!attributes.has(name)) attributes.set(name, xml.slice(at + 1, close));
    at = close + 1;
  }
  return attributes;
}

/**
 * This function gives the namespace that a start tag declares for a prefix, or for no prefix. A tag
 * that does not declare it gives `undefined`.
 */
export function declaredNamespace(xml: string, tag: Tag, prefix: string | undefined): string | undefined {
  return attributesOf(xml, tag).get(prefix === undefined ? "xmlns" : `xmlns:${prefix}`);
}

/** The entities that XML declares. Each other name needs a DTD. */
const XML_ENTITIES: ReadonlySet<string> = new Set(["amp", "lt", "gt", "quot", "apos"]);

/** A reference to a character or to an entity. */
const REFERENCE = /&(?:#x([0-9a-f]+)|#(\d+)|([^\s;&<>"'#]+));/gi;

/** This function tells if XML 1.0 permits a character, from its code point. */
const isXmlChar = (point: number): boolean =>
  point === 0x9 || point === 0xa || point === 0xd || (point >= 0x20 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) || (point >= 0x10000 && point <= 0x10ffff);

/** The control characters that XML 1.0 does not permit in a document. */
const CONTROL = /[\0-\x08\x0b\x0c\x0e-\x1f]/;

/** One lapse of an XML text. The text stays readable. */
export interface XmlLapse {
  /** The lapse, for a problem. */
  readonly message: string;
  /** `true`: a value of the text is not the value that its writer meant, for example `&nbsp;` with no declaration. */
  readonly changed: boolean;
}

/**
 * This function gives the lapses of a text that `xmlFault` does not find. They are an entity with no declaration, a character that
 * XML does not permit, and the characters `]]>` outside a CDATA section. Each kind of lapse occurs one time in the list.
 *
 * A document with such a lapse stays readable. Thus the caller decides: an alert arrives with a problem, and it is not lost.
 */
export function xmlLapses(xml: string): XmlLapse[] {
  const names = new Set<string>();
  let forbidden = CONTROL.test(xml);
  let sectionEnd = false;
  const examine = (text: string): void => {
    for (const [, hex, decimal, name] of text.matchAll(REFERENCE)) {
      if (name !== undefined) {
        if (!XML_ENTITIES.has(name)) names.add(name);
      } else if (!isXmlChar(hex === undefined ? Number(decimal) : Number.parseInt(hex, 16))) forbidden = true;
    }
  };
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf("<", at);
    const text = xml.slice(at, open < 0 ? undefined : open);
    examine(text);
    if (text.includes("]]>")) sectionEnd = true;
    if (open < 0) break;
    const section = SECTIONS.find(([begin]) => xml.startsWith(begin, open));
    if (section !== undefined) {
      const close = xml.indexOf(section[1], open + section[0].length);
      if (close < 0) break;
      at = close + section[1].length;
      continue;
    }
    const tag = nextTag(xml, open);
    if (tag === undefined) break;
    examine(xml.slice(tag.start, tag.end));
    at = tag.end;
  }
  return [
    ...(names.size === 0 ? [] : [{ message: `the text has an entity with no declaration: ${[...names].slice(0, 5).map((name) => name.slice(0, 40)).join(", ")}`, changed: true }]),
    ...(forbidden ? [{ message: "the text has a character that XML does not permit", changed: true }] : []),
    ...(sectionEnd ? [{ message: "the text has the characters ]]> outside a CDATA section", changed: false }] : []),
  ];
}
