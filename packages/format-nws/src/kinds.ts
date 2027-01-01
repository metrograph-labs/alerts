/**
 * The kinds of the NWS messages in the taxonomy of the alert system.
 *
 * A kind is a calculation from tables. The VTEC phenomenon gives the hazard, and the VTEC significance gives the stage.
 *
 * There are two systems of event codes with three letters, and they do not agree. In the SAME codes (47 CFR 11.31), `LEW` is the Law
 * Enforcement Warning. In the codes of the NWS, `LEW` is the Lake Effect Snow Warning (`LE.W`). Thus each system has its own table
 * and its own function: `fromSameCode` and `fromNwsCode`.
 *
 * This package is the home of the tables. Each source of NWS or SAME messages imports them from here.
 */

import { UNKNOWN_KIND, type Kind, type Significance } from "@mark1russell7/alerts";
import { mainVtec, type Vtec } from "./vtec.ts";

/** One hazard of the taxonomy: its dotted code and its plain name. */
export interface Hazard {
  /** The dotted code, for example `met.tornado`. The first part is a CAP category of the system. */
  readonly code: string;
  readonly label: string;
}

/** One event code: a hazard and, when the code gives it, the stage. */
export interface EventCode extends Hazard {
  readonly significance?: Significance;
}

/**
 * The VTEC phenomena, as hazards of the taxonomy. The base is the list of NWS Directive 10-1703. The NWS added some phenomena later,
 * and the list of an older edition does not have them. The rows `BH`, `CW`, `DU`, `EC`, `RP`, `SQ` and `XH` are in the archive of
 * the real alerts at the Iowa Environmental Mesonet (`packages/rates/data/rates.json`).
 */
