/**
 * The reader of one CAP 1.2 message (OASIS CAP 1.2, and CAP 1.1). It gives the elements of the message
 * as texts. It removes the blanks at the two ends of a text, and it does not change a text in a different way.
 *
 * The reader does not check the XML signature of a message. A caller that needs the proof of the sender checks the bytes of the alert.
 */

import { Problems, type MapProblem } from "@mark1russell7/alerts";
import { isRecord, present } from "@mark1russell7/optional/read";
import { attributesOf, declaredNamespace, hasDoctype, localName, nextTag, prefixOf, xmlFault, xmlLapses, xmlParser, type XmlReader } from "@mark1russell7/alerts-news-reader/xml";
import { quoted } from "./quote.ts";
import { capList } from "./values.ts";

/** The namespaces of CAP that the reader knows, with their versions. */
export const CAP_NAMESPACES: ReadonlyMap<string, CapVersion> = new Map<string, CapVersion>([
  ["urn:oasis:names:tc:emergency:cap:1.2", "1.2"],
  ["urn:oasis:names:tc:emergency:cap:1.1", "1.1"],
]);

/** The namespace of an XML signature (XML DSig). IPAWS signs each alert. */
const SIGNATURE_NAMESPACE = "http://www.w3.org/2000/09/xmldsig#";

/** The text of the problem of a necessary element that the message does not have. */
const ABSENT = "the required element is absent";

/** The text of the problem of an element with no content. */
const EMPTY = "the element is empty";

/**
 * This function tells if a problem of the reader says that an element has no value. The map gives no second problem for
 * such an element.
 */
export const isAbsence = (problem: MapProblem): boolean => problem.message === ABSENT || problem.message === EMPTY;

/** The versions of CAP that the reader knows. */
export type CapVersion = "1.2" | "1.1";

/** A name and a value: an `eventCode`, a `parameter` or a `geocode`. */
export interface CapPair {
  readonly valueName: string;
  readonly value: string;
}

/** One entry of the `references` of a message: the message that this message updates or cancels. */
export interface CapReference {
  readonly sender: string;
  readonly identifier: string;
  readonly sent: string;
}

/** One `resource` of an info block. The reader does not keep `derefUri`, the inline content. */
export interface CapResource {
  readonly resourceDesc: string;
  readonly mimeType: string;
  readonly size?: string;
  readonly uri?: string;
  readonly digest?: string;
}

/** One `area` of an info block. The polygons and circles stay texts: `capPolygon` and `capCircle` read them. */
export interface CapArea {
  /** The index of the `area` element in its info block. An empty element has an index too, so the index names the element of the document. */
  readonly index: number;
  readonly areaDesc: string;
  readonly polygons: readonly string[];
  readonly circles: readonly string[];
  readonly geocodes: readonly CapPair[];
  readonly altitude?: string;
  readonly ceiling?: string;
}

/** One `info` block of a message. A message has one info block for each language, or more. */
export interface CapInfo {
  /** The index of the `info` element in the message. An empty element has an index too, so the index names the element of the document. */
  readonly index: number;
  /** The language of the block. CAP gives `en-US` when the element is absent. */
  readonly language: string;
  readonly categories: readonly string[];
  readonly event: string;
  readonly responseTypes: readonly string[];
  readonly urgency: string;
  readonly severity: string;
  readonly certainty: string;
  readonly audience?: string;
  readonly eventCodes: readonly CapPair[];
  readonly effective?: string;
  readonly onset?: string;
  readonly expires?: string;
  readonly senderName?: string;
  readonly headline?: string;
  readonly description?: string;
  readonly instruction?: string;
  readonly web?: string;
  readonly contact?: string;
  readonly parameters: readonly CapPair[];
  readonly resources: readonly CapResource[];
  readonly areas: readonly CapArea[];
}

/** One CAP message. An absent necessary element gives an empty text and a problem. */
export interface CapAlert {
  readonly version: CapVersion;
  readonly identifier: string;
  readonly sender: string;
  readonly sent: string;
  readonly status: string;
  readonly msgType: string;
  readonly source?: string;
  readonly scope: string;
  readonly restriction?: string;
  readonly addresses: readonly string[];
  readonly codes: readonly string[];
  readonly note?: string;
  readonly references: readonly CapReference[];
  readonly incidents: readonly string[];
  readonly infos: readonly CapInfo[];
}

