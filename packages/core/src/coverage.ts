/**
 * The coverage of each kind at each place. It gives the sources that are up, the count of their
 * independent outside failure domains, and the resources of the cell that they share. It is a pure
 * calculation on the descriptors, the health and the places. It reads no clock.
 *
 * `independent` is the size of the smallest set of outside domains whose faults stop each of the
 * sources. That is a minimum hitting set, and `@mark1russell7/collections/graph` calculates it.
 */
import { minimumHittingSet, type HittingSetChoice } from "@mark1russell7/collections/graph";
import { CONTEXT_KINDS, hasKind, LIFE_SAFETY_KINDS, regionContains } from "./assess.ts";
import type { Coverage, HealthState, Instant, PlaceId, RegionCode, SourceDescriptor, SourceHealth, SourceId, WatchedPlace } from "./contracts.ts";
import { CELL_RESOURCES } from "./contracts.ts";
import { isShape, shapeDistanceKm } from "./shapes.ts";
import { categoryOf, TAXONOMY } from "./taxonomy.ts";

/** The count of independent outside domains that a class of kinds needs. */
export interface CoverageNeed {
  /** The prefixes of the taxonomy codes of the class. */
  readonly kinds: readonly string[];
  readonly required: number;
}

/** The policy of the coverage. */
export interface CoveragePolicy {
  /** The health states in which a source counts for the coverage. */
  readonly up: readonly HealthState[];
  /** The needs of the classes of kinds. The first need whose prefixes have the kind applies. */
  readonly needs: readonly CoverageNeed[];
  /** The count for a kind that no need has. */
  readonly otherwise: number;
  /** The largest count of steps of the search of the hitting set. Absent: the default of the search. */
  readonly maxSteps?: number;
}

/**
 * The first policy. A source counts when it is `healthy` or `slow`. Each life-safety kind needs 2
 * independent domains, so no single outside fault stops it. A kind of context (`CONTEXT_KINDS`) needs none,
 * because its reports reach the digest at most. Each other kind needs 1.
 */
export const DEFAULT_COVERAGE_POLICY: CoveragePolicy = {
  up: ["healthy", "slow"],
  needs: [
    { kinds: LIFE_SAFETY_KINDS, required: 2 },
    { kinds: CONTEXT_KINDS, required: 0 },
  ],
  otherwise: 1,
};

/**
 * The codes of each kind of danger to life, in the order of the taxonomy: each code at or below a code of `LIFE_SAFETY_KINDS`.
 * A category root, for example `cbrne`, is not a kind of danger, thus its codes are in the list and the root is not.
 */
export const DANGER_TO_LIFE_CODES: readonly string[] = Object.keys(TAXONOMY).filter((code) => code.includes(".") && hasKind(LIFE_SAFETY_KINDS, code));

/**
 * This function gives the kinds that the coverage examines at each place, for a list of sources. The list has each kind that
 * a source claims, and each code of `DANGER_TO_LIFE_CODES`. Thus the coverage shows the gap of a kind of danger to life that
 * no source claims.
 *
 * - A prefix of a source stays in the list, also with codes below it. `coverage` examines such a prefix only at the places of
 *   its source. Else a place that an exact source covers shows a gap of the whole prefix.
 * - A kind of the system itself, for example a test message, is not a danger. It is not in the list.
 */
export function coverageKinds(sources: readonly Pick<SourceDescriptor, "kinds" | "exact">[]): string[] {
  const exact = new Set([...sources.flatMap((source) => (source.exact === true ? source.kinds : [])), ...DANGER_TO_LIFE_CODES]);
  const broad = sources.flatMap((source) => (source.exact === true ? [] : source.kinds));
  return [...new Set([...broad, ...exact])].filter((kind) => categoryOf(kind) !== "system");
}

/** What the coverage needs: the sources, their health, the places and the kinds to examine. */
export interface CoverageInput {
  readonly sources: readonly SourceDescriptor[];
  /** The health of the sources. A source with no health is `unknown`. */
  readonly health: readonly SourceHealth[];
  /**
   * The sources that are late against another source, from `lateSources`. A late source does not
   * count, also when its health state is up: its fetches pass, but it does not carry the reports.
   */
  readonly late?: readonly SourceId[];
  readonly places: readonly WatchedPlace[];
  /** The taxonomy codes or prefixes to examine at each place. */
  readonly kinds: readonly string[];
  /**
   * The codes of the regions that hold all of the region of a code, for example the state of a zone. The coverage adds them
   * to the codes of each place, and then the codes of those codes. Without it, a place has only its own codes. The core knows
   * no system of codes, so the package of a format gives this function.
   */
  readonly containing?: (code: RegionCode) => readonly RegionCode[];
}

