/**
 * The reader of a feed: an RSS 2.0, RSS 1.0 (RDF) or Atom 1.0 document. Each source that reads a list of news or
 * of alerts uses it, and the index of a CAP feed does too. It names no source and no format of an alert. The reader refuses a DOCTYPE and a text that is not well formed.
 */
import { Problems, type Instant, type MapProblem } from "@mark1russell7/alerts";
import { isRecord, present, readHttpTime, readTime } from "@mark1russell7/optional/read";
import { declaredNamespace, hasDoctype, localName, nextTag, prefixOf } from "./scan.ts";
import { xmlFault, xmlParser, type XmlParserOptions } from "./well-formed.ts";

/** The namespace of RSS 1.0. */
const RSS1_NAMESPACE = "http://purl.org/rss/1.0/";

/** The namespace of Atom 1.0. */
export const ATOM_NAMESPACE = "http://www.w3.org/2005/Atom";

/**
 * The type of a text of an Atom entry. `html` is a text with the markup of HTML, and `text` is a plain text in which `<b>` is no
 * tag. An `xhtml` text gives `text`, because the reader takes the text out of its elements.
 */
export type FeedTextType = "text" | "html";

/** One entry of a feed: an RSS item or an Atom entry. Each text is trimmed. An absent or empty field is absent. */
export interface FeedEntry {
  /** The `guid` of an RSS item (else its `rdf:about` in RSS 1.0), or the `id` of an Atom entry. */
  readonly id?: string;
  /** The `title` of the entry. */
  readonly title?: string;
  /** The type of the `title` of an Atom entry. RSS gives no type. */
  readonly titleType?: FeedTextType;
  /** The `link` text of an RSS item, or the `href` of the `alternate` link of an Atom entry. */
  readonly link?: string;
  /** The time of the entry, as the feed gives it: `pubDate` (else `dc:date`) of RSS, or `updated` (else `published`) of Atom. */
  readonly updated?: string;
  /** The instant of `updated`. It is absent for a text that is no time with a zone, and that text is a lossy problem. */
  readonly time?: Instant;
  /** The `description` of an RSS item, or the `summary` (else `content`) of an Atom entry. */
  readonly summary?: string;
  /** The type of the `summary` of an Atom entry. RSS gives no type. */
  readonly summaryType?: FeedTextType;
  /** The text of each `category` of an RSS item, or the `term` of each `category` of an Atom entry, in the order of the document. */
  readonly categories?: readonly string[];
}

/** A feed, as `readFeed` reads it. `malformed` tells a text that is not well formed: a cut answer gives such a text. */
export type FeedRead =
  | { readonly ok: true; readonly format: "rss" | "atom"; readonly title?: string; readonly entries: readonly FeedEntry[]; readonly problems: readonly MapProblem[] }
  | { readonly ok: false; readonly reason: string; readonly malformed: boolean };

/** An open feed: its format, its channel or feed element, its entry elements and the notes of its head. */
export type OpenFeed =
  | { readonly ok: true; readonly format: "rss" | "atom"; readonly head: XmlObject; readonly nodes: readonly unknown[]; readonly problems: Problems }
  | { readonly ok: false; readonly reason: string; readonly malformed: boolean };

const ELEMENTS: XmlParserOptions = {
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  // The reader keeps the prefixes: an RSS item can hold an atom:link next to its link.
  removeNSPrefix: false,
  // The parser trims each part of a text, and a CDATA section is a part. `nodeText` trims the whole text.
  trimValues: false,
  isArray: (name) => name === "item" || name === "entry" || name === "link" || name === "enclosure" || name === "category",
};

/** This function gives the prefix of the root of an Atom feed, for example `atom` of `atom:feed`. A root with no prefix gives `undefined`. */
function atomPrefix(xml: string): string | undefined {
  const root = nextTag(xml, 0);
  const prefix = root === undefined || localName(root.name) !== "feed" ? undefined : prefixOf(root.name);
  return root !== undefined && prefix !== undefined && declaredNamespace(xml, root, prefix) === ATOM_NAMESPACE ? prefix : undefined;
}

