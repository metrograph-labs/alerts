/**
 * The forms of the two region codes of the US warning system. A UGC code of the NWS has the letters of
 * a state, the letter C (a county) or Z (a zone), and three digits, for example `KSZ001`. A SAME code
 * has six digits, for example `020001`. The first digit is a part of the county, and 0 is all of it.
 *
 * A SAME location code (47 CFR 11.31) is `PSSCCC`. `P` is the part of the county. `SS` is the FIPS
 * code of the state, and `CCC` is the FIPS code of the county. `000` is the full state. A UGC code
 * starts with the postal code of its state. Thus a source finds the state of an area from its codes.
 */

import { STATE_FIPS, STATE_POSTAL, stateOfCode, US_TERRITORIES, type RegionCode } from "@mark1russell7/alerts";

const UGC = /^[A-Z]{2}[CZ]\d{3}$/;
const SAME = /^\d{6}$/;

/** This function tells if a text has the form of a UGC code, for example `KSZ001`. The letters are capitals. */
export const isUgcCode = (text: string): boolean => UGC.test(text);

/** This function tells if a text has the form of a SAME code, for example `020001`. */
export const isSameCode = (text: string): boolean => SAME.test(text);

/** The SAME location code of the whole United States (47 CFR 11.31). */
export const COUNTRY_SAME = "000000";

/** The parts of one SAME location code. */
export interface SameLocation {
  /** The part of the county: `0` is the full county, `1` to `9` are its parts. */
  readonly part: string;
  /** The FIPS code of the state, two digits. */
  readonly state: string;
  /** The FIPS code of the county, three digits. `000` is the full state. */
  readonly county: string;
}

/** This function reads a SAME location code. It removes the spaces at the ends. A text that is not six digits gives `undefined`. */
export function parseSameLocation(code: string): SameLocation | undefined {
  const text = code.trim();
  if (!isSameCode(text)) return undefined;
  return { part: text.slice(0, 1), state: text.slice(1, 3), county: text.slice(3) };
}

/**
 * This function gives the postal code of the state of a UGC code, in capitals or not. A marine zone
 * (`GMZ`, `ANZ`) has no state, and a text that is not a UGC code gives `undefined`.
 */
export const stateOfUgc = (code: string): string | undefined => stateOfCode({ system: "ugc", code });

/**
 * The marine areas of the SAME location codes (47 CFR 11.31). The key is the two digits at the place of the state. The value is the
 * first two letters of the UGC code of a marine zone. The last three digits are the number of the zone, for example `077650` for `GMZ650`. A marine area has no state.
 */
export const MARINE_AREAS: Readonly<Record<string, string>> = {
  "57": "PZ", // The Pacific, along the coast of the western states
  "58": "PK", // The Pacific, along Alaska
  "59": "PH", // The Pacific, with the waters of Hawaii
  "61": "PS", // The Pacific, with the waters of American Samoa
  "65": "PM", // The Pacific, with the waters of the Mariana Islands
  "73": "AN", // The Atlantic, north of Currituck Beach Light
  "75": "AM", // The Atlantic, south of Currituck Beach Light, with the Caribbean
  "77": "GM", // The Gulf of Mexico
  "91": "LS", // Lake Superior
  "92": "LM", // Lake Michigan
  "93": "LH", // Lake Huron
  "94": "LC", // Lake St. Clair
  "96": "LE", // Lake Erie
  "97": "LO", // Lake Ontario
  "98": "SL", // The St. Lawrence River
};

const MARINE_NUMBERS: ReadonlyMap<string, string> = new Map(Object.entries(MARINE_AREAS).map(([number, letters]) => [letters, number]));

/** This function gives the UGC code of the marine zone of a SAME location code, for example `GMZ650` for `077650`. Each other code gives `undefined`. */
export function marineZoneOfSame(code: string): string | undefined {
  const location = parseSameLocation(code);
  if (location === undefined || location.county === "000") return undefined;
  const letters = Object.hasOwn(MARINE_AREAS, location.state) ? MARINE_AREAS[location.state] : undefined;
  return letters === undefined ? undefined : `${letters}Z${location.county}`;
}

/** This function gives the SAME location code of a marine zone, for example `077650` for `GMZ650`. It is the reverse of `marineZoneOfSame`. */
export function sameOfMarineZone(code: string): string | undefined {
  const text = code.trim().toUpperCase();
  if (!isUgcCode(text) || text[2] !== "Z") return undefined;
  const number = MARINE_NUMBERS.get(text.slice(0, 2));
  return number === undefined ? undefined : `0${number}${text.slice(3)}`;
}

/**
 * This function gives the SAME code of a county UGC code, for example `020173` for `KSC173`. The number
 * of a county UGC code is the FIPS code of the county. A zone code, or a code with no state, gives `undefined`.
 */
export function sameOfCountyUgc(code: string): string | undefined {
  const text = code.trim().toUpperCase();
  if (!isUgcCode(text) || text[2] !== "C") return undefined;
  const state = STATE_FIPS[stateOfUgc(text) ?? ""];
  return state === undefined ? undefined : `0${state}${text.slice(3)}`;
}

/**
 * This function gives the county UGC code of a SAME location code, for example `KSC173` for `020173`. It is the
 * reverse of `sameOfCountyUgc`. A part of a county (`120173`) gives the code of the full county. A code of a full
 * state (`020000`), a state with no postal code or a text that is not a SAME code gives `undefined`.
 */
