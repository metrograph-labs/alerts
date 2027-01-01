/**
 * The helpers for an XML text that each reader of a format uses. The scanner finds the tags and a DOCTYPE. `xmlFault` tells if
 * a text is well formed, and `xmlLapses` gives the lapses that `xmlFault` does not find. `xmlParser` makes a safe parser that does not throw. The entry names no format.
 */
export { attributesOf, declaredNamespace, hasDoctype, localName, nextTag, prefixOf, xmlLapses, type Tag, type XmlLapse } from "./scan.ts";
export { xmlFault, xmlParser, type XmlParse, type XmlParserOptions, type XmlReader } from "./well-formed.ts";