export const PHENOMENA: Readonly<Record<string, Hazard>> = {
  AF: { code: "geo.volcano.ashfall", label: "Ashfall" },
  AS: { code: "env.air-stagnation", label: "Air Stagnation" },
  BH: { code: "met.beach-hazards", label: "Beach Hazards" },
  BW: { code: "met.marine.brisk-wind", label: "Brisk Wind" },
  BZ: { code: "met.winter.blizzard", label: "Blizzard" },
  CF: { code: "met.flood.coastal", label: "Coastal Flood" },
  CW: { code: "met.cold", label: "Cold Weather" },
  DF: { code: "geo.debris-flow", label: "Debris Flow" },
  DS: { code: "met.dust-storm", label: "Dust Storm" },
  DU: { code: "met.blowing-dust", label: "Blowing Dust" },
  EC: { code: "met.cold.extreme", label: "Extreme Cold" },
  EH: { code: "met.heat.extreme", label: "Excessive Heat" },
  EW: { code: "met.wind.extreme", label: "Extreme Wind" },
  FA: { code: "met.flood.areal", label: "Areal Flood" },
  FF: { code: "met.flood.flash", label: "Flash Flood" },
  FG: { code: "met.fog", label: "Dense Fog" },
  FL: { code: "met.flood.river", label: "Flood" },
  FR: { code: "met.frost", label: "Frost" },
  FW: { code: "fire.weather", label: "Fire Weather" },
  FZ: { code: "met.freeze", label: "Freeze" },
  GL: { code: "met.marine.gale", label: "Gale" },
  HF: { code: "met.marine.hurricane-force-wind", label: "Hurricane Force Wind" },
  HT: { code: "met.heat", label: "Heat" },
  HU: { code: "met.tropical.hurricane", label: "Hurricane" },
  HW: { code: "met.wind.high", label: "High Wind" },
  HY: { code: "met.flood.hydrologic", label: "Hydrologic" },
  HZ: { code: "met.freeze.hard", label: "Hard Freeze" },
  IS: { code: "met.winter.ice-storm", label: "Ice Storm" },
  LE: { code: "met.winter.lake-effect-snow", label: "Lake Effect Snow" },
  LO: { code: "met.marine.low-water", label: "Low Water" },
  LS: { code: "met.flood.lakeshore", label: "Lakeshore Flood" },
  LW: { code: "met.wind.lake", label: "Lake Wind" },
  MA: { code: "met.marine.special", label: "Special Marine" },
  MF: { code: "met.marine.fog", label: "Marine Dense Fog" },
  MH: { code: "geo.volcano.ashfall-marine", label: "Marine Ashfall" },
  MS: { code: "env.smoke.marine", label: "Marine Dense Smoke" },
  RB: { code: "met.marine.small-craft.rough-bar", label: "Small Craft for Rough Bar" },
  RP: { code: "met.rip-current", label: "Rip Current" },
  SC: { code: "met.marine.small-craft", label: "Small Craft" },
  SE: { code: "met.marine.hazardous-seas", label: "Hazardous Seas" },
  SI: { code: "met.marine.small-craft.wind", label: "Small Craft for Winds" },
  SM: { code: "env.smoke", label: "Dense Smoke" },
  SQ: { code: "met.winter.snow-squall", label: "Snow Squall" },
  SR: { code: "met.marine.storm", label: "Storm" },
  SS: { code: "met.surge", label: "Storm Surge" },
  SU: { code: "met.surf", label: "High Surf" },
  SV: { code: "met.thunderstorm.severe", label: "Severe Thunderstorm" },
  SW: { code: "met.marine.small-craft.seas", label: "Small Craft for Hazardous Seas" },
  TO: { code: "met.tornado", label: "Tornado" },
  TR: { code: "met.tropical.storm", label: "Tropical Storm" },
  TS: { code: "geo.tsunami", label: "Tsunami" },
  TY: { code: "met.tropical.typhoon", label: "Typhoon" },
  UP: { code: "met.marine.freezing-spray.heavy", label: "Heavy Freezing Spray" },
  WC: { code: "met.cold.wind-chill", label: "Wind Chill" },
  WI: { code: "met.wind", label: "Wind" },
  WS: { code: "met.winter.storm", label: "Winter Storm" },
  WW: { code: "met.winter.weather", label: "Winter Weather" },
  XH: { code: "met.heat.extreme", label: "Extreme Heat" },
  ZF: { code: "met.fog.freezing", label: "Freezing Fog" },
  ZR: { code: "met.winter.freezing-rain", label: "Freezing Rain" },
  ZY: { code: "met.marine.freezing-spray", label: "Freezing Spray" },
};

/** The phenomena of the marine products. Their alerts name marine zones. The phenomenon `MH` is the ashfall on the water. */
export const MARINE_PHENOMENA = ["BW", "GL", "HF", "LO", "MA", "MF", "MH", "MS", "RB", "SC", "SE", "SI", "SR", "SW", "UP", "ZY"] as const;

/** The VTEC significance letters, as stages. */
export const SIGNIFICANCE: Readonly<Record<string, Significance>> = {
  W: "warning",
  A: "watch",
  Y: "advisory",
  S: "statement",
  O: "outlook",
  F: "outlook",
  N: "statement",
};

/** The words of the stages in the event names, for example `Warning` in `Tornado Warning`. */
export const STAGE_WORDS: Readonly<Record<Significance, string>> = {
  warning: "Warning",
  watch: "Watch",
  advisory: "Advisory",
  statement: "Statement",
  outlook: "Outlook",
  observation: "Observation",
};

const code = (hazard: string, label: string, significance?: Significance): EventCode =>
  significance === undefined ? { code: hazard, label } : { code: hazard, label, significance };

/**
 * The names of the events that do not follow the pattern of hazard and stage. The NWS gives the areal floods and the river floods
 * one name, and the warning of the fire weather is the Red Flag Warning.
 */
const EXACT_NAMES: Readonly<Record<string, string>> = {
  "FA.W": "Flood Warning",
  "FA.A": "Flood Watch",
  "FA.Y": "Flood Advisory",
  "FW.W": "Red Flag Warning",
  "RB.Y": "Small Craft Advisory for Rough Bar",
  "SI.Y": "Small Craft Advisory for Winds",
  "SW.Y": "Small Craft Advisory for Hazardous Seas",
};

