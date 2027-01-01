/**
 * This package holds five formats of the US warning system. The first is the Valid Time Event Code
 * (P-VTEC) of the NWS. The second is the kinds of the NWS and SAME event codes in the taxonomy of the
 * alert system. The third is the UGC and SAME region codes and the state codes. The fourth is the
 * event codes of the WEA messages. The fifth is the header of a SAME message of the weather radio.
 *
 * The package also holds the origin and the office ids of the NWS, and the rule of the keepalive of the NWS. The README has an example of
 * each format.
 */

export {
  fromNwsCode,
  fromPhenomenon,
  fromSameCode,
  hasVtec,
  isTestEvent,
  kindOfEvent,
  MARINE_PHENOMENA,
  NAME_ALIASES,
  NWS_ALERT_KINDS,
  NWS_KINDS,
  NWS_NOT_SENT,
  PHENOMENA,
  resolveKind,
  SAME_CODES,
  SAME_KINDS,
  SIGNIFICANCE,
  type EventCode,
  type Hazard,
  type KindFacts,
  type ResolvedKind,
  VTEC_KINDS,
} from "./kinds.ts";
export {
  containingCodes,
  COUNTRY_SAME,
  countyUgcOfSame,
  isSameCode,
  isUgcCode,
  marineZoneOfSame,
  parseSameLocation,
  sameOfCountyUgc,
  sameOfMarineZone,
  stateCode,
  stateOfSame,
  stateOfUgc,
  type SameLocation,
  ugcRegionCodes,
} from "./codes.ts";
export { DEFAULT_END_PARAMETER, defaultEnd, type DefaultEnd, type EndFacts } from "./end.ts";
export { isKeepalive, KEEPALIVE_MAX_AGE_MS, keepaliveCheck } from "./keepalive.ts";
export { NWS_API_SOURCE, NWS_ORIGIN, nwsEvent, US_COVERAGE, US_REGIONS, vtecOffice } from "./nws.ts";
export {
  parseSameHeader,
  SAME_END,
  SAME_START,
  sameIssuedAt,
  type SameHeader,
  voteSameHeader,
} from "./same.ts";
export { statesOf } from "./watch.ts";
export { WEA_EVENT_CODES, WEA_PARAMETER } from "./wea.ts";
export {
  eventNumberText,
  eventSpan,
  formatVtec,
  formatVtecTime,
  mainVtec,
  NATIONAL_NUMBERS,
  parseVtec,
  parseVtecTime,
  vtecEventKey,
  vtecKey,
  vtecKeys,
  vtecYear,
  type Vtec,
  type VtecClass,
  type VtecEvent,
  type VtecMessage,
} from "./vtec.ts";
