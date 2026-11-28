/**
 * The codes that the runtime adds to the codes of each place (AL-66). They are the codes of the regions that contain a
 * code (`containingCodes` of the NWS format: the state and the country of a zone) and the GeoNames code of an ISO 3166-2
 * code (`geonamesOfRegion` of the Radar source). The match of the places and the coverage use the same function.
 *
 * @packageDocumentation
 */

import type { RegionCode } from "@mark1russell7/alerts";
import { containingCodes } from "@mark1russell7/alerts-format-nws";
import { geonamesOfRegion } from "@mark1russell7/alerts-source-cloudflare-radar";

/** This function gives the codes that contain a code, and the codes of the same region in other systems. */
export function placeContaining(code: RegionCode): RegionCode[] {
  return [...containingCodes(code), ...geonamesOfRegion(code)];
}
