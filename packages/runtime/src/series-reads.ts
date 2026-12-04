/**
 * This module keeps the read of each indicator series of the store between the passes (AL-59). The read of a series
 * changes only at these events:
 *
 * - The series gets readings.
 * - The store deletes a reading that the read holds.
 * - The time passes the stale time of the latest reading, or the time of a later reading.
 *
 * Thus a pass reads from the store only the series of these events. The list of the reads is the list of `readSignals`,
 * which reads each series at each time. A seeded test holds this.
 *
 * The first call after a start reads each series of the store. On a small host this read took 6 to 11 s of processor
 * time, and the block stopped the runtime (AL-222). Thus a call with a budget stops after the series that passes the
 * budget. The next call reads the rest, and `pending()` gives the count of the series that wait.
 *
 * Each new reading changes the read of its series. A read of each reading of a series then read most of the file at each
 * cadence. On a small host with little page cache, these reads waited for the disk for up to 13 s (AL-300). Thus the
 * read of a changed series reads only the readings that its read needs: a few seeks, and the history ranges of the
 * core. `readSignals` reads each reading of each series, and a seeded test holds that the two give the same list.
 */
import { DEFAULT_BASELINE, historyRanges, indicatorBreadth, indicatorSurprise, MIN_READS, readSeries, staleTime, type BaselinePolicy, type Duration, type IndicatorBreadth, type IndicatorSurprise, type Instant, type MeasureDeclaration, type PairHistory, type Reading, type SeriesSignal, type SignalHistory, type SourceDescriptor, type WatchedPlace, type ZoneRegions } from "@mark1russell7/alerts";
import { compareCodePoints, compareCodeUnits } from "@mark1russell7/text/order";
import type { ReadingStore, SeriesRef } from "./readings.ts";

/** The parts of the configuration that a read of the series needs. */
export interface SeriesReadOptions {
  readonly store: ReadingStore;
  /** The descriptors of the sources. A series of a measure that no descriptor declares has no read. */
  readonly sources: readonly SourceDescriptor[];
  /** The policy of the baseline. The default is `DEFAULT_BASELINE`. */
  readonly policy?: BaselinePolicy;
  /**
   * The processor time of one call of `signals`, in milliseconds. After the series that passes it, the call stops, and the
   * rest wait for the next call. Each call reads at least one series. With no budget, a call reads each changed series.
   */
  readonly budget?: Duration;
  /** The clock of the budget, in milliseconds. The default is `performance.now()`. */
  readonly clock?: () => number;
}

/** The reads of the series between the passes. */
export interface SeriesReads {
  /** This function marks the series of the readings as changed. The next read gets them from the store. */
  note(readings: readonly Reading[]): void;
  /** This function tells that the store deleted each reading before `before`. It marks each series with a changed read. */
  pruned(before: Instant): void;
  /**
   * This function gives the read of each series of the store at `now`, in the order of the keys. It reads only the changed
   * series from the store. When the store throws, the function throws, and the next call reads the series again. A call
   * that reads no series gives the same list as the call before it. Thus a memo of the breadth can use the list as its key.
   */
  signals(now: Instant): readonly SeriesSignal[];
  /** This function gives the count of the series that wait for a read. A count above 0 tells that the last list is not complete. */
  pending(): number;
}

/** The processor time of the series reads of one pass of the runtime (AL-222). A pass of a small host reads the rest of a start in its next passes. */
export const SERIES_READ_BUDGET: Duration = 200;

// The read of one series, with the times that end it.
interface Entry {
  readonly ref: SeriesRef;
  readonly signal: SeriesSignal;
  /** The first time at which the read can change with no change of the store. */
  readonly until: Instant;
  /** The time of the oldest reading of the series in the store, or an earlier time. */
  first: Instant;
  /** The oldest time of a reading that the read holds. A delete before this time does not change the read. */
  readonly from: Instant;
}

// The key of a series: its source, its measure and its series. The read of a series holds each version.
const keyOf = (ref: SeriesRef): string => JSON.stringify([ref.source, ref.measure, ref.series]);
const refOf = (reading: Reading): SeriesRef => ({ source: reading.source, measure: reading.measure, series: reading.series });
const bySeries = (a: SeriesSignal, b: SeriesSignal): number => compareCodeUnits(a.series, b.series);