/** This function calculates the event code of a phenomenon and a significance, for example `TO` and `W`. The label is the name that the NWS uses. */
export function fromPhenomenon(phenomenon: string, significance: string): EventCode | undefined {
  const hazard = Object.hasOwn(PHENOMENA, phenomenon) ? PHENOMENA[phenomenon] : undefined;
  const stage = Object.hasOwn(SIGNIFICANCE, significance) ? SIGNIFICANCE[significance] : undefined;
  if (hazard === undefined || stage === undefined) return undefined;
  return { code: hazard.code, label: EXACT_NAMES[`${phenomenon}.${significance}`] ?? `${hazard.label} ${STAGE_WORDS[stage]}`, significance: stage };
}

/** The SAME event codes that are one phenomenon and one significance of the VTEC. The table of the phenomena gives their rows. */
const SAME_PHENOMENA: Readonly<Record<string, string>> = {
  TOR: "TO.W", TOA: "TO.A", SVR: "SV.W", SVA: "SV.A", FFW: "FF.W", FFS: "FF.S",
  HWW: "HW.W", HWA: "HW.A", EWW: "EW.W", HUW: "HU.W", HUA: "HU.A", TRW: "TR.W", TRA: "TR.A", SSW: "SS.W", SSA: "SS.A",
  TSW: "TS.W", TSA: "TS.A", WSW: "WS.W", WSA: "WS.A", BZW: "BZ.W", SQW: "SQ.W", CFW: "CF.W", CFA: "CF.A", DSW: "DS.W", SMW: "MA.W",
};

/** This function gives the rows of `SAME_PHENOMENA`. A name with no phenomenon is a fault of the table, so the function throws. */
const phenomenonRows = (): [string, EventCode][] =>
  Object.entries(SAME_PHENOMENA).map(([same, pair]) => {
    const [phenomenon = "", significance = ""] = pair.split(".");
    const event = fromPhenomenon(phenomenon, significance);
    if (event === undefined) throw new Error(`the phenomenon ${pair} of ${same} is not in the table`);
    return [same, event];
  });

/**
 * The SAME event codes (47 CFR 11.31), and the codes `SQW` and `TST` that the NWS sends in the same field.
 *
 * The flood codes give the broad kind `met.flood`, because one SAME code stands for more than one VTEC event. The NWS sends `FFA` also with a
 * Flood Watch (`FA.A`), and `FLW` with an areal flood and with a river flood.
 */
export const SAME_CODES: Readonly<Record<string, EventCode>> = {
  ...Object.fromEntries(phenomenonRows()),
  // Weather, with a code that has no phenomenon or more than one
  SVS: code("met.severe-weather", "Severe Weather Statement", "statement"),
  FFA: code("met.flood", "Flash Flood Watch", "watch"),
  FLW: code("met.flood", "Flood Warning", "warning"),
  FLA: code("met.flood", "Flood Watch", "watch"),
  FLS: code("met.flood", "Flood Statement", "statement"),
  HLS: code("met.tropical", "Hurricane Local Statement", "statement"),
  SPS: code("met.special", "Special Weather Statement", "statement"),
  // Geophysical
  AVW: code("geo.avalanche", "Avalanche Warning", "warning"),
  AVA: code("geo.avalanche", "Avalanche Watch", "watch"),
  EQW: code("geo.earthquake", "Earthquake Warning", "warning"),
  VOW: code("geo.volcano.eruption", "Volcano Warning", "warning"),
  FRW: code("fire.wildfire", "Fire Warning", "warning"),
  // Civil and non-weather
  EAN: code("safety.national-emergency", "Emergency Action Notification", "warning"),
  CDW: code("safety.civil-danger", "Civil Danger Warning", "warning"),
  CEM: code("safety.civil-emergency", "Civil Emergency Message"),
  EVI: code("safety.evacuation", "Evacuation Immediate", "warning"),
  SPW: code("safety.shelter-in-place", "Shelter in Place Warning", "warning"),
  LAE: code("safety.local-emergency", "Local Area Emergency"),
  HMW: code("cbrne.hazardous-materials", "Hazardous Materials Warning", "warning"),
  NUW: code("cbrne.nuclear-plant", "Nuclear Power Plant Warning", "warning"),
  RHW: code("cbrne.radiological", "Radiological Hazard Warning", "warning"),
  LEW: code("security.law-enforcement", "Law Enforcement Warning", "warning"),
  BLU: code("security.blue-alert", "Blue Alert"),
  CAE: code("security.child-abduction", "Child Abduction Emergency"),
  MEP: code("security.missing-person", "Missing and Endangered Persons"),
  TOE: code("infra.telecom.911-outage", "911 Telephone Outage Emergency"),
  // Tests and messages of the systems
  TST: code("system.test", "Test Message"),
  RWT: code("system.test", "Required Weekly Test"),
  RMT: code("system.test", "Required Monthly Test"),
  NPT: code("system.test", "National Periodic Test"),
  NAT: code("system.test", "National Audible Test"),
  NST: code("system.test", "National Silent Test"),
  DMO: code("system.test", "Practice/Demo Warning"),
  ADR: code("system.admin", "Administrative Message"),
  NMN: code("system.admin", "Network Message Notification"),
};

