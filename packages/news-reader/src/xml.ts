/**
 * The helpers for an XML text that each reader of a format uses. The scanner finds the tags and a DOCTYPE. `xmlFault` tells if
 * a text is well formed, and `parseXml` parses it and does not throw. The entry names no format.
 */
export { declaredNamespace, hasDoctype, localName, nextTag, prefixOf, type Tag } from "./scan.ts";
export { parseXml, xmlFault, type XmlParse } from "./well-formed.ts";