/** The largest count of codes of one place, with the codes that `containing` adds. */
export const MAX_PLACE_CODES = 1000;

/**
 * This function gives the codes of a place and each code that `containing` gives for them, again and again, with no
 * code two times. The codes of the place stay first, in their order.
 *
 * @throws RangeError when the place gets more than `MAX_PLACE_CODES` codes, because the function gives codes with no end.
 */
export function placeCodesWithContaining(codes: readonly RegionCode[], containing: (code: RegionCode) => readonly RegionCode[]): RegionCode[] {
  const all: RegionCode[] = [];
  const seen = new Set<string>();
  const add = (code: RegionCode): void => {
    const key = JSON.stringify([code.system, code.code]);
    if (seen.has(key)) return;
    if (all.length >= MAX_PLACE_CODES) throw new RangeError(`A place has more than ${MAX_PLACE_CODES} codes with the codes that contain them.`);
    seen.add(key);
    all.push({ system: code.system, code: code.code });
  };
  codes.forEach(add);
  for (let at = 0; at < all.length; at += 1) {
    const code = all[at];
    if (code !== undefined) containing(code).forEach(add);
  }
  return all;
}

/**
 * This function tells if a source covers a kind at a place, when the source is up.
 *
 * - One prefix of the source must have the kind. A source of a part of the kind does not count: the
 *   prefix `met.tornado.warning` does not cover the kind `met.tornado`.
 * - An exact source (`SourceDescriptor.exact`) must have the kind itself in its list. Its code `geo.earthquake` does not
 *   cover the kind `geo.earthquake.early-warning`.
 * - The coverage of the source must be `global`, or an area of the coverage must hold the place. A
 *   code of the coverage must hold a code of the place (`regionContains`), or a shape must contain the
 *   position of the place.
 * - A shape covers no place with no position. A shape that `@mark1russell7/geo` refuses covers no
 *   place, so the coverage shows a gap.
 */
export function sourceCovers(source: SourceDescriptor, place: WatchedPlace, kind: string): boolean {
  return claims(source, kind) && reaches(source, place);
}

/** This function tells if a source claims a kind. An exact source has the code in its list. Each other source has a prefix of it. */
function claims(source: SourceDescriptor, kind: string): boolean {
  return source.exact === true ? source.kinds.includes(kind) : hasKind(source.kinds, kind);
}

/** This function tells if the coverage of a source holds a place. */
function reaches(source: SourceDescriptor, place: WatchedPlace): boolean {
  if (source.coverage === "global") return true;
  const at = place.at;
  return source.coverage.some((area) =>
    area.type === "code"
      ? place.codes.some((code) => regionContains(area, code))
      : isShape(area) && at !== undefined && shapeDistanceKm(area, at) === 0,
  );
}

/**
 * This function gives the outside failure domains of a source for the coverage. A source with no
 * domain gets its own domain `source:<id>`, so it is independent of each other source.
 */
export function failureDomains(source: SourceDescriptor): readonly string[] {
  return source.dependsOn.length > 0 ? source.dependsOn : [`source:${source.id}`];
}

/** This function gives the count of independent domains that the policy needs for a kind. */
export function requiredFor(policy: CoveragePolicy, kind: string): number {
  return policy.needs.find((need) => hasKind(need.kinds, kind))?.required ?? policy.otherwise;
}

/**
 * This function gives the coverage of each kind at each place, in the order of the places and then
 * of the kinds. The sources of each coverage are in the order of the input. With `containing`, a
 * source of a region that holds a code of a place covers that place.
 *
 * A prefix can have a code below it in the list of the kinds. Then the prefix has a row only at a place that one of its
 * sources covers. At each other place, the codes below it show the gaps.
 *
 * @throws RangeError when `containing` gives more than `MAX_PLACE_CODES` codes for one place.
 */
export function coverage(input: CoverageInput, policy: CoveragePolicy = DEFAULT_COVERAGE_POLICY): Coverage[] {
  const states = new Map<SourceId, HealthState>(input.health.map((entry) => [entry.source, entry.state]));
  const late = new Set(input.late ?? []);
  const up = input.sources.filter((source) => policy.up.includes(states.get(source.id) ?? "unknown") && !late.has(source.id));
  const count = countDomains(policy);
  return sourcesOfKinds(up, input).map(({ place, kind, sources }) => coverageOf(place, kind, sources, requiredFor(policy, kind), count));
}