/** This function gives the option that removes the prefix of Atom from each element. Each other prefix stays. */
const withoutPrefix = (prefix: string | undefined): XmlParserOptions =>
  prefix === undefined ? {} : { transformTagName: (name) => (prefixOf(name) === prefix ? localName(name) : name) };

/** An element of a feed, as the parser gives it. Each attribute has the prefix `@_`. */
export type XmlObject = { readonly [name: string]: unknown };

/** This function gives a list for a value that the parser gives as one value or as a list. */
export const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

/** This function gives the text of an element: a string, or the text of an element with attributes. An empty text gives `undefined`. */
export function nodeText(value: unknown): string | undefined {
  const text = typeof value === "string" ? value : isRecord(value) && typeof value["#text"] === "string" ? value["#text"] : undefined;
  return text === undefined || text.trim() === "" ? undefined : text.trim();
}

/** This function gives the value of an attribute of an element, or `undefined`. */
export function attributeOf(value: unknown, name: string): string | undefined {
  const attribute = isRecord(value) ? value[`@_${name}`] : undefined;
  return typeof attribute === "string" && attribute.trim() !== "" ? attribute.trim() : undefined;
}

/** This function gives the first channel of a root element. A feed has one channel, so a second one is a lossy problem. */
function channelOf(root: unknown, name: string, problems: Problems): XmlObject | undefined {
  const channels = isRecord(root) ? listOf(root["channel"]) : [];
  if (channels.length > 1) problems.add(name, `the element has ${String(channels.length)} channels: the reader keeps the first one`);
  return isRecord(channels[0]) ? channels[0] : undefined;
}

/**
 * This function opens a feed. It refuses a DOCTYPE and a text that is not well formed. It finds the channel of RSS or
 * the Atom feed. The elements of an Atom feed can have a prefix, for example `atom:feed`. A version that is not RSS 2.0, or a
 * namespace that is not Atom 1.0, gives a note. An RSS 1.0 document (an `rdf:RDF` root) gives the format `rss`, with a note: its
 * items are next to its channel, not in it.
 */
export function openFeed(xml: string): OpenFeed {
  if (hasDoctype(xml)) return { ok: false, reason: "the text has a DOCTYPE: a feed has no DTD", malformed: false };
  const fault = xmlFault(xml);
  if (fault !== undefined) return { ok: false, reason: fault, malformed: true };
  const prefix = atomPrefix(xml);
  const parsed = xmlParser({ ...ELEMENTS, ...withoutPrefix(prefix) })(xml);
  if (!parsed.ok) return { ok: false, reason: parsed.fault, malformed: true };
  const { document } = parsed;
  if (!isRecord(document)) return { ok: false, reason: "the text has no root element", malformed: false };
  const problems = new Problems();
  if (document["rss"] !== undefined) {
    const rss = document["rss"];
    const channel = channelOf(rss, "rss", problems);
    if (channel === undefined) return { ok: false, reason: "the rss element has no channel", malformed: false };
    const version = attributeOf(rss, "version");
    if (version !== "2.0") problems.add("rss", `the version of RSS is ${version ?? "absent"}, not 2.0`, "note");
    return { ok: true, format: "rss", head: channel, nodes: listOf(channel["item"]), problems };
  }
  if (document["rdf:RDF"] !== undefined) {
    const rdf = document["rdf:RDF"];
    const channel = channelOf(rdf, "rdf:RDF", problems);
    if (!isRecord(rdf) || channel === undefined) return { ok: false, reason: "the rdf:RDF element has no channel", malformed: false };
    const namespace = attributeOf(rdf, "xmlns");
    problems.add("rdf:RDF", namespace === RSS1_NAMESPACE ? "the feed is RSS 1.0" : `the feed is RDF with the namespace ${namespace ?? "absent"}, not the namespace of RSS 1.0`, "note");
    return { ok: true, format: "rss", head: channel, nodes: listOf(rdf["item"]), problems };
  }
  if (document["feed"] !== undefined) {
    const feed = document["feed"];
    // An empty feed element is an Atom feed with no entry.
    const head: XmlObject = isRecord(feed) ? feed : {};
    const namespace = prefix === undefined ? attributeOf(head, "xmlns") : ATOM_NAMESPACE;
    if (namespace !== ATOM_NAMESPACE) problems.add("feed", `the namespace of the feed is ${namespace ?? "absent"}, not the namespace of Atom 1.0`, "note");
    return { ok: true, format: "atom", head, nodes: listOf(head["entry"]), problems };
  }
  const root = Object.keys(document).find((name) => !name.startsWith("?"));
  return { ok: false, reason: `the root element is ${root ?? "absent"}, not rss, rdf:RDF or an Atom feed`, malformed: false };
}