// The latest reading at `now` or before, as `readSeries` finds it: the latest time, and then the smallest observation id.
function latestOf(readings: readonly Reading[], now: Instant): Reading | undefined {
  let latest: Reading | undefined;
  for (const reading of readings) {
    if (reading.at > now) continue;
    if (latest === undefined || reading.at > latest.at || (reading.at === latest.at && compareCodeUnits(reading.observation, latest.observation) < 0)) latest = reading;
  }
  return latest;
}

// The measures of the descriptors, by the key of the source and the measure.
function measuresOf(sources: readonly SourceDescriptor[]): ReadonlyMap<string, MeasureDeclaration> {
  return new Map(sources.flatMap((source) => (source.measures ?? []).map((measure) => [JSON.stringify([source.id, measure.id]), measure] as const)));
}

// The entry of a series from the readings of its read, in the order of the store, its first reading and the time of its
// first reading after `now`. The readings hold at least the readings that `readSeries` needs at `now`.
function entryOf(ref: SeriesRef, measure: MeasureDeclaration, readings: readonly Reading[], oldest: Reading, later: Instant, now: Instant, policy: BaselinePolicy): Entry {
  const read = readSeries(readings, measure, now, policy);
  // The latest reading of the read. A measure with the baseline `expected` reads only the readings with an expected value.
  const latest = latestOf(
    readings.filter((reading) => measure.baseline !== "expected" || reading.expected !== undefined),
    now,
  );
  const ends: Instant[] = [later];
  if (latest !== undefined) {
    const stale = latest.at + staleTime(latest, measure, policy);
    if (now <= stale) ends.push(stale + 1);
  }
  // The area of the series is the area of its latest reading, or of its first reading when each reading is later.
  const shown = latestOf(readings, now) ?? oldest;
  return {
    ref,
    signal: { series: keyOf(ref), dimension: measure.dimension, area: shown.area, read },
    until: Math.min(...ends),
    first: oldest.at,
    from: latest === undefined ? Number.NEGATIVE_INFINITY : latest.at - policy.window,
  };
}

// This function reads one series of the store at `now` from each of its readings. It gives `undefined` for a series with
// no reading or no measure. It is the reference of `readOne`.
function readAll(store: ReadingStore, ref: SeriesRef, measures: ReadonlyMap<string, MeasureDeclaration>, now: Instant, policy: BaselinePolicy): Entry | undefined {
  const measure = measures.get(JSON.stringify([ref.source, ref.measure]));
  if (measure === undefined) return undefined;
  const readings = store.series(ref, Number.MIN_SAFE_INTEGER);
  // The first reading is the first reading of the oldest time. A loop, not a spread: a series can hold many readings.
  let oldest = readings[0];
  if (oldest === undefined) return undefined;
  let later = Number.POSITIVE_INFINITY;
  for (const reading of readings) {
    if (reading.at < oldest.at) oldest = reading;
    if (reading.at > now && reading.at < later) later = reading.at;
  }
  return entryOf(ref, measure, readings, oldest, later, now, policy);
}

// The first reading of a scan after the time `after`. The loop stops the scan of the store.
function firstOf(readings: Iterable<Reading>, after = Number.NEGATIVE_INFINITY): Reading | undefined {
  for (const reading of readings) if (reading.at > after) return reading;
  return undefined;
}

// The order of the rows of the store: the time, then the observation id and the version, in the binary order of SQLite.
const storeOrder = (a: Reading, b: Reading): number => a.at - b.at || compareCodePoints(a.observation, b.observation) || compareCodePoints(a.version ?? "", b.version ?? "");

/**
 * This function reads one series of the store at `now` from only the readings that the read needs (AL-300). It gives the
 * entry of `readAll` with a few seeks of the store, not with each reading of the history. The read of a series with a
 * history of 28 days and the season of the week thus reads approximately 1/80 of its readings.
 *
 * - Each version gives its first reading, its first reading after `now` and its readings of the latest time at or
 *   before `now`. For the baseline `expected`, the version also gives its readings of the latest time with an expected value.
 * - The history ranges of the latest reading then give its history, from the version of the latest reading only.
 */
