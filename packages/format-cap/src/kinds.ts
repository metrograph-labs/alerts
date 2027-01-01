/**
 * The kinds of the CAP messages of each alerting authority. The NWS tables of `format-nws` know the events of the NWS
 * family. The other authorities name their events in their own languages, so this module reads their event codes.
 *
 * - The OASIS Event Terms List gives one code for each event term. The WMO hub of CAP feeds writes it in each message, as
 *   the event code `OET:v1.2`.
 * - The CAP profile of MeteoAlarm writes the awareness type of each warning as a parameter, for example `10; rain`.
 * - The name of the event decides when no code is known and it is the name of an OASIS term. Then the CAP category of the message decides.
 *
 * The table of the OASIS terms comes from "Event Terms List for Use with the Common Alerting Protocol Version 1.2",
 * Committee Note 01 of 19 November 2020: https://docs.oasis-open.org/emergency/cap-etl/v1.2/cap-etl-v1.2.html.
 * Copyright OASIS Open 2020. All Rights Reserved. The file `NOTICE.md` of the repository has the notice of OASIS. The table gives a code of the taxonomy of the system for each term.
 */

import type { CapInfo } from "./read.ts";

/** The name of the event code of the OASIS Event Terms List 1.2. The numbers of version 1.0 are different. */
export const OET_VERSION = "OET:v1.2";

/** One term of the OASIS Event Terms List. */
export interface OetTerm {
  /** The name of the term in the list, in lower case. */
  readonly name: string;
  /**
   * The code of the taxonomy of the term. The value `null` marks a term that names no hazard, for example `other event` or
   * `practice`. Then the CAP category of the message decides.
   */
  readonly kind: string | null;
}