/** This function tells if an element names a media type. It compares the type with no case and with no parameters, for example `; charset=utf-8`. */
export function hasMediaType(element: unknown, mediaType: string): boolean {
  return attributeOf(element, "type")?.split(";")[0]?.trim().toLowerCase() === mediaType.toLowerCase();
}

/**
 * This function chooses the link of an Atom entry. A link of the media type `preferred` wins (`hasMediaType`). The next choice is the
 * link of the relation `alternate`, or a link with no relation.
 */
export function atomLink(entry: XmlObject, preferred?: string): string | undefined {
  const links = listOf(entry["link"]).filter((link) => attributeOf(link, "href") !== undefined);
  const chosen =
    (preferred === undefined ? undefined : links.find((link) => hasMediaType(link, preferred))) ??
    links.find((link) => (attributeOf(link, "rel") ?? "alternate") === "alternate");
  return chosen === undefined ? undefined : attributeOf(chosen, "href");
}

/** The options of the reader of a feed. */
export interface FeedOptions {
  /**
   * The offset from UTC of each name of a time zone that RFC 5322 does not have, in minutes, for example `{ CET: 60 }`.
   * The names are in capital letters.
   */
  readonly zones?: Readonly<Record<string, number>>;
}

/** The elements of HTML that are parts of a line. A different element, for example `br` or `p`, separates its text from the next text. */
const INLINE: ReadonlySet<string> = new Set("a abbr b bdi bdo big cite code del dfn em font i ins kbd mark q s samp small span strike strong sub sup time tt u var wbr".split(" "));

/** The options of the parser of mixed content. It keeps the order of the texts and the elements, and the blanks between them. */
const ORDERED: XmlParserOptions = { preserveOrder: true, ignoreAttributes: true, trimValues: false };

/** This function gives the name and the children of an element of the parser with the options `ORDERED`. */
function orderedElement(node: unknown): readonly [name: string, children: readonly unknown[]] {
  const [name = "", children] = (isRecord(node) ? Object.entries(node) : [])[0] ?? [];
  return [name, listOf(children)];
}

/** This function gives the children of each child element with a name, in the order of the document. */
function orderedChildren(nodes: readonly unknown[], name: string): (readonly unknown[])[] {
  return nodes.map(orderedElement).flatMap(([one, children]) => (one === name ? [children] : []));
}

/** This function gives the text of mixed content, in the order of the document and with its blanks. */
function mixedText(nodes: readonly unknown[]): string {
  return nodes
    .map((node) => {
      if (isRecord(node) && typeof node["#text"] === "string") return node["#text"];
      const [name, children] = orderedElement(node);
      const text = mixedText(children);
      return INLINE.has(localName(name).toLowerCase()) ? text : ` ${text} `;
    })
    .join("");
}

