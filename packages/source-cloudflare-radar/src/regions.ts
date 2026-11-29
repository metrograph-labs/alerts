/**
 * The crosswalk of the region codes of Radar (AL-66). Radar names a region of a country by its GeoNames id, and a place
 * names its region by its ISO 3166-2 code. This function gives the GeoNames id of each ISO 3166-2 code, from the data of
 * `@mark1russell7/geo/admin1`. The runtime adds these codes to the codes of a place, as the codes that contain them.
 *
 * @packageDocumentation
 */

import type { RegionCode } from "@mark1russell7/alerts";
import { admin1OfIso3166 } from "@mark1russell7/geo/admin1";
import { COUNTRY_SYSTEM, GEONAMES_SYSTEM } from "./feed.ts";

/**
 * This function gives the GeoNames code of the first-level division of an ISO 3166-2 code, for example `geonames 4273857`
 * for `iso3166 US-KS`. A code of a country, a code of another system or a code with no division gives no code. A code that
 * names two divisions gives the two.
 */
export function geonamesOfRegion(code: RegionCode): RegionCode[] {
  if (code.system !== COUNTRY_SYSTEM || !code.code.includes("-")) return [];
  return admin1OfIso3166(code.code).map((division) => ({ system: GEONAMES_SYSTEM, code: division.geonameId }));
}