/** The terms of the OASIS Event Terms List 1.2, by their codes. */
export const OET_TERMS: Readonly<Record<string, OetTerm>> = {
  "OET-000": { name: "other event", kind: null },
  "OET-001": { name: "active shooter situation", kind: "security.active-threat" },
  "OET-002": { name: "administrative activity", kind: null },
  "OET-003": { name: "air hazard", kind: "transport.air.hazard-weather" },
  "OET-004": { name: "air quality", kind: "env.air-quality" },
  "OET-005": { name: "air search", kind: "rescue.search-and-rescue" },
  "OET-006": { name: "air stagnation", kind: "env.air-stagnation" },
  "OET-007": { name: "aircraft crash", kind: "transport.air.accident" },
  "OET-008": { name: "aircraft incident", kind: "transport.air.accident" },
  "OET-009": { name: "airport closure", kind: "transport.air.disruption" },
  "OET-010": { name: "airspace closure", kind: "transport.air.disruption" },
  "OET-011": { name: "airspace restriction", kind: "transport.air.notam" },
  "OET-012": { name: "ambulance", kind: "health" },
  "OET-013": { name: "animal disease", kind: "health.animal-disease" },
  "OET-014": { name: "animal feed", kind: "health" },
  "OET-015": { name: "animal health", kind: "health.animal-disease" },
  "OET-016": { name: "arctic outflow", kind: "met.cold" },
  "OET-017": { name: "ashfall", kind: "geo.volcano.ashfall" },
  "OET-018": { name: "avalanche", kind: "geo.avalanche" },
  "OET-019": { name: "aviation hazard", kind: "transport.air" },
  "OET-020": { name: "aviation security", kind: "security" },
  "OET-021": { name: "beach hazard", kind: "met.beach-hazards" },
  "OET-022": { name: "biological", kind: "cbrne.biological" },
  "OET-023": { name: "blizzard", kind: "met.winter.blizzard" },
  "OET-024": { name: "blood supply", kind: "health" },
  "OET-025": { name: "blowing dust", kind: "met.blowing-dust" },
  "OET-026": { name: "blowing snow", kind: "met.winter" },
  "OET-027": { name: "blue-green algae", kind: "env.water.harmful-algal-bloom" },
  "OET-028": { name: "bomb threat", kind: "security" },
  "OET-029": { name: "bridge closure", kind: "transport.road" },
  "OET-030": { name: "bridge collapse", kind: "infra.structure.collapse" },
  "OET-031": { name: "building collapse", kind: "infra.structure.collapse" },
  "OET-032": { name: "building structure hazard", kind: "infra.structure" },
  "OET-033": { name: "bush fire", kind: "fire.wildfire" },
  "OET-034": { name: "cable service issue", kind: "infra.telecom.outage" },
  "OET-035": { name: "canal", kind: "infra" },
  "OET-036": { name: "chemical fire", kind: "cbrne.hazardous-materials" },
  "OET-037": { name: "chemical hazard", kind: "cbrne.hazardous-materials" },
  "OET-038": { name: "child abduction", kind: "security.child-abduction" },
  "OET-039": { name: "civil", kind: "security.civil-unrest" },
  "OET-040": { name: "civil protest", kind: "security.civil-unrest" },
  "OET-041": { name: "coal gas", kind: "infra.gas" },
  "OET-042": { name: "coastal flood", kind: "met.flood.coastal" },
  "OET-043": { name: "cold", kind: "met.cold" },
  "OET-044": { name: "cold weather", kind: "met.cold" },
  "OET-045": { name: "communications service disruption", kind: "infra.telecom.outage" },
  "OET-046": { name: "contagious disease", kind: "health.outbreak" },
  "OET-047": { name: "contaminated water", kind: "env.water.drinking-advisory" },
  "OET-048": { name: "contamination", kind: "cbrne" },
  "OET-049": { name: "criminal activity", kind: "security.crime" },
  "OET-050": { name: "cybercrime threat", kind: "cyber" },
  "OET-051": { name: "cyclone", kind: "met.tropical" },
  "OET-052": { name: "dam break", kind: "infra.dam.failure" },
  "OET-053": { name: "dam issue", kind: "infra.dam" },
  "OET-054": { name: "dangerous animal", kind: "safety.wildlife" },
  "OET-055": { name: "dangerous person threat", kind: "security.active-threat" },
  "OET-056": { name: "debris flow", kind: "geo.debris-flow" },
  "OET-057": { name: "demonstration", kind: "security.civil-unrest" },
  "OET-058": { name: "dense fog", kind: "met.fog" },
  "OET-059": { name: "dense smoke", kind: "env.smoke" },
  "OET-060": { name: "diesel fuel issue", kind: "infra.fuel" },
  "OET-061": { name: "disease", kind: "health" },
  "OET-062": { name: "disease outbreak", kind: "health.outbreak" },
  "OET-063": { name: "drought", kind: "met.drought" },
  "OET-064": { name: "drug safety", kind: "safety.recall.drug" },
  "OET-065": { name: "drug supply", kind: "health.drug-shortage" },
  "OET-066": { name: "dust storm", kind: "met.dust-storm" },
  "OET-067": { name: "dyke break", kind: "met.flood" },
  "OET-068": { name: "earthquake", kind: "geo.earthquake" },
  "OET-069": { name: "electronic infrastructure", kind: "infra" },
  "OET-070": { name: "emergency responder incident", kind: "safety" },
  "OET-071": { name: "emergency responder threat", kind: "safety" },
  "OET-072": { name: "emergency support facilities incident", kind: "infra" },
  "OET-073": { name: "emergency support services incident", kind: "infra" },
  "OET-074": { name: "emergency telephone outage", kind: "infra.telecom.911-outage" },
  "OET-075": { name: "environmental issue", kind: "env" },
  "OET-076": { name: "explosion threat", kind: "cbrne.explosion" },
  "OET-077": { name: "falling object", kind: "safety" },
  "OET-078": { name: "fire", kind: "fire" },
  "OET-079": { name: "flash flood", kind: "met.flood.flash" },
  "OET-080": { name: "flash freeze", kind: "met.freeze" },
  "OET-081": { name: "flood", kind: "met.flood" },
  "OET-082": { name: "fog", kind: "met.fog" },
  "OET-083": { name: "food contamination", kind: "safety.recall.food" },
  "OET-084": { name: "food safety", kind: "safety.recall.food" },
  "OET-085": { name: "food supply", kind: "infra.supply-chain.food" },
  "OET-086": { name: "forest fire", kind: "fire.wildfire" },
  "OET-087": { name: "freeze", kind: "met.freeze" },
  "OET-088": { name: "freezing drizzle", kind: "met.winter.freezing-rain" },
  "OET-089": { name: "freezing rain", kind: "met.winter.freezing-rain" },
  "OET-090": { name: "freezing spray", kind: "met.marine.freezing-spray" },
  "OET-091": { name: "frost", kind: "met.frost" },
  "OET-092": { name: "fuel issue", kind: "infra.fuel" },
  "OET-093": { name: "geophysical issue", kind: "geo" },
  "OET-094": { name: "grass fire", kind: "fire.wildfire" },
  "OET-095": { name: "hail", kind: "met.thunderstorm" },
  "OET-096": { name: "hazardous seas", kind: "met.marine.hazardous-seas" },
  "OET-097": { name: "health issue", kind: "health" },
  "OET-098": { name: "heat", kind: "met.heat" },
  "OET-099": { name: "heating oil issue", kind: "infra.fuel" },
  "OET-100": { name: "high seas", kind: "met.marine.hazardous-seas" },
  "OET-101": { name: "high surf", kind: "met.surf" },
  "OET-102": { name: "high tide", kind: "met.flood.coastal" },
  "OET-103": { name: "high water", kind: "met.flood" },
  "OET-104": { name: "home crime", kind: "security.crime" },
  "OET-105": { name: "humidity issue", kind: "met" },
  "OET-106": { name: "hurricane", kind: "met.tropical.hurricane" },
  "OET-107": { name: "ice", kind: "met.winter" },
  "OET-108": { name: "ice pressure issue", kind: "met.marine" },
  "OET-109": { name: "ice storm", kind: "met.winter.ice-storm" },
  "OET-110": { name: "iceberg", kind: "met.marine" },
  "OET-111": { name: "industrial crime", kind: "security.crime" },
  "OET-112": { name: "industrial facility", kind: "safety" },
  "OET-113": { name: "industrial fire", kind: "fire.structure" },
  "OET-114": { name: "infrastructure", kind: "infra" },
  "OET-115": { name: "internet service", kind: "infra.internet.outage" },
  "OET-116": { name: "lake effect snow", kind: "met.winter.lake-effect-snow" },
  "OET-117": { name: "lake wind", kind: "met.wind.lake" },
  "OET-118": { name: "landline service", kind: "infra.telecom.outage" },
  "OET-119": { name: "landslide", kind: "geo.landslide" },
  "OET-120": { name: "law enforcement", kind: "security.law-enforcement" },
  "OET-121": { name: "levee break", kind: "met.flood" },
  "OET-122": { name: "lightning", kind: "met.lightning" },
  "OET-123": { name: "limited visibility", kind: "met.fog" },
  "OET-124": { name: "low tide", kind: "met.marine.low-water" },
  "OET-125": { name: "low water", kind: "met.marine.low-water" },
  "OET-126": { name: "low water pressure", kind: "infra.water" },
  "OET-127": { name: "meteoroid", kind: "geo.fireball" },
  "OET-128": { name: "meteorological issue", kind: "met" },
  "OET-129": { name: "missile threat", kind: "security.air-raid" },
  "OET-130": { name: "missing person(s)", kind: "security.missing-person" },
  "OET-131": { name: "mobile communication", kind: "infra.telecom.outage" },
  "OET-132": { name: "monsoon", kind: "met" },
  "OET-133": { name: "mudslide", kind: "geo.debris-flow" },
  "OET-134": { name: "natural gas", kind: "infra.gas" },
  "OET-135": { name: "network message notification", kind: null },
  "OET-136": { name: "nuclear power plant", kind: "cbrne.nuclear-plant" },
  "OET-137": { name: "oil leak", kind: "env.spill" },
  "OET-138": { name: "oil spill", kind: "env.spill" },
  "OET-139": { name: "over water search", kind: "rescue.search-and-rescue" },
  "OET-140": { name: "overland flood", kind: "met.flood.areal" },
  "OET-141": { name: "overland search", kind: "rescue.search-and-rescue" },
  "OET-142": { name: "pipeline rupture", kind: "infra.gas.pipeline-incident" },
  "OET-143": { name: "plant health issue", kind: "env.pest-quarantine" },
  "OET-144": { name: "potable water", kind: "env.water.drinking-advisory" },
  "OET-145": { name: "power outage", kind: "infra.power.outage" },
  "OET-146": { name: "power utility", kind: "infra.power" },
  "OET-147": { name: "practice", kind: null },
  "OET-148": { name: "product safety", kind: "safety.recall.consumer-product" },
  "OET-149": { name: "public facility", kind: "infra" },
  "OET-150": { name: "public health", kind: "health" },
  "OET-151": { name: "public service issue", kind: "infra" },
  "OET-152": { name: "public transit issue", kind: "transport.transit.service-alert" },
  "OET-153": { name: "pyroclastic flow", kind: "geo.volcano.eruption" },
  "OET-154": { name: "radiation", kind: "cbrne.radiological" },
  "OET-155": { name: "radio transmitter", kind: "infra.telecom" },
  "OET-156": { name: "radioactive material release", kind: "cbrne.radiological" },
  "OET-157": { name: "radiological fire", kind: "cbrne.radiological" },
  "OET-158": { name: "railway issue", kind: "transport.rail" },
  "OET-159": { name: "rain", kind: "met.rain" },
  "OET-160": { name: "rapid ice closing of water passage", kind: "transport.sea" },
  "OET-161": { name: "red tide", kind: "env.water.harmful-algal-bloom" },
  "OET-162": { name: "rescue", kind: "rescue" },
  "OET-163": { name: "retail crime issue", kind: "security.crime" },
  "OET-164": { name: "rip current issue", kind: "met.rip-current" },
  "OET-165": { name: "road closure", kind: "transport.road" },
  "OET-166": { name: "road issue", kind: "transport.road" },
  "OET-167": { name: "road vehicle accident", kind: "transport.road.incident" },
  "OET-168": { name: "rogue waves", kind: "met.marine.hazardous-seas" },
  "OET-169": { name: "safety", kind: "safety" },
  "OET-170": { name: "sandstorm", kind: "met.dust-storm" },
  "OET-171": { name: "satellite debris", kind: "geo.space-debris" },
  "OET-172": { name: "satellite service", kind: "infra.telecom" },
  "OET-173": { name: "school bus issue", kind: "transport.road" },
  "OET-174": { name: "school closing", kind: "civic.school-closure" },
  "OET-175": { name: "school lockdown", kind: "security.active-threat" },
  "OET-176": { name: "search event", kind: "rescue.search-and-rescue" },
  "OET-177": { name: "security", kind: "security" },
  "OET-178": { name: "sewer", kind: "env.water.sewage-overflow" },
  "OET-179": { name: "shoreline threat", kind: "met.beach-hazards" },
  "OET-180": { name: "sinkhole", kind: "geo.subsidence" },
  "OET-181": { name: "sleet", kind: "met.winter.weather" },
  "OET-182": { name: "snow", kind: "met.winter.weather" },
  "OET-183": { name: "snowstorm", kind: "met.winter.storm" },
  "OET-184": { name: "space debris", kind: "geo.space-debris" },
  "OET-185": { name: "space weather", kind: "geo.space-weather" },
  "OET-186": { name: "squall", kind: "met.wind" },
  "OET-187": { name: "storm", kind: "met.severe-weather" },
  "OET-188": { name: "storm drain", kind: "infra.water" },
  "OET-189": { name: "storm surge", kind: "met.surge" },
  "OET-190": { name: "structure fire", kind: "fire.structure" },
  "OET-191": { name: "swells", kind: "met.marine.hazardous-seas" },
  "OET-192": { name: "telephone", kind: "infra.telecom.outage" },
  "OET-193": { name: "terrorist incident", kind: "security.terrorism" },
  "OET-194": { name: "thunderstorm", kind: "met.thunderstorm" },
  "OET-195": { name: "tornadic waterspout", kind: "met.tornado" },
  "OET-196": { name: "tornado", kind: "met.tornado" },
  "OET-197": { name: "toxic plume", kind: "cbrne.hazardous-materials" },
  "OET-198": { name: "toxic spill", kind: "cbrne.hazardous-materials" },
  "OET-199": { name: "traffic", kind: "transport.road" },
  "OET-200": { name: "transportation", kind: "transport" },
  "OET-201": { name: "tropical depression", kind: "met.tropical" },
  "OET-202": { name: "tropical storm", kind: "met.tropical.storm" },
  "OET-203": { name: "tsunami", kind: "geo.tsunami" },
  "OET-204": { name: "typhoon", kind: "met.tropical.typhoon" },
  "OET-205": { name: "ultraviolet", kind: "env.uv" },
  "OET-206": { name: "utility", kind: "infra" },
  "OET-207": { name: "vehicle crime", kind: "security.crime" },
  "OET-208": { name: "volcanic activity", kind: "geo.volcano" },
  "OET-209": { name: "volcanic eruption", kind: "geo.volcano.eruption" },
  "OET-210": { name: "volcanic lahar", kind: "geo.volcano" },
  "OET-211": { name: "volcanic lava", kind: "geo.volcano.eruption" },
  "OET-212": { name: "waste management", kind: "infra" },
  "OET-213": { name: "water", kind: null },
  "OET-214": { name: "water main break", kind: "infra.water.outage" },
  "OET-215": { name: "waterspout", kind: "met.tornado" },
  "OET-216": { name: "weather", kind: "met" },
  "OET-217": { name: "wildfire", kind: "fire.wildfire" },
  "OET-218": { name: "wind", kind: "met.wind" },
  "OET-219": { name: "wind change", kind: "met.wind" },
  "OET-220": { name: "wind chill", kind: "met.cold.wind-chill" },
  "OET-221": { name: "wind shear", kind: "transport.air.hazard-weather" },
  "OET-222": { name: "winter storm", kind: "met.winter.storm" },
  "OET-223": { name: "winter weather", kind: "met.winter.weather" },
};

