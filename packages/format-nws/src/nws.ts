/**
 * The facts of the NWS as an authority of the alert system. These facts are the origin of its messages, the coverage of
 * the US warning system and the office ids of its VTEC strings. The module also gives the event code of a message.
 */

import type { Area, Report, SourceId } from "@mark1russell7/alerts";
import { sameEventCode } from "./kinds.ts";

/**
 * The origin of each NWS message, in each source. The NWS API, IPAWS, IEM and the weather radio give
 * copies of the NWS messages. The core counts the copies of one origin as one voice of the event.
 */
export const NWS_ORIGIN = "nws";

/**
 * The id of the NWS API source. A source package does not import another source package. Thus each source that carries
 * copies of the NWS API messages takes the id from here.
 */
export const NWS_API_SOURCE = "nws-api" as SourceId;

/**
 * The countries and territories of the US warning system, as ISO 3166 codes. The office of Guam sends the alerts of
 * Micronesia (`FM`), the Marshall Islands (`MH`) and Palau (`PW`). An alert of the national feeds with an area that has no readable
 * form goes to each of these regions.
 */
export const US_REGIONS: readonly string[] = ["US", "PR", "GU", "AS", "VI", "MP", "FM", "MH", "PW"];

/** The regions of `US_REGIONS` as areas. The descriptors of the sources use them. */
export const US_COVERAGE: readonly Area[] = US_REGIONS.map((code) => ({ type: "code", system: "iso3166", code }));

/** The forecast offices of the contiguous states, by region. The VTEC id of each one is `K` and its three letters. */
const CONTIGUOUS_OFFICES: readonly string[] = [
  // The Eastern Region
  "AKQ ALY BGM BOX BTV BUF CAE CAR CHS CLE CTP GSP GYX ILM ILN LWX MHX OKX PBZ PHI RAH RLX RNK",
  // The Southern Region, with no San Juan
  "ABQ AMA BMX BRO CRP EPZ EWX FFC FWD HGX HUN JAN JAX KEY LCH LIX LUB LZK MAF MEG MFL MLB MOB MRX OHX OUN SHV SJT TAE TBW TSA",
  // The Central Region
  "ABR APX ARX BIS BOU CYS DDC DLH DMX DTX DVN EAX FGF FSD GID GJT GLD GRB GRR ICT ILX IND IWX JKL LBF LMK LOT LSX MKX MPX MQT OAX PAH PUB RIW SGF TOP UNR",
  // The Western Region
  "BOI BYZ EKA FGZ GGW HNX LKN LOX MFR MSO MTR OTX PDT PIH PQR PSR REV SEW SGX SLC STO TFX TWC VEF",
].flatMap((region) => region.split(" "));

/**
 * The VTEC office of each office id with three letters. The list has the 122 forecast offices of the NWS and the service
 * office of Pago Pago. It also has the national centers that send events with a VTEC string. The office of San Juan has two
 * ids: the NWS uses `SJU`, and IEM uses `JSJ`. The list of the NWS API has two ids for Pago Pago, and IEM uses `STU`.
 */
export const VTEC_OFFICES: ReadonlyMap<string, string> = new Map([
  ...CONTIGUOUS_OFFICES.map((id): [string, string] => [id, `K${id}`]),
  // Anchorage, Fairbanks and Juneau
  ["AFC", "PAFC"],
  ["AFG", "PAFG"],
  ["AJK", "PAJK"],
  // Honolulu and Guam
  ["HFO", "PHFO"],
  ["GUM", "PGUM"],
  // San Juan
  ["JSJ", "TJSJ"],
  ["SJU", "TJSJ"],
  // Pago Pago in American Samoa
  ["PPG", "NSTU"],
  ["STU", "NSTU"],
  // The National Hurricane Center and the Storm Prediction Center
  ["NHC", "KNHC"],
  ["WNS", "KWNS"],
  // The two tsunami warning centers: the National center in Alaska and the Pacific center in Hawaii
  ["AAQ", "PAAQ"],
  ["HEB", "PHEB"],
]);

/**
 * This function gives the VTEC office of an office id with three letters, for example `KTOP` for `TOP`. An id that is not in
 * `VTEC_OFFICES` gives `undefined`. A guess gives a key that no other source has, so the caller reports the unknown id.
 */
export function vtecOffice(id: string): string | undefined {
  return VTEC_OFFICES.get(id);
}

/**
 * This function gives the event code of a message of the NWS. The code is the first SAME code, or else the NWS code, or else
 * the code of the kind. The SAME value `NWS` is not a code.
 */
export function nwsEvent(report: Report): string {
  const same = report.parameters["eventCode.SAME"]?.map(sameEventCode).find((code) => code !== undefined);
  return same ?? report.parameters["eventCode.NationalWeatherService"]?.[0] ?? report.kind.code;
}