/**
 * The result of the reader. A text that is not a CAP message gives `ok: false` and the reason. A CAP
 * message gives its elements and the problems: unknown, repeated and absent elements, bad references, and lapses of its XML. The path
 * of each problem starts at the message, for example `info[0].severity`. The map of a message uses the same paths.
 */
export type CapRead =
  | { readonly ok: true; readonly alert: CapAlert; readonly problems: readonly MapProblem[] }
  | { readonly ok: false; readonly reason: string };

/** The elements that can occur more than one time. The parser gives a list for each of them. */
const LISTS: ReadonlySet<string> = new Set([
  "code",
  "info",
  "category",
  "responseType",
  "eventCode",
  "parameter",
  "resource",
  "area",
  "polygon",
  "circle",
  "geocode",
]);

/** The elements of each level that the reader knows. `Signature` is the XML signature (XML DSig) of IPAWS. */
const KNOWN = {
  alert: new Set([
    "identifier",
    "sender",
    "sent",
    "status",
    "msgType",
    "source",
    "scope",
    "restriction",
    "addresses",
    "code",
    "note",
    "references",
    "incidents",
    "info",
    "Signature",
  ]),
  info: new Set([
    "language",
    "category",
    "event",
    "responseType",
    "urgency",
    "severity",
    "certainty",
    "audience",
    "eventCode",
    "effective",
    "onset",
    "expires",
    "senderName",
    "headline",
    "description",
    "instruction",
    "web",
    "contact",
    "parameter",
    "resource",
    "area",
  ]),
  resource: new Set(["resourceDesc", "mimeType", "size", "uri", "derefUri", "digest"]),
  area: new Set(["areaDesc", "polygon", "circle", "geocode", "altitude", "ceiling"]),
  pair: new Set(["valueName", "value"]),
} as const;

/**
 * This function gives the prefixes that a document declares only for a namespace that is not CAP and not the XML signature. An element
 * with such a prefix is not an element of CAP, also when its local name is a name of CAP.
 */
function foreignPrefixes(xml: string): ReadonlySet<string> {
  const foreign = new Set<string>();
  const own = new Set<string>();
  for (let tag = nextTag(xml, 0); tag !== undefined; tag = nextTag(xml, tag.end)) {
    if (tag.kind === "close" || !xml.slice(tag.start, tag.end).includes("xmlns:")) continue;
    for (const [name, namespace] of attributesOf(xml, tag)) {
      if (prefixOf(name) === "xmlns") (CAP_NAMESPACES.has(namespace) || namespace === SIGNATURE_NAMESPACE ? own : foreign).add(localName(name));
    }
  }
  return new Set([...foreign].filter((prefix) => !own.has(prefix)));
}

/** This function makes the parser of one document. An element of another namespace keeps its prefix, so it does not join an element of CAP. */
const parserOf = (foreign: ReadonlySet<string>): XmlReader =>
  xmlParser({
    ignoreAttributes: true,
    transformTagName: (name) => (foreign.has(prefixOf(name) ?? "") ? name : localName(name)),
    // The parser trims each part of a text, and a CDATA section is a part. The reader trims the whole text.
    trimValues: false,
    isArray: (name) => LISTS.has(name),
    stopNodes: ["*.Signature"],
  });

type XmlObject = { readonly [name: string]: unknown };

/** This function gives the path of an element. The path of the message is empty. */
const pathOf = (path: string, name: string): string => (path === "" ? name : `${path}.${name}`);

/** This function reports each element of an object that the reader does not know. */
function checkKnown(node: XmlObject, known: ReadonlySet<string>, path: string, problems: Problems): void {
  for (const name of Object.keys(node)) {
    if (name !== "#text" && !known.has(name)) problems.add(pathOf(path, name), "the reader does not know this element", "note");
  }
}

/**
 * This function reads the text of one element. An empty element gives `undefined`. An element that occurs two or more times gives
 * its first text, and a lossy problem.
 */
function textOf(node: XmlObject, name: string, path: string, problems: Problems): string | undefined {
  const at = pathOf(path, name);
  const values = itemsOf(node, name);
  if (values.length > 1) problems.add(at, `the element occurs ${String(values.length)} times: the reader takes the first one`);
  const [value] = values;
  if (value === undefined) return undefined;
  if (typeof value === "string") return value.trim() === "" ? undefined : value.trim();
  problems.add(at, "the element holds elements, not a text");
  return undefined;
}