function readOne(store: ReadingStore, ref: SeriesRef, measures: ReadonlyMap<string, MeasureDeclaration>, now: Instant, policy: BaselinePolicy): Entry | undefined {
  const measure = measures.get(JSON.stringify([ref.source, ref.measure]));
  if (measure === undefined) return undefined;
  const expects = measure.baseline === "expected";
  // The readings of the read, by their key in the store. A reading of two scans goes into the read one time.
  const kept = new Map<string, Reading>();
  const keep = (reading: Reading): void => {
    kept.set(JSON.stringify([reading.version ?? "", reading.at, reading.observation]), reading);
  };
  let oldest: Reading | undefined;
  let later = Number.POSITIVE_INFINITY;
  for (const version of store.versions(ref)) {
    // The versions come in their order. Thus a version gives the first reading only with an earlier time or observation id.
    const first = firstOf(store.scan(ref, version, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, "forward"));
    if (first === undefined) continue;
    if (oldest === undefined || first.at < oldest.at || (first.at === oldest.at && compareCodePoints(first.observation, oldest.observation) < 0)) oldest = first;
    const next = firstOf(store.scan(ref, version, now, Number.MAX_SAFE_INTEGER, "forward"), now);
    if (next !== undefined && next.at < later) later = next.at;
    // The scan back stops after the readings of the latest time, or for `expected` after the latest time with an expected value.
    let top: Instant | undefined;
    let topExpected: Instant | undefined;
    for (const reading of store.scan(ref, version, Number.MIN_SAFE_INTEGER, now, "back")) {
      top ??= reading.at;
      if (expects && topExpected === undefined && reading.expected !== undefined) topExpected = reading.at;
      if (reading.at === top || reading.at === topExpected) keep(reading);
      else if (!expects || topExpected !== undefined) break;
    }
  }
  if (oldest === undefined) return undefined;
  let readings = [...kept.values()].sort(storeOrder);
  // A fresh read with a score needs the history of its latest reading. A stale read, or the baseline `flag`, needs no history.
  const latest = latestOf(expects ? readings.filter((reading) => reading.expected !== undefined) : readings, now);
  if (latest !== undefined && measure.baseline !== "flag" && now - latest.at <= staleTime(latest, measure, policy)) {
    for (const span of historyRanges(latest.at, policy)) {
      for (const reading of store.scan(ref, latest.version ?? "", span.from, span.to, "forward")) if (reading.at < latest.at) keep(reading);
    }
    readings = [...kept.values()].sort(storeOrder);
  }
  return entryOf(ref, measure, readings, oldest, later, now, policy);
}

/**
 * This function reads each series of the store at `now` from each of its readings, in the order of the keys. A series of
 * a measure that no descriptor declares has no read. The reads of `seriesReads` give the same list with fewer reads of the store.
 */
export function readSignals(options: SeriesReadOptions, now: Instant): SeriesSignal[] {
  const measures = measuresOf(options.sources);
  const policy = options.policy ?? DEFAULT_BASELINE;
  return options.store
    .refs()
    .flatMap((ref) => readAll(options.store, ref, measures, now, policy)?.signal ?? [])
    .sort(bySeries);
}

/**
 * This function makes the reads of the series between the passes. The function `signals` reads each series of the store
 * at its first use. A time before the time of its last use also reads each series again: the wall clock moved back.
 */
