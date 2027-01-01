/**
 * The `Accept` header of a source that reads the feeds of many servers (AL-288). A strict server answers 406 to an
 * `Accept` that does not name its own type, and then the feed stays down (AL-284). Thus such a source adds a last
 * range that admits each type (`ANY_TYPE`) to its `Accept`.
 * The server then gives its feed, and the checks of the map examine the body.
 */

/** The last range of the `Accept` of a source of many servers: each type, with the lowest weight. */
export const ANY_TYPE = "*/*;q=0.1";

/** A media type with its parameters, in lowercase. */
interface Media {
  readonly type: string;
  readonly subtype: string;
  readonly params: ReadonlyMap<string, string>;
}

/** One media range of an `Accept` header. */
interface Range extends Media {
  /** The text of the range in the header. */
  readonly text: string;
  readonly q: number;
}

/**
 * This function divides a text at a sign. A sign in a quoted text does not divide it (RFC 9110, section 5.6.4). A last part whose
 * quoted text has no end is not valid, and the function removes it.
 */
function partsOf(text: string, sign: "," | ";"): readonly string[] {
  const parts: string[] = [];
  let start = 0;
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const at = text[index];
    if (quoted && at === "\\") index += 1;
    else if (at === '"') quoted = !quoted;
    else if (at === sign && !quoted) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  return quoted ? parts : [...parts, text.slice(start).trim()];
}

/** This function gives the name and the value of a parameter, in lowercase. A quoted value has no quotes and no escapes. */
function paramOf(text: string): readonly [name: string, value: string] {
  const [name = "", ...rest] = text.toLowerCase().split("=");
  const value = rest.join("=").trim();
  return [name.trim(), value.startsWith('"') ? value.slice(1, -1).replace(/\\(.)/gsu, "$1") : value];
}

/** This function reads a media type and its parameters. A text with no type or no subtype gives `undefined`. */
function mediaOf(text: string): (Media & { readonly weight: string | undefined }) | undefined {
  const [media = "", ...rest] = partsOf(text, ";");
  const [type = "", subtype = ""] = media.toLowerCase().split("/");
  if (type === "" || subtype === "") return undefined;
  const params = rest.filter((param) => param !== "").map(paramOf);
  // The weight ends the parameters of the range. A parameter after it belongs to the header, not to the type.
  const end = params.findIndex(([name]) => name === "q");
  return { type, subtype, params: new Map(end === -1 ? params : params.slice(0, end)), weight: params[end]?.[1] };
}

/** This function reads the media ranges of an `Accept` header. A range with no weight has the weight 1. */
function rangesOf(accept: string): readonly Range[] {
  return partsOf(accept, ",").flatMap((text) => {
    const media = mediaOf(text);
    if (media === undefined) return [];
    const { weight, ...range } = media;
    const q = weight === undefined ? 1 : Number(weight);
    return [{ ...range, text, q: Number.isFinite(q) ? q : 0 }];
  });
}

/**
 * This function gives the rank of the match of a range and a type. A bigger rank is a more specific range, and 0 is no match. A
 * range with parameters matches only a type that has each of them.
 */
function rankOf(range: Range, media: Media): number {
  for (const [name, value] of range.params) if (media.params.get(name) !== value) return 0;
  if (range.type === media.type && range.subtype === media.subtype) return 3 + range.params.size;
  if (range.type === media.type && range.subtype === "*") return 2;
  return range.type === "*" && range.subtype === "*" ? 1 : 0;
}

/**
 * This function tells if an `Accept` header admits a media type, by the rules of RFC 9110, section 12.5.1. The most
 * specific range that matches the type gives its weight, and a weight of 0 admits nothing. A range with parameters, for example
 * `text/csv;header=present`, matches only a type with the same parameters. The case of a name or a value has no effect.
 */
export function admits(accept: string, mediaType: string): boolean {
  const media = mediaOf(mediaType);
  if (media === undefined) return false;
  let best: Range | undefined;
  let bestRank = 0;
  for (const range of rangesOf(accept)) {
    const rank = rankOf(range, media);
    if (rank > bestRank) [best, bestRank] = [range, rank];
  }
  return best !== undefined && best.q > 0;
}

/** This function tells if a list of ranges has a range for each type, and no range that refuses a type. */
const isForAny = (ranges: readonly Range[]): boolean =>
  ranges.every(({ q }) => q > 0) && ranges.some(({ type, subtype, params }) => type === "*" && subtype === "*" && params.size === 0);

/** This function tells if an `Accept` header admits each media type: a server cannot answer it with a 406 for its type. */
export function takesAnyType(accept: string): boolean {
  return isForAny(rangesOf(accept));
}

/**
 * This function gives an `Accept` header that admits each media type. An `Accept` that admits each type stays the same.
 * From each other header, the function removes the ranges with the weight 0. It adds the last range `ANY_TYPE` when no range is for each type.
 * An empty header gives `ANY_TYPE` alone.
 */
export function acceptAny(accept: string): string {
  const ranges = rangesOf(accept);
  if (isForAny(ranges)) return accept;
  const taken = ranges.filter(({ q }) => q > 0);
  return [...taken.map(({ text }) => text), ...(isForAny(taken) ? [] : [ANY_TYPE])].join(", ");
}