/** This function reads the text of a necessary element. An absent or empty element gives an empty text and a problem. */
function requiredOf(node: XmlObject, name: string, path: string, problems: Problems): string {
  const text = textOf(node, name, path, problems);
  if (text !== undefined) return text;
  const [value] = itemsOf(node, name);
  if (value === undefined || typeof value === "string") problems.add(pathOf(path, name), value === undefined ? ABSENT : EMPTY);
  return "";
}

/** This function gives the items of an element that can occur more than one time. */
function itemsOf(node: XmlObject, name: string): readonly unknown[] {
  const value = node[name];
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}

/** This function reads the texts of an element that can occur more than one time. */
function textsOf(node: XmlObject, name: string, path: string, problems: Problems): string[] {
  const texts: string[] = [];
  itemsOf(node, name).forEach((item, index) => {
    if (typeof item === "string") {
      if (item.trim() !== "") texts.push(item.trim());
    } else {
      problems.add(`${pathOf(path, name)}[${String(index)}]`, "the element holds elements, not a text");
    }
  });
  return texts;
}

/** One element that holds elements, with its path and its index in the document. */
interface Element {
  readonly node: XmlObject;
  readonly path: string;
  readonly index: number;
}

/** This function reads the objects of an element that can occur more than one time. An element with no elements is a lossy problem. */
function objectsOf(node: XmlObject, name: string, path: string, problems: Problems): Element[] {
  const objects: Element[] = [];
  itemsOf(node, name).forEach((item, index) => {
    const at = `${pathOf(path, name)}[${String(index)}]`;
    if (isRecord(item)) objects.push({ node: item, path: at, index });
    else problems.add(at, typeof item === "string" && item.trim() === "" ? EMPTY : "the element holds a text, not elements");
  });
  return objects;
}

/** This function reads the pairs of a name and a value. */
function pairsOf(node: XmlObject, name: string, path: string, problems: Problems): CapPair[] {
  return objectsOf(node, name, path, problems).map((pair) => {
    checkKnown(pair.node, KNOWN.pair, pair.path, problems);
    return { valueName: requiredOf(pair.node, "valueName", pair.path, problems), value: textOf(pair.node, "value", pair.path, problems) ?? "" };
  });
}

/** This function reads the references: entries `sender,identifier,sent` with spaces between them. */
function referencesOf(text: string | undefined, path: string, problems: Problems): CapReference[] {
  const references: CapReference[] = [];
  for (const entry of text === undefined ? [] : text.trim().split(/\s+/)) {
    if (entry === "") continue;
    const parts = entry.split(",");
    if (parts.length !== 3 || parts.some((part) => part === "")) {
      problems.add(path, `the reference ${quoted(entry)} is not "sender,identifier,sent"`);
      continue;
    }
    const [sender, identifier, sent] = parts as [string, string, string];
    references.push({ sender, identifier, sent });
  }
  return references;
}

function resourceOf(node: XmlObject, path: string, problems: Problems): CapResource {
  checkKnown(node, KNOWN.resource, path, problems);
  return present({
    resourceDesc: requiredOf(node, "resourceDesc", path, problems),
    mimeType: requiredOf(node, "mimeType", path, problems),
    size: textOf(node, "size", path, problems),
    uri: textOf(node, "uri", path, problems),
    digest: textOf(node, "digest", path, problems),
  });
}

function areaOf({ node, path, index }: Element, problems: Problems): CapArea {
  checkKnown(node, KNOWN.area, path, problems);
  return present({
    index,
    areaDesc: requiredOf(node, "areaDesc", path, problems),
    polygons: textsOf(node, "polygon", path, problems),
    circles: textsOf(node, "circle", path, problems),
    geocodes: pairsOf(node, "geocode", path, problems),
    altitude: textOf(node, "altitude", path, problems),
    ceiling: textOf(node, "ceiling", path, problems),
  });
}