/**
 * The NWS codes with a row of their own: the statements and the outlook with no P-VTEC string. They are not a phenomenon and a
 * significance, and they are not SAME codes.
 */
export const NWS_CODES: Readonly<Record<string, EventCode>> = {
  AQA: code("env.air-quality", "Air Quality Alert", "advisory"),
  HWO: code("met.outlook", "Hazardous Weather Outlook", "outlook"),
  MWS: code("met.marine.special", "Marine Weather Statement", "statement"),
};

/**
 * The NWS codes that split into a phenomenon and a significance, but that are not such an event. `FRW` is the Fire Warning, and the NWS
 * sends no warning of frost. `SMW` is the Special Marine Warning, and the NWS sends no warning of dense smoke. `SVS` is the
 * statement of a warning of any storm.
 */
const NOT_SPLIT: ReadonlySet<string> = new Set(["FRW", "SMW", "SVS"]);

/**
 * The significance letters that a three-letter event code can end with. The letters `F` (a forecast) and `N` (a synopsis) occur
 * only in a VTEC string. The names of some products end with them, for example `CWF` (the Coastal Waters Forecast). They are no event codes.
 */
const CODE_LETTERS: ReadonlySet<string> = new Set(["W", "A", "Y", "S", "O"]);

/** This function reads a three-letter code in capitals as a phenomenon and a significance, for example `GLW`. */
const splitCode = (upper: string): EventCode | undefined =>
  upper.length === 3 && CODE_LETTERS.has(upper.slice(2)) ? fromPhenomenon(upper.slice(0, 2), upper.slice(2)) : undefined;

/** The NWS codes with two meanings: an event of the VTEC, and the civil message that has the same letters in the SAME codes. */
const TWO_MEANINGS: ReadonlySet<string> = new Set(["LEW"]);

/** This function gives the civil message of an NWS code with two meanings, when the event name is the name of that message. */
function civilMessage(upper: string, name: string | undefined): EventCode | undefined {
  if (name === undefined || !TWO_MEANINGS.has(upper)) return undefined;
  const civil = SAME_CODES[upper];
  return civil !== undefined && nameKey(name) === nameKey(civil.label) ? civil : undefined;
}

/**
 * This function tells if the alerts of an NWS event code carry a P-VTEC string. The NWS API gives a
 * VTEC event the code of its phenomenon and its significance, for example `BZW` for `BZ.W`. The event name decides for a code with
 * two meanings: a Law Enforcement Warning (`LEW`) has no P-VTEC string.
 */
export function hasVtec(nwsCode: string, name?: string): boolean {
  const upper = nwsCode.trim().toUpperCase();
  if (upper === "FRW" || Object.hasOwn(NWS_CODES, upper) || civilMessage(upper, name) !== undefined) return false;
  return splitCode(upper) !== undefined;
}