export function countyUgcOfSame(code: string): string | undefined {
  const location = parseSameLocation(code);
  if (location === undefined || location.county === "000") return undefined;
  const state = STATE_POSTAL[location.state];
  return state === undefined ? undefined : `${state}C${location.county}`;
}

/** This function gives the postal code of the state of a SAME location code, or `undefined`. */
export const stateOfSame = (code: string): string | undefined => stateOfCode({ system: "same", code });

/** This function gives the postal code of a state in capital letters, or `undefined` for a text that is not a state. */
export const stateCode = (state: string): string | undefined => stateOfCode({ system: "state", code: state });

/** The countries in free association with the US. They are not in ISO 3166-2:US, so they have no code of the form `US-PR`. */
const ASSOCIATED_COUNTRIES: ReadonlySet<string> = new Set(["FM", "MH", "PW"]);

/** This function gives the codes of a county in the other systems. A `fips` code gives its two codes, and a code that is not a county gives none. */
function countyCodes({ system, code }: RegionCode): RegionCode[] {
  const same = system === "ugc" ? sameOfCountyUgc(code) : system === "fips" && code.trim().length === 5 ? `0${code.trim()}` : undefined;
  const ugc = system === "same" ? countyUgcOfSame(code) : system === "fips" && same !== undefined ? countyUgcOfSame(same) : undefined;
  if (system === "fips") return same === undefined || ugc === undefined ? [] : [{ system: "ugc", code: ugc }, { system: "same", code: same }];
  return [...(same === undefined ? [] : [{ system: "same", code: same }]), ...(ugc === undefined ? [] : [{ system: "ugc", code: ugc }])];
}

/**
 * This function gives the codes of the regions that hold all of the region of a code. The code itself is not in the result.
 * The coverage of the sources adds them to the codes of a place. Thus a source of a country covers a place with only a zone code.
 *
 * - A code of a region in a state gives the `state` code of its state (`stateOfCode`).
 * - A state or the District of Columbia gives the `iso3166` codes `US` and its subdivision, for example `US-KS`.
 * - A territory gives its own `iso3166` code (`PR`) and its subdivision (`US-PR`). The sources tell each territory apart from `US`.
 * - A country in free association, for example Palau, gives only its own `iso3166` code.
 * - A county UGC code gives its SAME code. A SAME code of a county, or of a part of a county, gives its county UGC code. A
 *   `fips` code of a county gives the two codes.
 * - A marine zone gives its SAME code, and the SAME code of a marine zone gives its UGC code. They give no state.
 * - A SAME code of a part of a county also gives the SAME code of the full county.
 * - A country and a code of a different system give no code.
 */
export function containingCodes(code: RegionCode): RegionCode[] {
  const state = stateOfCode(code);
  if (state === undefined) {
    const marine = code.system === "ugc" ? sameOfMarineZone(code.code) : code.system === "same" ? marineZoneOfSame(code.code) : undefined;
    return marine === undefined ? [] : [{ system: code.system === "ugc" ? "same" : "ugc", code: marine }];
  }
  const codes: RegionCode[] = code.system === "state" ? [] : [{ system: "state", code: state }];
  codes.push({ system: "iso3166", code: US_TERRITORIES.has(state) ? state : "US" });
  if (code.system !== "iso3166" && !ASSOCIATED_COUNTRIES.has(state)) codes.push({ system: "iso3166", code: `US-${state}` });
  codes.push(...countyCodes(code));
  const location = code.system === "same" ? parseSameLocation(code.code) : undefined;
  if (location !== undefined && location.part !== "0" && location.county !== "000") codes.push({ system: "same", code: `0${location.state}${location.county}` });
  return codes;
}

/**
 * The VTEC phenomena of the products for the NWS fire weather zones: `FW`, the Fire Weather Watch (`FW.A`) and the Red
 * Flag Warning (`FW.W`). The UGC zone codes of these products are fire zone codes (AL-33).
 */
export const FIRE_ZONE_PHENOMENA: ReadonlySet<string> = new Set(["FW"]);

/**
 * This function gives the region codes of a UGC code of an alert from the VTEC phenomena of the alert. A fire zone and a
 * forecast zone can have one code and different outlines, thus the phenomena decide the system.
 *
 * - A county code gives `ugc`.
 * - A zone code gives `ugc-fire` when a phenomenon is in `FIRE_ZONE_PHENOMENA`.
 * - A zone code gives `ugc` when another phenomenon is in the list, or when the list is empty. Thus a mixed list gives the two codes.
 * - A text that is not a UGC code gives an empty list.
 */
export function ugcRegionCodes(code: string, phenomena: Iterable<string>): RegionCode[] {
  const text = code.trim().toUpperCase();
  if (!isUgcCode(text)) return [];
  if (text[2] === "C") return [{ system: "ugc", code: text }];
  let fire = false;
  let other = false;
  for (const phenomenon of phenomena) {
    if (FIRE_ZONE_PHENOMENA.has(phenomenon.trim().toUpperCase())) fire = true;
    else other = true;
  }
  return [...(other || !fire ? [{ system: "ugc", code: text }] : []), ...(fire ? [{ system: "ugc-fire", code: text }] : [])];
}
