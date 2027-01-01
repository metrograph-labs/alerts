/**
 * This package holds five formats of the US warning system. The first is the Valid Time Event Code
 * (P-VTEC) of the NWS. The second is the kinds of the NWS and SAME event codes in the taxonomy of the
 * alert system. The third is the UGC and SAME region codes and the state codes. The fourth is the
 * event codes of the WEA messages. The fifth is the header of a SAME message of the weather radio.
 *
 * The package also holds the origin and the office ids of the NWS, and the rule of the keepalive of the NWS. The NWS API source, the CAP sources,
 * the IEM source and the weather radio source use these functions.
 */

export {
  EVENT_CODES,
  fromEventCode,
  fromEventName,
  fromPhenomenon,
  hasVtec,
  NAME_ALIASES,
  NWS_ALERT_KINDS,
  NWS_KINDS,
  NWS_NOT_SENT,
  PHENOMENA,
  resolveKind,
  SAME_KINDS,
  sameEventCode,
  SIGNIFICANCE,
  STAGE_WORDS,
  type EventCode,
  type Hazard,
  type KindFacts,
  type ResolvedKind,
  VTEC_KINDS,
} from "./kinds.ts";
export {
  containingCodes,
  countyUgcOfSame,
  FIRE_ZONE_PHENOMENA,
  isSameCode,
  isUgcCode,
  parseSameLocation,
  sameOfCountyUgc,
  stateCode,
  stateOfCode,
  stateOfSame,
  stateOfUgc,
  type SameLocation,
  ugcRegionCodes,
} from "./codes.ts";
export { DEFAULT_END_PARAMETER, defaultEnd, kindSpan, type DefaultEnd, type EndFacts } from "./end.ts";
export { isKeepalive, KEEPALIVE_AWIPS_ID, KEEPALIVE_CLOCK_MARGIN_MS, KEEPALIVE_MAX_AGE_MS, keepaliveCheck } from "./keepalive.ts";
export { NWS_API_SOURCE, NWS_ORIGIN, nwsEvent, US_COVERAGE, US_REGIONS, VTEC_OFFICES, vtecOffice } from "./nws.ts";
export {
  parseSameHeader,
  SAME_END,
  SAME_MAX_LOCATIONS,
  SAME_ORIGINATORS,
  SAME_START,
  sameIssuedAt,
  type SameHeader,
  voteSameHeader,
} from "./same.ts";
export { statesOf } from "./watch.ts";
export { WEA_EVENT_CODES, WEA_PARAMETER } from "./wea.ts";
export {
  ADDED_AREA_SPAN,
  CLOSING_ACTIONS,
  eventSpan,
  formatVtec,
  formatVtecTime,
  mainVtec,
  NO_TIME,
  parseVtec,
  REFERENCE_SPAN,
  vtecEventKey,
  vtecKey,
  vtecTime,
  vtecYear,
  type Vtec,
  type VtecClass,
  type VtecEvent,
  type VtecMessage,
} from "./vtec.ts";