/**
 * This function gives the event of a SAME event code. It reads only the table of the SAME codes. Thus `BHW` is not a beach hazard: the
 * letters of a SAME code are not a phenomenon and a significance.
 */
export function fromSameCode(value: string): EventCode | undefined {
  const upper = value.trim().toUpperCase();
  return Object.hasOwn(SAME_CODES, upper) ? SAME_CODES[upper] : undefined;
}

/**
 * This function gives the event of an NWS event code. The order is: a row of the NWS, the phenomenon and the significance, a SAME code. The NWS
 * uses the letters of the SAME codes for its civil messages. `name` is the event name of the message. It decides for a code with two
 * meanings: `LEW` is the Lake Effect Snow Warning, or the Law Enforcement Warning when the message has that name.
 */
export function fromNwsCode(value: string, name?: string): EventCode | undefined {
  const upper = value.trim().toUpperCase();
  const own = Object.hasOwn(NWS_CODES, upper) ? NWS_CODES[upper] : civilMessage(upper, name);
  return own ?? (NOT_SPLIT.has(upper) ? undefined : splitCode(upper)) ?? fromSameCode(upper);
}

/** The kind of each test code of the tables. */
const TEST_KIND = "system.test";

/** This function tells if a SAME or NWS event code is a test of a system, for example `RWT`. A demo (`DMO`) is a test too. */
export const isTestEvent = (value: string): boolean => fromSameCode(value)?.code === TEST_KIND;

/** This function gives the kind of an event, with its label. An event with no stage gives a kind with no significance. */
export const kindOfEvent = ({ code: kind, significance, label }: EventCode): Kind => (significance === undefined ? { code: kind, label } : { code: kind, significance, label });

/**
 * This function gives a SAME value as an event code in capitals. The NWS writes the value `NWS` when a message has no SAME code.
 * That value and an empty text are no code, and they give `undefined`.
 */
export function sameEventCode(value: string): string | undefined {
  const upper = value.trim().toUpperCase();
  return upper === "" || upper === "NWS" ? undefined : upper;
}

/**
 * The other names of some events: names that do not follow the pattern of hazard and stage. The NWS
 * gives one name to the river floods and the areal floods, so these names give the broad code. The
 * tsunami warning centers send a statement with no VTEC as `Tsunami Information`.
 */
export const NAME_ALIASES: Readonly<Record<string, EventCode>> = {
  "flood warning": code("met.flood", "Flood Warning", "warning"),
  "flood watch": code("met.flood", "Flood Watch", "watch"),
  "flood advisory": code("met.flood", "Flood Advisory", "advisory"),
  "flood statement": code("met.flood", "Flood Statement", "statement"),
  "tsunami information": code("geo.tsunami", "Tsunami Information", "statement"),
};

/** This function gives the codes of some rows, sorted and each one time. */
const codesOf = (rows: readonly Hazard[]): readonly string[] => [...new Set(rows.map((row) => row.code))].sort();

/**
 * The taxonomy codes of the VTEC phenomena: the kinds of a source of VTEC events. A SAME code with no VTEC phenomenon, for
 * example a civil emergency, is not in this list.
 */
export const VTEC_KINDS: readonly string[] = codesOf(Object.values(PHENOMENA));

/** The taxonomy codes of the SAME event codes (47 CFR 11.31): the kinds of a source that gives only a SAME code. */
export const SAME_KINDS: readonly string[] = codesOf(Object.values(SAME_CODES));

/**
 * The taxonomy codes of each row of the tables: the phenomena, the event codes and the names. This list has each code that a
 * source of this package can give. It has no code that no row gives. Thus a gap of a kind with no row stays visible.
 */
export const NWS_KINDS: readonly string[] = codesOf([...Object.values(PHENOMENA), ...Object.values(SAME_CODES), ...Object.values(NWS_CODES), ...Object.values(NAME_ALIASES)]);

