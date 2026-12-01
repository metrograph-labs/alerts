/**
 * The map function of the NDW source. NDW is the national road data portal of the Netherlands. The fetch gives two kinds
 * of body. The body of the counts holds the count of the valid records of each group in one situation publication. The
 * map gives one indicator reading for each measure of it: the count of a group, and the count of all valid records. The
 * body of one record gives one report: the module `record.ts` maps it.
 *
 * The series `nl` of each measure holds the counts of the whole country, with the code of the Netherlands as its area. Since
 * AL-211, each province also has a series of each measure. The ISO 3166-2 code of the province, for example `NL-ZH`, is
 * the id and the area of the series. A rise of the accidents, the obstructions or the closures tells of a disruption of the roads, for
 * example in a storm. A rise in one province tells of a local disruption that the count of the country hides.
 */

import { Problems, type IndicatorArea, type Instant, type MapResult, type Observation, type Reading } from "@mark1russell7/alerts";
import { RECORD_GROUPS, type RecordGroup } from "@mark1russell7/alerts-format-datex";
import { isRecord } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";

import { NDW_COUNTRY, NDW_LICENSE, SOURCE_ID } from "./ids.ts";
import { PROVINCE_CODES } from "./province.ts";
import { isRecordBody, mapRecord } from "./record.ts";

export { NDW_COUNTRY, NDW_LICENSE, NDW_ORIGIN, SOURCE_ID } from "./ids.ts";

/** The id of the one series of each measure: the whole country. */
export const SERIES = "nl";

/** The area of each reading: the Netherlands, by its ISO 3166-1 code. */
export const NDW_AREA: IndicatorArea = { type: "code", system: "iso3166-1", code: "NL" };

/** The unit of each value: a count of situation records. */
export const RECORD_UNIT = "{record}";

/** The id of the measure of all valid records. */
export const ALL_RECORDS = "records";

/** The id of the measure of each group. The group `other` has no measure of its own: the measure of all records counts it. */
export const GROUP_MEASURES: Readonly<Record<Exclude<RecordGroup, "other">, string>> = {
  accident: "accidents",
  congestion: "congestion",
  obstruction: "obstructions",
  closure: "closures",
  works: "works",
  conditions: "conditions",
};

/** The count of the valid records of each group, with `other`. */
export type GroupCounts = Readonly<Record<RecordGroup, number>>;

/**
 * The counts of the valid records of each group in each province, and of the records in no province. A record with no
 * location is in no province.
 */
export interface ProvinceCounts {
  /** The counts of each province, by its ISO 3166-2 code, for example `NL-ZH`. */
  readonly provinces: Readonly<Record<string, GroupCounts>>;
  readonly unplaced: GroupCounts;
}

/** The fields of the body of one publication, in their order. A body of a fetch before AL-211 has no `provinces` and no `unplaced`. */
export const COUNT_FIELDS = ["published", "country", "license", "records", "groups", "unreal", "faults", "provinces", "unplaced"] as const;

/** The body of one publication. */
export interface CountBody {
  /** The time of the publication, in ISO 8601 with milliseconds. */
  readonly published: string;
  readonly country: string;
  readonly license: string;
  /** The count of all valid records. */
  readonly records: number;
  readonly groups: GroupCounts;
  /** The count of the situations with an information status that is not `real`. */
  readonly unreal: number;
  /** The count of the records that the reader cannot read. */
  readonly faults: number;
  /** The counts of each province of `PROVINCE_CODES`, in that order. Each list has one count for each group of `RECORD_GROUPS`, in that order. */
  readonly provinces?: Readonly<Record<string, readonly number[]>>;
  /** The counts of the records in no province, one for each group of `RECORD_GROUPS`, in that order. */
  readonly unplaced?: readonly number[];
}

/** This function gives the counts of the groups as a list in the order of `RECORD_GROUPS`. */
const countList = (groups: GroupCounts): number[] => RECORD_GROUPS.map((group) => groups[group]);

/**
 * This function gives the body of one publication: the JSON text of the fields of `COUNT_FIELDS`, in that order. The groups
 * keep the order of `RECORD_GROUPS`. With no counts of the provinces, the body has no `provinces` and no `unplaced`. A
 * province that is not in `regions` gets a count of 0 for each group.
 */
export function countBody(published: Instant, country: string, groups: GroupCounts, unreal: number, faults: number, regions?: ProvinceCounts): string {
  const ordered = Object.fromEntries(RECORD_GROUPS.map((group) => [group, groups[group]])) as unknown as GroupCounts;
  const records = RECORD_GROUPS.reduce((total, group) => total + groups[group], 0);
  const provinces =
    regions === undefined
      ? {}
      : {
          provinces: Object.fromEntries(PROVINCE_CODES.map((code) => [code, regions.provinces[code] === undefined ? RECORD_GROUPS.map(() => 0) : countList(regions.provinces[code])])),
          unplaced: countList(regions.unplaced),
        };
  const body: CountBody = { published: new Date(published).toISOString(), country, license: NDW_LICENSE, records, groups: ordered, unreal, faults, ...provinces };
  return JSON.stringify(body);
}

/** This function gives the time of the publication of a body, or `undefined` for a body that is not one publication. */
export function publishedOf(body: string): Instant | undefined {
  try {
    const fields: unknown = JSON.parse(body);
    if (!isRecord(fields) || typeof fields["published"] !== "string") return undefined;
    const time = Date.parse(fields["published"]);
    return Number.isFinite(time) && new Date(time).toISOString() === fields["published"] ? time : undefined;
  } catch {
    return undefined;
  }
}