/** This function tells if an element has child elements. */
const hasElements = (value: unknown): boolean => isRecord(value) && Object.keys(value).some((name) => name !== "#text" && !name.startsWith("@_"));

/** This function gives the children of each entry in the form of the parser with the options `ORDERED`, in the order of the document. */
function orderedEntries(xml: string): (readonly unknown[])[] {
  const parsed = xmlParser({ ...ORDERED, ...withoutPrefix(atomPrefix(xml)) })(xml);
  const roots = parsed.ok ? listOf(parsed.document) : [];
  const [feed] = orderedChildren(roots, "feed");
  if (feed !== undefined) return orderedChildren(feed, "entry");
  // The items of RSS 2.0 are in the channel, and the items of RSS 1.0 are next to it.
  const [rss] = orderedChildren(roots, "rss");
  return orderedChildren((rss === undefined ? orderedChildren(roots, "rdf:RDF") : orderedChildren(rss, "channel"))[0] ?? [], "item");
}

/** This function gives the instant of a date of mail or of an ISO 8601 text. A date of mail can have a zone of `zones`. */
function feedTime(text: string, zones: Readonly<Record<string, number>>): Instant | undefined {
  const known = readHttpTime(text) ?? readTime(text);
  if (known !== undefined) return known;
  const name = /[A-Za-z]+$/.exec(text)?.[0];
  const offset = name === undefined || !Object.hasOwn(zones, name.toUpperCase()) ? undefined : zones[name.toUpperCase()];
  const local = offset === undefined ? undefined : readHttpTime(`${text.slice(0, -name!.length)}+0000`);
  return local === undefined ? undefined : local - offset! * 60_000;
}

/** The longest part of a text of the feed in a problem. */
const SHOWN = 80;

/** One entry of a feed, with its path for each problem. */
interface EntryNode {
  readonly node: XmlObject;
  readonly path: string;
  /** This function gives the children of the entry in the order of the document. */
  readonly ordered: () => readonly unknown[];
}

/**
 * This function gives the text of an element of an entry. An element with elements in it gives all its texts, in the order of
 * the document. An element that occurs two or more times is a lossy problem, and the first text wins.
 */
function elementText({ node, path, ordered }: EntryNode, name: string, problems: Problems): string | undefined {
  const values = listOf(node[name]);
  if (values.length > 1) problems.add(`${path}.${name}`, `the element occurs ${String(values.length)} times: the reader keeps its first text`);
  const texts = values.map((value, index) => (hasElements(value) ? nodeText(mixedText(orderedChildren(ordered(), name)[index] ?? []).replace(/\s+/g, " ")) : nodeText(value)));
  return texts.find((text) => text !== undefined);
}

/** This function gives the type of a text of an Atom entry. */
function textType(value: unknown): FeedTextType {
  const [first] = listOf(value);
  const type = attributeOf(first, "type")?.toLowerCase();
  return !hasElements(first) && (type === "html" || type === "text/html") ? "html" : "text";
}

/** This function gives the first element of a list of names that has a text, with its text. */
function firstText(entry: EntryNode, names: readonly string[], problems: Problems): { readonly name: string; readonly text: string } | undefined {
  for (const name of names) {
    const text = elementText(entry, name, problems);
    if (text !== undefined) return { name, text };
  }
  return undefined;
}

/** The fields that tell one entry from the next: its id and its time. */
export type FeedEntryKey = Pick<FeedEntry, "id" | "updated" | "time">;

/** This function gives the id and the time of an entry. `readFeed` and the index of a CAP feed have this one rule. */
function keyOf(format: "rss" | "atom", entry: EntryNode, zones: Readonly<Record<string, number>>, problems: Problems): FeedEntryKey {
  const atom = format === "atom";
  const updated = firstText(entry, atom ? ["updated", "published"] : ["pubDate", "dc:date"], problems);
  const time = updated === undefined ? undefined : feedTime(updated.text, zones);
  if (updated !== undefined && time === undefined) problems.add(`${entry.path}.${updated.name}`, `the text ${JSON.stringify(updated.text.slice(0, SHOWN))} is not a time with a zone`);
  const id = firstText(entry, [atom ? "id" : "guid"], problems)?.text ?? (atom ? undefined : attributeOf(entry.node, "rdf:about"));
  return present({ id, updated: updated?.text, time });
}

