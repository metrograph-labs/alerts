/**
 * The codes of the US states, the District of Columbia and the territories. A SAME code and a FIPS code name a state by its FIPS
 * code. A UGC code names it by its postal code. The match of the places and the NWS formats read these maps.
 */
import type { RegionCode } from "./contracts.ts";

/**
 * The FIPS codes of the states, the District of Columbia and the territories, by their postal codes. Micronesia (`FM`), the
 * Marshall Islands (`MH`) and Palau (`PW`) are countries in free association with the US. They have such codes, and the NWS
 * office of Guam sends their alerts.
 */
export const STATE_FIPS: Readonly<Record<string, string>> = {
  AL: "01",
  AK: "02",
  AZ: "04",
  AR: "05",
  CA: "06",
  CO: "08",
  CT: "09",
  DE: "10",
  DC: "11",
  FL: "12",
  GA: "13",
  HI: "15",
  ID: "16",
  IL: "17",
  IN: "18",
  IA: "19",
  KS: "20",
  KY: "21",
  LA: "22",
  ME: "23",
  MD: "24",
  MA: "25",
  MI: "26",
  MN: "27",
  MS: "28",
  MO: "29",
  MT: "30",
  NE: "31",
  NV: "32",
  NH: "33",
  NJ: "34",
  NM: "35",
  NY: "36",
  NC: "37",
  ND: "38",
  OH: "39",
  OK: "40",
  OR: "41",
  PA: "42",
  RI: "44",
  SC: "45",
  SD: "46",
  TN: "47",
  TX: "48",
  UT: "49",
  VT: "50",
  VA: "51",
  WA: "53",
  WV: "54",
  WI: "55",
  WY: "56",
  AS: "60",
  FM: "64",
  GU: "66",
  MH: "68",
  MP: "69",
  PW: "70",
  PR: "72",
  UM: "74",
  VI: "78",
};

/** The postal codes of the states and the territories, by their FIPS codes. */
export const STATE_POSTAL: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(STATE_FIPS).map(([postal, fips]) => [fips, postal]));

/** The smallest FIPS code of a territory. The codes of the states and the District of Columbia are smaller. */
const FIRST_TERRITORY_FIPS = 60;

/**
 * The postal codes of the US territories, and of the three countries in free association. Some sources code a territory as a
 * country, for example GDELT and the FIPS 10-4 codes. Thus `watchedStates` gives no territory.
 */
export const US_TERRITORIES: ReadonlySet<string> = new Set(Object.entries(STATE_FIPS).flatMap(([postal, fips]) => (Number(fips) >= FIRST_TERRITORY_FIPS ? [postal] : [])));

const UGC = /^([A-Z]{2})[CZ]\d{3}$/;
const SAME = /^\d(\d{2})\d{3}$/;
const FIPS = /^(\d{2})(?:\d{3})?$/;
const SUBDIVISION = /^US-([A-Z]{2})$/;

/**
 * This function gives the postal code of the state of a region code, or `undefined`. It is the one rule of the alert system for the state of
 * a code. It does not read the case of the letters or the spaces at the ends.
 *
 * - A `state` code gives its state.
 * - A `ugc` code and a `ugc-fire` code give the state of their zone or county.
 * - A `same` code gives the state of its county, or its full state.
 * - A `fips` code of two or five digits gives its state.
 * - An `iso3166` code of a subdivision, for example `US-KS`, gives its state.
 * - A marine zone, a country, a code with a different form and a code of a different system give `undefined`.
 */
export function stateOfCode({ system, code }: RegionCode): string | undefined {
  const text = code.trim().toUpperCase();
  const known = (postal: string | undefined): string | undefined => (postal !== undefined && Object.hasOwn(STATE_FIPS, postal) ? postal : undefined);
  const ofFips = (fips: string | undefined): string | undefined => (fips === undefined ? undefined : STATE_POSTAL[fips]);
  switch (system) {
    case "state":
      return known(text);
    case "ugc":
    case "ugc-fire":
      return known(UGC.exec(text)?.[1]);
    case "same":
      return ofFips(SAME.exec(text)?.[1]);
    case "fips":
      return ofFips(FIPS.exec(text)?.[1]);
    case "iso3166":
      return known(SUBDIVISION.exec(text)?.[1]);
    default:
      return undefined;
  }
}
