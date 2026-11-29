/**
 * The codes that the runtime adds to the codes of each place (AL-66). They are the codes of the regions that contain a
 * code (`containingCodes` of the NWS format: the state and the country of a zone) and the GeoNames code of an ISO 3166-2
 * code (`geonamesOfRegion` of the Radar source). The coverage and the check of the configuration use `placeContaining`.
 *
 * The live match of the places compares codes for equality, and it does not add the containing codes: a place of a
 * state does not match each report of its country. `withRegionAliases` adds only the GeoNames codes of the regions of
 * each place. Thus a report of a region by its GeoNames id reaches the places of that region.
 *
 * @packageDocumentation
 */

import { placeCodesWithContaining, type RegionCode } from "@mark1russell7/alerts";
import { containingCodes } from "@mark1russell7/alerts-format-nws";
import { geonamesOfRegion } from "@mark1russell7/alerts-source-cloudflare-radar";

/** This function gives the codes that contain a code, and the codes of the same region in other systems. */
export function placeContaining(code: RegionCode): RegionCode[] {
  return [...containingCodes(code), ...geonamesOfRegion(code)];
}

/** The system of the codes that `withRegionAliases` adds. */
const ALIAS_SYSTEM = "geonames";

/**
 * This function gives the GeoNames codes of the regions of the codes of a place, for example `geonames 4273857` for
 * `state KS`. It finds the regions through `placeContaining`, and it gives no code that the place already has.
 */
export function regionAliases(codes: readonly RegionCode[]): RegionCode[] {
  const held = new Set(codes.filter((code) => code.system === ALIAS_SYSTEM).map((code) => code.code));
  return placeCodesWithContaining(codes, placeContaining).filter((code) => code.system === ALIAS_SYSTEM && !held.has(code.code));
}

/** This function gives the configuration with the GeoNames codes of `regionAliases` added to the codes of each place. */
export function withRegionAliases<C extends { readonly places: readonly { readonly codes: readonly RegionCode[] }[] }>(config: C): C {
  const places = config.places.map((place) => {
    const aliases = regionAliases(place.codes);
    return aliases.length === 0 ? place : { ...place, codes: [...place.codes, ...aliases] };
  });
  return { ...config, places };
}
