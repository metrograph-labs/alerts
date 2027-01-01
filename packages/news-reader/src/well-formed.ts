import { ENTITY_ACTION, EntityDecoder } from "@nodable/entities";
import { XMLParser, XMLValidator, type X2jOptions } from "fast-xml-parser";

/**
 * This function gives the fault of an XML text that is not well formed, or `undefined` for a well-formed text.
 *
 * The validator of `fast-xml-parser` can throw on a text. This function gives a fault for such a text too, so a
 * reader does not throw. The validator does not find each fault: `xmlLapses` gives the others.
 */
export function xmlFault(xml: string): string | undefined {
  if (xml.trim() === "") return "the text is empty";
  let valid: ReturnType<typeof XMLValidator.validate>;
  try {
    valid = XMLValidator.validate(xml);
  } catch (error) {
    return `the XML is not well formed: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (valid === true) return undefined;
  // The validator gives no column for some faults, although its type has one
  const { msg, line, col } = valid.err as { readonly msg: string; readonly line: number; readonly col?: number };
  return `the XML is not well formed: ${msg} (line ${String(line)}${col === undefined ? "" : `, column ${String(col)}`})`;
}

/** The result of an `XmlReader`: the document, or the fault of a text that the parser cannot read. */
export type XmlParse = { readonly ok: true; readonly document: unknown } | { readonly ok: false; readonly fault: string };

/** A function that parses an XML text, and does not throw. */
export type XmlReader = (xml: string) => XmlParse;

/** The options of `xmlParser`: the options of `fast-xml-parser`. The decoder of the entities is not an option. */
export type XmlParserOptions = Omit<X2jOptions, "entityDecoder" | "processEntities" | "htmlEntities">;

/**
 * This function makes the safe parser of XML texts. Each value stays a text, because an id, for example `048019`, is not a number.
 *
 * - The decoder reads the five entities of XML and the numeric references, for example `&#39;`. It blocks each entity of a
 *   DOCTYPE. That is a second guard, after the refusal of a DOCTYPE.
 * - Each document has its own decoder. A decoder keeps the version of XML of its last document, and the version decides which
 *   characters it reads.
 * - The validator accepts some texts on which the parser throws, for example `<:/`. Thus a reader parses with this function after `xmlFault`.
 */
export function xmlParser(options: XmlParserOptions): XmlReader {
  return (xml) => {
    const entityDecoder = new EntityDecoder({
      numericAllowed: true,
      onInputEntity: () => ENTITY_ACTION.BLOCK,
      onExternalEntity: () => ENTITY_ACTION.BLOCK,
    });
    try {
      return { ok: true, document: new XMLParser({ parseTagValue: false, parseAttributeValue: false, ...options, entityDecoder }).parse(xml) as unknown };
    } catch (error) {
      return { ok: false, fault: `the XML is not well formed: ${error instanceof Error ? error.message : String(error)}` };
    }
  };
}