/**
 * The code of the taxonomy for each awareness type of the CAP profile of MeteoAlarm, by the name of the type in lower
 * case. A message writes the number and the name, for example `6; low-temperature`. The map reads the name.
 */
export const METEOALARM_KINDS: Readonly<Record<string, string>> = {
  wind: "met.wind",
  "snow-ice": "met.winter",
  thunderstorm: "met.thunderstorm",
  fog: "met.fog",
  "high-temperature": "met.heat",
  "low-temperature": "met.cold",
  coastalevent: "met.flood.coastal",
  "forest-fire": "fire.weather",
  avalanches: "geo.avalanche",
  rain: "met.rain",
  flooding: "met.flood",
  "rain-flood": "met.flood",
};

/** The name of the parameter of the awareness type in the CAP profile of MeteoAlarm. */
export const METEOALARM_TYPE = "awareness_type";

/** A kind that an event code of a message gives, with the code that gave it. */
export interface CodedKind {
  /** The code of the taxonomy. */
  readonly code: string;
  /** The code of the message that gave the kind, for example `OET:v1.2 OET-218` or `awareness_type 10; rain`. */
  readonly from: string;
}

/** The facts that `codedKind` found in one info block. A code that the tables do not know is in `unknown`. */
export interface CodedKinds {
  readonly kind?: CodedKind;
  /** Each event code or awareness type of the block that the tables do not know, as the message has it. */
  readonly unknown: readonly string[];
}