/** The sources that cover one kind at one place, whatever their health. */
export interface CoverageCandidates {
  readonly place: PlaceId;
  readonly kind: string;
  /** The sources that cover the kind at the place when they are up, in the order of the input. */
  readonly sources: readonly SourceId[];
}

/**
 * This function gives the sources that cover each kind at each place, whatever their health and lateness. The order is
 * the order of `coverage`. A source that is down is in this list, but not in the list of `coverage`. The list depends
 * only on the sources, the places and the kinds, thus a caller can keep it until they change.
 *
 * @throws RangeError when `containing` gives more than `MAX_PLACE_CODES` codes for one place.
 */
export function coverageCandidates(input: Pick<CoverageInput, "sources" | "places" | "kinds" | "containing">): CoverageCandidates[] {
  return sourcesOfKinds(input.sources, input).map(({ place, kind, sources }) => ({ place, kind, sources: sources.map((source) => source.id) }));
}

/** This function gives the kinds of a list with one or more kinds below them in the list, for example `met` with `met.fog`. */
function kindsAbove(kinds: readonly string[]): ReadonlySet<string> {
  const parents = new Set(kinds.flatMap((code) => code.split(".").map((_, end, parts) => parts.slice(0, end).join("."))));
  return new Set(kinds.filter((kind) => parents.has(kind)));
}

/**
 * This function gives the sources of a list that cover each kind at each place. The order is the places and then the
 * kinds. The claims of each kind do not depend on the place, and the reach of each source does not depend on the kind. Thus
 * the function calculates each of them one time.
 */
function sourcesOfKinds(sources: readonly SourceDescriptor[], input: Pick<CoverageInput, "sources" | "places" | "kinds" | "containing">): { place: PlaceId; kind: string; sources: SourceDescriptor[] }[] {
  const above = kindsAbove(input.kinds);
  // A category root and each other prefix that is not a danger to life. A danger to life has a row at each place.
  const claimed = input.kinds.map((kind) => ({
    kind,
    sources: sources.filter((source) => claims(source, kind)),
    only: above.has(kind) && !DANGER_TO_LIFE_CODES.includes(kind) ? input.sources.filter((source) => source.exact !== true && claims(source, kind)) : undefined,
  }));
  return expandedPlaces(input).flatMap((place) => {
    const near = new Set(input.sources.filter((source) => reaches(source, place)));
    const rows = claimed.filter((entry) => entry.only === undefined || entry.only.some((source) => near.has(source)));
    return rows.map((entry) => ({ place: place.id, kind: entry.kind, sources: entry.sources.filter((source) => near.has(source)) }));
  });
}

/** This function gives the places of an input, each with the codes that `containing` adds. */
function expandedPlaces(input: Pick<CoverageInput, "places" | "containing">): readonly WatchedPlace[] {
  const { containing } = input;
  return containing === undefined ? input.places : input.places.map((place) => ({ ...place, codes: placeCodesWithContaining(place.codes, containing) }));
}

/**
 * This function tells if a coverage is below its policy. A coverage that the search did not prove
 * is also below, because its true count can be smaller. A policy that needs no source has no gap, also
 * when the search of many sources stops at its budget.
 */
export function coverageShort(entry: Coverage): boolean {
  return entry.required > 0 && (!entry.proven || entry.independent < entry.required);
}

/** The start of the loss of the coverage of one kind at one place. */
export interface CoverageLoss {
  readonly place: PlaceId;
  readonly kind: string;
  /** The time from which the sources that were up were too few for the policy. */
  readonly since: Instant;
}

/** What the starts of the losses need: the coverage, the sources of each kind, and the down times. */
export interface CoverageLossInput {
  readonly sources: readonly SourceDescriptor[];
  /** The coverage at this time, from `coverage`. */
  readonly coverage: readonly Coverage[];
  /** The sources that cover each kind at each place, whatever their health, from `coverageCandidates`. */
  readonly candidates: readonly CoverageCandidates[];
  /** The start of the down time of each source that does not count at this time (`downSince`). A source with no start here counts as always down. */
  readonly down: ReadonlyMap<SourceId, Instant>;
}