/** This function tells if a value is a count: a whole number of 0 or more. */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** This function maps one observation. It does not throw. A body that it does not understand gives a fatal problem. */
export function mapObservation(observation: Observation): MapResult {
  try {
    return mapOrThrow(observation);
  } catch (error) {
    return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
  }
}

/** This function maps one observation, and can throw. `mapObservation` catches each error. */
function mapOrThrow(observation: Observation): MapResult {
  let fields: unknown;
  try {
    fields = JSON.parse(observation.body);
  } catch {
    return { reports: [], problems: [{ path: "", message: "the body is not JSON", fatal: true }] };
  }
  if (isRecordBody(fields)) return mapRecord(observation, fields);
  if (!isRecord(fields) || !isRecord(fields["groups"])) {
    return { reports: [], problems: [{ path: "", message: "the observation is not the counts of one publication of NDW", fatal: true }] };
  }
  const problems = new Problems();
  const at = publishedOf(observation.body);
  if (at === undefined) problems.add("published", `the value ${JSON.stringify(fields["published"])} is not a time in ISO 8601: the map gives no reading`, "fatal");
  if (fields["country"] !== NDW_COUNTRY) problems.add("country", `the country ${JSON.stringify(fields["country"])} is not ${NDW_COUNTRY}: the map gives no reading`, "fatal");
  if (fields["license"] !== NDW_LICENSE) problems.add("license", "the license is not the license of NDW: the map gives no reading", "fatal");
  const groups = fields["groups"];
  for (const group of RECORD_GROUPS) {
    if (!isCount(groups[group])) problems.add(`groups.${group}`, `the value ${JSON.stringify(groups[group])} is not a count: the map gives no reading`, "fatal");
  }
  const records = fields["records"];
  const sum = RECORD_GROUPS.reduce((total, group) => total + (isCount(groups[group]) ? groups[group] : 0), 0);
  if (!isCount(records) || records !== sum) problems.add("records", `the count of all records ${JSON.stringify(records)} is not the sum of the groups ${String(sum)}: the map gives no reading`, "fatal");
  if (problems.fatal > 0 || at === undefined || !isCount(records)) return { reports: [], problems: problems.list };
  // A record that the reader cannot read is not in a count. Thus a count is low by the count of the faults.
  if (isCount(fields["faults"]) && fields["faults"] > 0) problems.add("faults", `${String(fields["faults"])} records of the publication have a fault: the counts do not hold them`);

  const readingsOf = (series: string, area: IndicatorArea, counts: Readonly<Record<string, number>>, total: number): Reading[] => [
    { source: SOURCE_ID, measure: ALL_RECORDS, series, at, value: total, area, observation: observation.id },
    ...Object.entries(GROUP_MEASURES).map(([group, measure]): Reading => ({ source: SOURCE_ID, measure, series, at, value: counts[group] as number, area, observation: observation.id })),
  ];
  const readings = readingsOf(SERIES, NDW_AREA, groups as Record<string, number>, records);
  if (fields["provinces"] === undefined && fields["unplaced"] === undefined) return { reports: [], problems: problems.list, readings };
  const provinces = provinceCountsOf(fields["provinces"], fields["unplaced"], groups as Record<string, number>);
  if (typeof provinces === "string") {
    problems.add("provinces", `${provinces}: the map gives no reading of a province`);
    return { reports: [], problems: problems.list, readings };
  }
  for (const [code, counts] of provinces) readings.push(...readingsOf(code, provinceArea(code), counts, RECORD_GROUPS.reduce((total, group) => total + (counts[group] ?? 0), 0)));
  return { reports: [], problems: problems.list, readings };
}

/** This function gives the area of the readings of a province: its ISO 3166-2 code in the system `iso3166` of the places. */
export function provinceArea(code: string): IndicatorArea {
  return { type: "code", system: "iso3166", code };
}

/** This function reads a list of one count for each group of `RECORD_GROUPS`, or gives `undefined`. */
function groupsOfList(value: unknown): Record<string, number> | undefined {
  if (!Array.isArray(value) || value.length !== RECORD_GROUPS.length || !value.every(isCount)) return undefined;
  return Object.fromEntries(RECORD_GROUPS.map((group, index) => [group, value[index] as number]));
}

/**
 * This function reads the counts of the provinces of a body. It gives the counts of each province of `PROVINCE_CODES`,
 * in that order, or the reason of a refusal. For each group, the sum of the provinces and of `unplaced` must be the count
 * of the country.
 */
function provinceCountsOf(value: unknown, unplacedValue: unknown, country: Readonly<Record<string, number>>): [string, Record<string, number>][] | string {
  if (!isRecord(value)) return "the counts of the provinces are not an object";
  const unknown = Object.keys(value).filter((code) => !PROVINCE_CODES.includes(code));
  if (unknown.length > 0) return `the provinces ${unknown.join(", ")} are not provinces of the Netherlands`;
  const unplaced = groupsOfList(unplacedValue);
  if (unplaced === undefined) return "the counts of the records in no province are not a list of a count for each group";
  const provinces: [string, Record<string, number>][] = [];
  for (const code of PROVINCE_CODES) {
    const counts = groupsOfList(value[code]);
    if (counts === undefined) return `the counts of the province ${code} are not a list of a count for each group`;
    provinces.push([code, counts]);
  }
  for (const group of RECORD_GROUPS) {
    const sum = provinces.reduce((total, [, counts]) => total + (counts[group] ?? 0), unplaced[group] ?? 0);
    if (sum !== country[group]) return `the sum ${String(sum)} of the group ${group} in the provinces and in no province is not the count ${String(country[group])} of the country`;
  }
  return provinces;
}