/** This function gives the name of the awareness type of MeteoAlarm in lower case. For example, the value `10; rain` gives `rain`. */
export function meteoalarmTypeName(value: string): string {
  const at = value.indexOf(";");
  return (at < 0 ? value : value.slice(at + 1)).trim().toLowerCase();
}

/** This function gives the form of a name that the map compares. The form has lower case, one space between two words, and no `s` of a plural. An optional plural, `person(s)`, is a plural. */
const comparedName = (name: string): string =>
  name
    .toLowerCase()
    .replaceAll("(s)", "s")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")
    .join(" ")
    .replace(/(?<=[^s])s$/, "");

/** The kind of each OASIS term that names a hazard, by its compared name. */
const TERM_KINDS: ReadonlyMap<string, string> = new Map(Object.values(OET_TERMS).flatMap(({ name, kind }) => (kind === null ? [] : [[comparedName(name), kind] as const])));

/**
 * This function gives the kind of an event whose name is the name of an OASIS term, for example `Landslides`. The case and a plural `s`
 * have no effect. A different name gives `undefined`.
 */
export const termKind = (event: string | undefined): string | undefined => (event === undefined ? undefined : TERM_KINDS.get(comparedName(event)));

/**
 * This function finds the kind of an info block from its event codes. The first OASIS term with a known code wins.
 * When no term is known, the first awareness type of MeteoAlarm wins. The function ignores the event codes of other systems, for example the codes of
 * the NWS. It gives each OASIS code and each awareness type that its tables do not know.
 */
