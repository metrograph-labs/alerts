/**
 * A labelled set of news items for the comparison of two readers. Each item is synthetic: this project wrote each title,
 * and no item names a real person, a real place or a real event. The set has the usual cases and the hard cases. A hard
 * case is an old event, a film, a drill, a game or a word with a second meaning. An event with no word of the free rules
 * is a hard case too.
 *
 * A score on this set tells if a reader works. It does not tell the hit rate on real news.
 */
import type { LabelledItem } from "./compare.ts";
import type { NewsItem } from "./item.ts";

/** The time of each item of the set. */
export const LABELLED_TIME: number = Date.UTC(2026, 11, 2, 12, 0, 0);

const EVENTS: readonly (readonly [kind: string, title: string])[] = [
  ["met.flood", "Rising floodwater cuts off two villages in the lower valley"],
  ["met.flood", "River burst its banks overnight, dozens leave their homes"],
  ["met.flood.flash", "Flash flooding traps drivers on a county road, crews on the way"],
  ["met.tornado", "Tornado touches down east of a farm town, barns destroyed"],
  ["met.tropical", "Hurricane makes landfall on the south coast with severe damage"],
  ["met.winter.storm", "Blizzard closes the mountain highway, hundreds of cars stuck"],
  ["met.heat", "Heat wave enters its fifth day, hospitals report a rise in patients"],
  ["geo.earthquake", "Strong earthquake shakes the coast, buildings damaged"],
  ["geo.tsunami", "Tsunami reaches the island harbor after an offshore quake, residents move uphill"],
  ["geo.volcano.eruption", "Volcano eruption sends an ash cloud over the northern district"],
  ["geo.landslide", "Landslide buries a road after days of rain, two missing"],
  ["fire.wildfire", "Wildfire jumps the river, evacuation of the west side starts"],
  ["fire.structure", "Apartment fire in the old quarter, ten injured"],
  ["security.civil-unrest", "Riot spreads through the port district, shops closed after looting"],
  ["security.active-threat", "Police search for a gunman after a shooting at a mall"],
  ["infra.power.outage", "Power outage leaves half of the city in the dark, operator gives no time of repair"],
  ["infra.water.outage", "Water main break empties the pipes of three suburbs"],
  ["infra.internet.outage", "Internet outage hits the whole province after a cable cut"],
  ["infra.structure.collapse", "Bridge collapse on the ring road, rescue in progress"],
  ["cbrne.hazardous-materials", "Chemical spill at a rail yard, hazmat crews close the area"],
  ["cbrne.explosion", "Explosion at a depot heard across the town, several trapped"],
  ["health.outbreak", "Outbreak of a stomach infection closes four schools"],
  ["env.water.drinking-advisory", "Boil water notice for the entire township after a failed test"],
  ["transport.rail.accident", "Derailment of a passenger train, dozens injured"],
  // Hard: no word of the free rules names the event.
  ["infra.power.outage", "Lights out across the borough as a substation fails"],
  ["fire.wildfire", "Flames race through dry hills toward homes"],
];

const OTHERS: readonly string[] = [
  "A bakery opens a second shop downtown",
  "Council approves the budget for the new library",
  "Quarterly profit of a shoe maker rises",
  "Ten recipes for a cold evening",
  "Museum shows paintings of the sea",
  // Hard: a past event, a drill, a film, a game, or a word with a second meaning.
  "Town marks the anniversary of the great flood of a century ago",
  "Twenty years ago an earthquake changed the harbor for ever",
  "New disaster movie has a tornado and a talking dog",
  "Schools hold an earthquake drill next week",
  "Game review: build a city and survive the volcano",
  "Opinion: a flood of tourists changes the old town",
  "Striker on fire: three goals in a wild game",
  "Shares crash after an avalanche of sell orders",
  "Protest song tops the charts for a third week",
  "How to prepare a kit for a power outage",
  "Scientists explain how a tsunami starts",
];

const itemOf = (id: string, title: string): NewsItem => ({ id, title, url: `https://news.example/${id}`, published: LABELLED_TIME - 60_000, feed: "labelled" });

/** The labelled set. An item with no event has the kind `null`. */
export const LABELLED_ITEMS: readonly LabelledItem[] = [
  ...EVENTS.map(([kind, title], index) => ({ item: itemOf(`event-${String(index + 1)}`, title), kind })),
  ...OTHERS.map((title, index) => ({ item: itemOf(`other-${String(index + 1)}`, title), kind: null })),
];