/** This function gives the fields of one entry that are present. */
function entryOf(format: "rss" | "atom", entry: EntryNode, zones: Readonly<Record<string, number>>, problems: Problems): FeedEntry {
  const { node } = entry;
  const atom = format === "atom";
  const key = keyOf(format, entry, zones, problems);
  const title = firstText(entry, ["title"], problems);
  const summary = firstText(entry, atom ? ["summary", "content"] : ["description"], problems);
  const categories = listOf(node["category"])
    .map((category) => (atom ? attributeOf(category, "term") : nodeText(category)))
    .filter((category) => category !== undefined);
  return present({
    id: key.id,
    title: title?.text,
    titleType: atom && title !== undefined ? textType(node[title.name]) : undefined,
    link: atom ? atomLink(node) : listOf(node["link"]).map(nodeText).find((link) => link !== undefined),
    updated: key.updated,
    time: key.time,
    summary: summary?.text,
    summaryType: atom && summary !== undefined ? textType(node[summary.name]) : undefined,
    categories: categories.length === 0 ? undefined : categories,
  });
}

/**
 * This function gives each item or entry of an open feed that is not empty, with its path. An empty one is a lossy problem.
 */
function nodesOf(xml: string, open: OpenFeed & { readonly ok: true }): readonly EntryNode[] {
  const name = open.format === "rss" ? "item" : "entry";
  // Most feeds have no mixed content, so the second parse comes only with the first entry that has it.
  let all: (readonly unknown[])[] | undefined;
  return open.nodes.flatMap((node, index) => {
    const path = `${name}[${String(index)}]`;
    if (isRecord(node)) return [{ node, path, ordered: () => (all ??= orderedEntries(xml))[index] ?? [] }];
    open.problems.add(path, `the ${name} is empty`);
    return [];
  });
}

/**
 * This function gives the elements of each item or entry of an open feed, with its path and its key. A reader of a special feed, for example
 * the index of a CAP feed, takes the other fields from the elements. A fault of the id or of the time is a note here, because such a
 * reader loses no text.
 */
export function feedElements(xml: string, open: OpenFeed & { readonly ok: true }, { zones = {} }: FeedOptions = {}): readonly { readonly node: XmlObject; readonly path: string; readonly key: FeedEntryKey }[] {
  return nodesOf(xml, open).map((entry) => {
    const faults = new Problems();
    const key = keyOf(open.format, entry, zones, faults);
    for (const fault of faults.list) open.problems.add(fault.path, fault.message, "note");
    return { node: entry.node, path: entry.path, key };
  });
}

/**
 * This function reads a feed: an RSS 2.0 `rss` document, an RSS 1.0 `rdf:RDF` document or an Atom 1.0 `feed` document. RSS 1.0
 * gives its id in `rdf:about` and its time in `dc:date`, and the other fields are the same as in RSS 2.0. Each item or entry gives one
 * `FeedEntry`, in the order of the document. The function keeps each entry, also two entries with the same id: the
 * caller chooses. These are lossy problems: an empty item, an element that occurs two times, and a text that is no time.
 */
export function readFeed(xml: string, { zones = {} }: FeedOptions = {}): FeedRead {
  const open = openFeed(xml);
  if (!open.ok) return open;
  const entries = nodesOf(xml, open).map((entry) => entryOf(open.format, entry, zones, open.problems));
  const title = nodeText(open.head["title"]);
  return { ok: true, format: open.format, ...(title === undefined ? {} : { title }), entries, problems: open.problems.list };
}