/**
 * This function gives the start of each loss of the coverage: each count of independent domains that is below the policy.
 * The start is the first time from which the sources that were still up were too few. Thus a second source that goes
 * down later does not move the start of a loss.
 *
 * A loss with no known start is not in the list. That is a gap of the configuration, or a gap of sources with no down time.
 */
export function coverageLosses(input: CoverageLossInput, policy: CoveragePolicy = DEFAULT_COVERAGE_POLICY): CoverageLoss[] {
  const byId = new Map(input.sources.map((source) => [source.id, source]));
  const candidates = new Map(input.candidates.map((entry) => [lossKey(entry.place, entry.kind), entry.sources]));
  const count = countDomains(policy);
  return input.coverage.flatMap((entry) => {
    if (entry.independent >= entry.required) return [];
    const up = new Set(entry.sources);
    const down = (candidates.get(lossKey(entry.place, entry.kind)) ?? []).flatMap((id) => {
      const since = input.down.get(id);
      return up.has(id) || since === undefined ? [] : [{ id, since }];
    });
    // The sources that were up just after a time: the sources that are up now and each source that went down later.
    const shortAfter = (time: Instant): boolean => {
      const then = [...up, ...down.filter((source) => source.since > time).map((source) => source.id)].flatMap((id) => byId.get(id) ?? []);
      return coverageOf(entry.place, entry.kind, then, entry.required, count).independent < entry.required;
    };
    if (down.length === 0 || shortAfter(Number.NEGATIVE_INFINITY)) return [];
    const times = [...new Set(down.map((source) => source.since))].sort((a, b) => a - b);
    // Each later time has fewer sources. Thus the first short time comes from a search of the halves.
    let low = 0;
    let high = times.length - 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (shortAfter(times[middle]!)) high = middle;
      else low = middle + 1;
    }
    return [{ place: entry.place, kind: entry.kind, since: times[low]! }];
  });
}

/**
 * This function gives the time from which no source that is up covers a kind at a place, for each such kind. That is the start
 * of the down time of its last source. `coverageLosses` gives the start of the first loss, and a kind can lose its last source
 * much later. A kind of one source with a policy of two has no first loss, and it has this time.
 *
 * A kind that no source claims is not in the list. A kind of sources with no known down time is not in the list too.
 */
export function coverageStops(input: Omit<CoverageLossInput, "sources">): CoverageLoss[] {
  const candidates = new Map(input.candidates.map((entry) => [lossKey(entry.place, entry.kind), entry.sources]));
  return input.coverage.flatMap((entry) => {
    if (entry.required === 0 || entry.sources.length > 0) return [];
    const times = (candidates.get(lossKey(entry.place, entry.kind)) ?? []).flatMap((id) => input.down.get(id) ?? []);
    return times.length === 0 ? [] : [{ place: entry.place, kind: entry.kind, since: Math.max(...times) }];
  });
}

/** This function gives one key for a place and a kind. */
function lossKey(place: PlaceId, kind: string): string {
  return JSON.stringify([place, kind]);
}

/** The smallest set of outside domains whose faults stop each source of a list, and if the search proved it. */
type DomainCount = (sources: readonly SourceDescriptor[]) => { readonly faults: readonly string[]; readonly proven: boolean };

/** This function gives a search of the domains that keeps each result. Many kinds have the same sources, and their search is one search. */
function countDomains(policy: CoveragePolicy): DomainCount {
  const known = new Map<string, ReturnType<DomainCount>>();
  return (sources) => {
    const key = JSON.stringify(sources.map((source) => source.id));
    const before = known.get(key);
    if (before !== undefined) return before;
    const search = minimumHittingSet<string>(sources.map(failureDomains), policy.maxSteps === undefined ? {} : { maxSteps: policy.maxSteps });
    // Each set of domains has one or more domains, so the result is never none.
    const found: HittingSetChoice<string> = search.kind === "budget" ? search.best : search.kind === "exact" ? search : { elements: [], weight: 0 };
    const result = { faults: found.elements, proven: search.kind === "exact" };
    known.set(key, result);
    return result;
  };
}

function coverageOf(place: Coverage["place"], kind: string, sources: readonly SourceDescriptor[], required: number, count: DomainCount): Coverage {
  const { faults, proven } = count(sources);
  const commonResources = CELL_RESOURCES.filter((resource) => sources.length > 0 && sources.every((source) => source.uses.includes(resource)));
  return {
    place,
    kind,
    sources: sources.map((source) => source.id),
    independent: faults.length,
    proven,
    faults,
    commonResources,
    required,
  };
}