export function codedKind(info: Pick<CapInfo, "eventCodes" | "parameters">): CodedKinds {
  const unknown: string[] = [];
  let kind: CodedKind | undefined;
  for (const pair of info.eventCodes) {
    const list = pair.valueName.trim().toLowerCase();
    if (!/^oet:v\d/.test(list)) continue;
    const value = pair.value.trim().toUpperCase();
    const code = list === OET_VERSION.toLowerCase() && Object.hasOwn(OET_TERMS, value) ? OET_TERMS[value]?.kind : undefined;
    if (code === undefined) unknown.push(`${pair.valueName.trim()} ${pair.value.trim()}`);
    else if (code !== null) kind ??= { code, from: `${OET_VERSION} ${value}` };
  }
  for (const pair of info.parameters) {
    if (pair.valueName.trim() !== METEOALARM_TYPE) continue;
    const name = meteoalarmTypeName(pair.value);
    const code = Object.hasOwn(METEOALARM_KINDS, name) ? METEOALARM_KINDS[name] : undefined;
    if (code === undefined) unknown.push(`${METEOALARM_TYPE} ${pair.value.trim()}`);
    else kind ??= { code, from: `${METEOALARM_TYPE} ${pair.value.trim()}` };
  }
  return kind === undefined ? { unknown } : { kind, unknown };
}
