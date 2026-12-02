/**
 * The `Accept` header of a source that reads the feeds of many servers (AL-288). A strict server answers 406 to an
 * `Accept` that does not name its own type, and then the feed stays down (AL-284). Thus such a source adds a last
 * range that admits each type (`ANY_TYPE`) to its `Accept`.
 * The server then gives its feed, and the checks of the map examine the body.
 */

/** The last range of the `Accept` of a source of many servers: each type, with the lowest weight. */
export const ANY_TYPE = "*/*;q=0.1";

/** A media type that no server gives. An `Accept` that admits this type admits each type. */
const UNKNOWN_TYPE = "application/x-alerts-unknown";

interface Range {
  readonly type: string;
  readonly subtype: string;
  readonly q: number;
}

/** This function reads the media ranges of an `Accept` header. A range with no weight has the weight 1. */
function rangesOf(accept: string): readonly Range[] {
  return accept.split(",").flatMap((part) => {
    const [media = "", ...params] = part.split(";").map((piece) => piece.trim().toLowerCase());
    const [type, subtype] = media.split("/");
    if (type === undefined || type === "" || subtype === undefined || subtype === "") return [];
    const weight = params.find((param) => param.startsWith("q="));
    const q = weight === undefined ? 1 : Number(weight.slice(2));
    return [{ type, subtype, q: Number.isFinite(q) ? q : 0 }];
  });
}

/** This function gives the rank of the match of a range and a type. A bigger rank is a more specific range, and 0 is no match. */
function rankOf(range: Range, type: string, subtype: string): number {
  if (range.type === type && range.subtype === subtype) return 3;
  if (range.type === type && range.subtype === "*") return 2;
  return range.type === "*" && range.subtype === "*" ? 1 : 0;
}

/**
 * This function tells if an `Accept` header admits a media type, by the rules of RFC 9110, section 12.5.1. The most
 * specific range that matches the type gives its weight, and a weight of 0 admits nothing.
 */
export function admits(accept: string, mediaType: string): boolean {
  const [type = "", subtype = ""] = mediaType.split(";")[0]!.trim().toLowerCase().split("/");
  let best: Range | undefined;
  let bestRank = 0;
  for (const range of rangesOf(accept)) {
    const rank = rankOf(range, type, subtype);
    if (rank > bestRank) [best, bestRank] = [range, rank];
  }
  return best !== undefined && best.q > 0;
}

/** This function tells if an `Accept` header admits each media type: a server cannot answer it with a 406 for its type. */
export function takesAnyType(accept: string): boolean {
  return admits(accept, UNKNOWN_TYPE);
}

/** This function gives the `Accept` header with the last range `ANY_TYPE`. An `Accept` that admits each type stays the same. */
export function acceptAny(accept: string): string {
  return takesAnyType(accept) ? accept : `${accept}, ${ANY_TYPE}`;
}