/**
 * The codes of the tables that the CAP messages of the NWS do not have, each with its reason. A source of these messages does
 * not claim them. A claim of a kind that a source does not send hides a gap of the coverage.
 */
export const NWS_NOT_SENT: Readonly<Record<string, string>> = {
  "geo.debris-flow": "The list of the event types of the NWS API has no debris flow.",
  "safety.national-emergency": "The list of the event types of the NWS API has no Emergency Action Notification. This message comes from FEMA.",
  "security.missing-person": "The list of the event types of the NWS API has no message for a missing and endangered person.",
};

/** The taxonomy codes that the CAP messages of the NWS can have: the kinds of the NWS API and of the NOAA Weather Wire Service. */
export const NWS_ALERT_KINDS: readonly string[] = NWS_KINDS.filter((kind) => !Object.hasOwn(NWS_NOT_SENT, kind));

/** This function gives an event name in the form of the index: lower case, and one space between the words. */
const nameKey = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The index of the event names, in lower case. The order is: the names of the phenomena, the names of the tables of event
 * codes, the aliases. A phenomenon has its exact name and its name by the pattern, for example `Areal Flood Warning`. The first row of
 * a name wins, but an alias replaces it.
 */
const NAMES: ReadonlyMap<string, EventCode> = (() => {
  const index = new Map<string, EventCode>();
  const add = (event: EventCode): void => {
    const name = nameKey(event.label);
    if (!index.has(name)) index.set(name, event);
  };
  for (const [phenomenon, hazard] of Object.entries(PHENOMENA)) {
    for (const letter of CODE_LETTERS) {
      const event = fromPhenomenon(phenomenon, letter);
      if (event?.significance === undefined) continue;
      add(event);
      add({ ...event, label: `${hazard.label} ${STAGE_WORDS[event.significance]}` });
    }
  }
  for (const event of [...Object.values(SAME_CODES), ...Object.values(NWS_CODES)]) add(event);
  for (const [name, event] of Object.entries(NAME_ALIASES)) index.set(name, event);
  return index;
})();

/** This function gives the event code of an event name, for example `Tornado Warning`. */
export function fromEventName(name: string): EventCode | undefined {
  return NAMES.get(nameKey(name));
}

/** The facts of a message that give its kind. */
export interface KindFacts {
  /** The VTEC strings of the message, in parts. */
  readonly vtec?: readonly Vtec[];
  /** The NWS event code, for example `TOW` or `SPS`. */
  readonly nwsCode?: string;
  /** The SAME event code, for example `TOR`. The value `NWS` means "no SAME code". */
  readonly sameCode?: string;
  /** The event name that the source gives, for example `Tornado Warning`. */
  readonly name?: string;
}

/** The kind of a message. The value `known` is true if a table knew the kind. */
export interface ResolvedKind {
  readonly kind: Kind;
  readonly known: boolean;
}

/**
 * This function calculates the kind of a message. The order is: the main VTEC, the NWS code, the
 * SAME code, the event name. The label of the kind is the name that the source gives, when it gives one.
 */
export function resolveKind(facts: KindFacts): ResolvedKind {
  const vtec = mainVtec(facts.vtec ?? []);
  const sameCode = facts.sameCode === undefined ? undefined : sameEventCode(facts.sameCode);
  const found =
    (vtec === undefined ? undefined : fromPhenomenon(vtec.phenomenon, vtec.significance)) ??
    (facts.nwsCode === undefined ? undefined : fromNwsCode(facts.nwsCode, facts.name)) ??
    (sameCode === undefined ? undefined : fromSameCode(sameCode)) ??
    (facts.name === undefined ? undefined : fromEventName(facts.name));
  const label = facts.name !== undefined && facts.name.trim() !== "" ? facts.name.trim() : (found?.label ?? "Unknown event");
  if (found === undefined) return { kind: { code: UNKNOWN_KIND, label }, known: false };
  return { kind: kindOfEvent({ ...found, label }), known: true };
}
