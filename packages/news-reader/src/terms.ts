/**
 * The default data of the free rules: a term table for each kind code and a short list of hazard tone words. This
 * module holds only data. The rules in `rules.ts` read a table that the caller gives, so a caller can use its own table.
 *
 * This project wrote these short lists. They do not come from a lexicon with a license.
 */
import type { RulesConfig, TermTable, ToneList } from "./rules.ts";

/** The default term table: for each kind code, its terms and the weight of each term. A term can have more than one word. */
export const DEFAULT_TERMS: TermTable = {
  "met.flood": [["flood", 2], ["flooding", 2], ["floodwater", 2], ["river burst", 3], ["levee", 1], ["inundated", 2]],
  "met.flood.flash": [["flash flood", 4], ["flash flooding", 4]],
  "met.tornado": [["tornado", 4], ["twister", 3], ["funnel cloud", 2]],
  "met.tropical": [["hurricane", 3], ["typhoon", 3], ["tropical storm", 3], ["cyclone", 3], ["landfall", 2]],
  "met.winter.storm": [["blizzard", 3], ["winter storm", 3], ["ice storm", 3], ["heavy snow", 2]],
  "met.heat": [["heat wave", 3], ["heatwave", 3], ["extreme heat", 3]],
  "met.wind.high": [["high wind", 2], ["gale", 2], ["windstorm", 3]],
  "geo.earthquake": [["earthquake", 4], ["quake", 3], ["tremor", 2], ["aftershock", 2], ["magnitude", 1]],
  "geo.tsunami": [["tsunami", 4], ["tidal wave", 2]],
  "geo.volcano.eruption": [["eruption", 3], ["erupts", 3], ["volcano", 2], ["lava", 2], ["ash cloud", 2]],
  "geo.landslide": [["landslide", 4], ["mudslide", 4], ["rockslide", 3]],
  "fire.wildfire": [["wildfire", 4], ["bushfire", 4], ["forest fire", 3], ["brush fire", 3], ["blaze", 1]],
  "fire.structure": [["building fire", 3], ["house fire", 3], ["apartment fire", 3]],
  "safety.evacuation": [["evacuate", 3], ["evacuation", 3], ["evacuated", 3]],
  "safety.shelter-in-place": [["shelter in place", 4], ["stay indoors", 3]],
  "security.civil-unrest": [["riot", 3], ["unrest", 2], ["protest", 1], ["clashes", 2], ["looting", 3]],
  "security.armed-conflict": [["airstrike", 4], ["shelling", 4], ["missile", 3], ["troops", 1], ["offensive", 1]],
  "security.active-threat": [["active shooter", 5], ["gunman", 3], ["shooting", 2], ["stabbing", 2]],
  "security.terrorism": [["terror attack", 4], ["terrorist", 3], ["bombing", 3]],
  "infra.power.outage": [["power outage", 4], ["blackout", 3], ["without power", 3], ["power cut", 3]],
  "infra.water.outage": [["water outage", 4], ["water main break", 3], ["no running water", 3]],
  "infra.internet.outage": [["internet outage", 4], ["network outage", 3]],
  "infra.structure.collapse": [["bridge collapse", 4], ["building collapse", 4], ["collapsed", 2]],
  "cbrne.hazardous-materials": [["chemical spill", 4], ["gas leak", 3], ["toxic", 2], ["hazmat", 4]],
  "cbrne.explosion": [["explosion", 3], ["blast", 2], ["exploded", 3]],
  "health.outbreak": [["outbreak", 3], ["epidemic", 3], ["cases rise", 2], ["infections", 1]],
  "env.air-quality.smoke": [["smoke", 1], ["haze", 1], ["air quality", 2]],
  "env.water.drinking-advisory": [["boil water", 4], ["do not drink", 3]],
  "transport.rail.accident": [["derailment", 4], ["derailed", 4], ["train crash", 4]],
  "transport.air.accident": [["plane crash", 4], ["crash landing", 3], ["emergency landing", 2]],
};

/**
 * The default hazard tone list: words that make an item sound like an emergency, each with its weight. A tone word
 * names no kind. The tone helps the rules to tell a report of an event from a story about a past event.
 */
export const DEFAULT_TONE: ToneList = [
  ["breaking", 2],
  ["urgent", 2],
  ["emergency", 2],
  ["warning", 1],
  ["dead", 2],
  ["killed", 2],
  ["injured", 2],
  ["missing", 1],
  ["trapped", 2],
  ["rescue", 1],
  ["damage", 1],
  ["destroyed", 2],
  ["closed", 1],
  ["now", 1],
  ["anniversary", -2],
  ["years ago", -2],
  ["review", -1],
  ["movie", -2],
  ["game", -1],
  ["drill", -1],
];

/** The default configuration of the free rules: the default term table and tone list, with their limits. */
export const DEFAULT_RULES: RulesConfig = { terms: DEFAULT_TERMS, tone: DEFAULT_TONE, minKind: 2, flagAt: 3, half: 6 };