export function seriesReads(options: SeriesReadOptions): SeriesReads {
  const { store } = options;
  const measures = measuresOf(options.sources);
  const policy = options.policy ?? DEFAULT_BASELINE;
  const entries = new Map<string, Entry>();
  const changed = new Map<string, SeriesRef>();
  const clock = options.clock ?? (() => performance.now());
  let listed = false;
  let last: Instant | undefined;
  // The list of the last call. A call that reads no series gives the same list, with no copy and no sort (AL-222).
  let list: SeriesSignal[] | undefined;
  return {
    note(readings) {
      for (const reading of readings) changed.set(keyOf(reading), refOf(reading));
    },
    pruned(before) {
      for (const [key, entry] of entries) {
        if (entry.first >= before) continue;
        // The delete holds only readings before `before`. A read with no reading before it keeps its value.
        if (before > entry.from) changed.set(key, entry.ref);
        else entry.first = before;
      }
    },
    signals(now) {
      if (last !== undefined && now < last) listed = false;
      if (!listed) {
        for (const ref of store.refs()) changed.set(keyOf(ref), ref);
        for (const [key, entry] of entries) changed.set(key, entry.ref);
        listed = true;
      }
      for (const [key, entry] of entries) if (now >= entry.until) changed.set(key, entry.ref);
      // A series leaves the list of the changes only after its read. Thus a throw, or the end of the budget, leaves the rest for the next call.
      const started = clock();
      for (const [key, ref] of changed) {
        const entry = readOne(store, ref, measures, now, policy);
        list = undefined;
        if (entry === undefined) entries.delete(key);
        else entries.set(key, entry);
        changed.delete(key);
        if (options.budget !== undefined && clock() - started >= options.budget) break;
      }
      last = now;
      list ??= [...entries.values()].map((entry) => entry.signal).sort(bySeries);
      return list;
    },
    pending: () => changed.size,
  };
}

/** The calculations of the memo of the indicator reads. The defaults are `indicatorBreadth` and `indicatorSurprise` with `MIN_READS`. */
export interface IndicatorParts {
  readonly breadth: (series: readonly SeriesSignal[], places: readonly WatchedPlace[], zones: readonly ZoneRegions[]) => IndicatorBreadth;
  readonly surprise: (breadth: IndicatorBreadth, histories: readonly SignalHistory[], pairs: readonly PairHistory[]) => IndicatorSurprise;
}

/** The memo of the breadth and of the surprise of the indicator reads of a pass (AL-222). */
export interface IndicatorMemo {
  /** This function gives the breadth of the series. The same list, places and zones as the last call give the last breadth. */
  breadth(series: readonly SeriesSignal[], places: readonly WatchedPlace[], zones: readonly ZoneRegions[]): IndicatorBreadth;
  /** This function gives the surprise of a breadth. The same breadth and histories as the last call give the last surprise. */
  surprise(breadth: IndicatorBreadth, histories: readonly SignalHistory[], pairs: readonly PairHistory[]): IndicatorSurprise;
}

const DEFAULT_PARTS: IndicatorParts = {
  breadth: indicatorBreadth,
  surprise: (breadth, histories, pairs) => indicatorSurprise(breadth, histories, MIN_READS, pairs),
};

/**
 * This function makes the memo of the indicator reads (AL-222). The breadth is a function of the series, the places and the
 * zones. The surprise is a function of the breadth and of the histories. The list of `seriesReads` and the histories of
 * `unitHistory` stay the same objects until they change. Thus most passes do not calculate the breadth and the surprise again.
 *
 * - The key of the series and of the zones is their object. A new list with the same series calculates again.
 * - The key of the places is their object, or else their JSON text. The moving places get new objects at each pass.
 */
export function indicatorMemo(parts: IndicatorParts = DEFAULT_PARTS): IndicatorMemo {
  let breadthKey: { readonly series: readonly SeriesSignal[]; readonly places: readonly WatchedPlace[]; readonly placesText: string | undefined; readonly zones: readonly ZoneRegions[]; readonly breadth: IndicatorBreadth } | undefined;
  let surpriseKey: { readonly breadth: IndicatorBreadth; readonly histories: readonly SignalHistory[]; readonly pairs: readonly PairHistory[]; readonly surprise: IndicatorSurprise } | undefined;
  return {
    breadth(series, places, zones) {
      const last = breadthKey;
      if (last !== undefined && last.series === series && last.zones === zones) {
        if (last.places === places) return last.breadth;
        const text = JSON.stringify(places);
        if (text === (last.placesText ?? JSON.stringify(last.places))) {
          breadthKey = { ...last, places, placesText: text };
          return last.breadth;
        }
      }
      const breadth = parts.breadth(series, places, zones);
      breadthKey = { series, places, placesText: undefined, zones, breadth };
      return breadth;
    },
    surprise(breadth, histories, pairs) {
      const last = surpriseKey;
      if (last !== undefined && last.breadth === breadth && last.histories === histories && last.pairs === pairs) return last.surprise;
      const surprise = parts.surprise(breadth, histories, pairs);
      surpriseKey = { breadth, histories, pairs, surprise };
      return surprise;
    },
  };
}