function infoOf({ node, path, index }: Element, problems: Problems): CapInfo {
  checkKnown(node, KNOWN.info, path, problems);
  const categories = textsOf(node, "category", path, problems);
  if (categories.length === 0) problems.add(`${path}.category`, ABSENT);
  return present({
    index,
    language: textOf(node, "language", path, problems) ?? "en-US",
    categories,
    event: requiredOf(node, "event", path, problems),
    responseTypes: textsOf(node, "responseType", path, problems),
    urgency: requiredOf(node, "urgency", path, problems),
    severity: requiredOf(node, "severity", path, problems),
    certainty: requiredOf(node, "certainty", path, problems),
    audience: textOf(node, "audience", path, problems),
    eventCodes: pairsOf(node, "eventCode", path, problems),
    effective: textOf(node, "effective", path, problems),
    onset: textOf(node, "onset", path, problems),
    expires: textOf(node, "expires", path, problems),
    senderName: textOf(node, "senderName", path, problems),
    headline: textOf(node, "headline", path, problems),
    description: textOf(node, "description", path, problems),
    instruction: textOf(node, "instruction", path, problems),
    web: textOf(node, "web", path, problems),
    contact: textOf(node, "contact", path, problems),
    parameters: pairsOf(node, "parameter", path, problems),
    resources: objectsOf(node, "resource", path, problems).map((item) => resourceOf(item.node, item.path, problems)),
    areas: objectsOf(node, "area", path, problems).map((item) => areaOf(item, problems)),
  });
}

/**
 * This function reads one CAP message. The text is a CAP document, or the text of one `alert` element
 * from `splitAlerts`.
 *
 * The reader refuses a text with a DOCTYPE, because CAP has no DTD and a DTD can declare entities. It
 * refuses a text whose tags are not well formed, so a cut message does not look whole at any time. A root
 * element with no declaration of its namespace is a note, and the reader takes CAP 1.2.
 *
 * A message with a small lapse of its XML still arrives, because a lost alert is worse than a wrong character (`xmlLapses`). An
 * entity with no declaration stays in the text as it is, and a character that XML does not permit goes away. Each is a lossy problem.
 */
export function readCap(xml: string): CapRead {
  if (hasDoctype(xml)) return { ok: false, reason: "the text has a DOCTYPE: a CAP message has no DTD" };
  const fault = xmlFault(xml);
  if (fault !== undefined) return { ok: false, reason: fault };
  const root = nextTag(xml, 0);
  if (root === undefined || localName(root.name) !== "alert") {
    return { ok: false, reason: `the root element is ${root === undefined ? "absent" : quoted(root.name)}, not a CAP alert` };
  }
  const problems = new Problems();
  const namespace = declaredNamespace(xml, root, prefixOf(root.name));
  let version: CapVersion = "1.2";
  if (namespace === undefined) {
    problems.add("", "the alert does not declare its namespace: the reader takes CAP 1.2", "note");
  } else {
    const known = CAP_NAMESPACES.get(namespace);
    if (known === undefined) return { ok: false, reason: `the namespace ${quoted(namespace)} is not CAP 1.1 or CAP 1.2` };
    version = known;
  }
  for (const lapse of xmlLapses(xml)) problems.add("", lapse.message, lapse.changed ? "lossy" : "note");
  const parsed = parserOf(foreignPrefixes(xml))(xml);
  if (!parsed.ok) return { ok: false, reason: parsed.fault };
  const alert = isRecord(parsed.document) ? parsed.document["alert"] : undefined;
  if (!isRecord(alert)) return { ok: false, reason: "the alert element holds no elements" };
  const path = "";
  checkKnown(alert, KNOWN.alert, path, problems);
  const result: CapAlert = present({
    version,
    identifier: requiredOf(alert, "identifier", path, problems),
    sender: requiredOf(alert, "sender", path, problems),
    sent: requiredOf(alert, "sent", path, problems),
    status: requiredOf(alert, "status", path, problems),
    msgType: requiredOf(alert, "msgType", path, problems),
    source: textOf(alert, "source", path, problems),
    scope: requiredOf(alert, "scope", path, problems),
    restriction: textOf(alert, "restriction", path, problems),
    addresses: capList(textOf(alert, "addresses", path, problems)),
    codes: textsOf(alert, "code", path, problems),
    note: textOf(alert, "note", path, problems),
    references: referencesOf(textOf(alert, "references", path, problems), "references", problems),
    incidents: capList(textOf(alert, "incidents", path, problems)),
    infos: objectsOf(alert, "info", path, problems).map((item) => infoOf(item, problems)),
  });
  return { ok: true, alert: result, problems: problems.list };
}
