/**
 * This module holds the snapshot of the fold for a start (AL-105). The log keeps each event, thus the fold of the whole log
 * grows with the age of the log. A snapshot keeps the state and the entry index at one position of the log. The next start
 * reads the snapshot, and it folds only the events after that position.
 *
 * A snapshot is valid only for the same fold of the same log. Thus its key has these parts:
 *
 * - `FOLD_VERSION`. A change of the fold raises it. A gate test pins the digest of the fold of a seeded log for each version.
 * - The id of the first event of the log, and the count of its recoveries. A new log and a salvage give a new key.
 * - The hash of the context of the fold: the health options, the retention, the link policy and the expectations.
 *
 * The sources are not in the key (AL-306). The snapshot keeps the fields of each source with a fetch before its mark. A start
 * reuses the snapshot when each such source is the same, and it drops the health of a removed source. Thus a new source
 * keeps the snapshot.
 *
 * The store of `@mark1russell7/sqlite` also checks that the log has the event of the mark at the position of the mark.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_LINK_POLICY, healthSource, type Duration, type HealthSource } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";
import { canonicalHash } from "@mark1russell7/rigor-generators";
import { openFoldSnapshot, openOrQuarantine, type FoldKey, type FoldMark, type FoldRow, type FoldSnapshotFile, type Quarantined } from "@mark1russell7/sqlite";
import { sqliteTrace } from "@mark1russell7/sqlite/otel";
import { context } from "@opentelemetry/api";
import { suppressTracing } from "@opentelemetry/core";
import { WAL_AUTO_CHECKPOINT, type AutoCheckpointing } from "./checkpoint-worker.ts";
import type { EntrySnapshot } from "./entries.ts";
import type { RuntimeEvent } from "./events.ts";
import { retention } from "./retention.ts";
import { withJoins, type FoldContext, type RuntimeState } from "./state.ts";

/**
 * The version of the fold. Raise it at each change of the fold of an event, of the form of the state or of the entry
 * index. Then a start ignores each snapshot of the old fold, and it folds the whole log. The gate test of the digests fails
 * until the change raises the version.
 */
export const FOLD_VERSION = 12;

/**
 * The upgrade of a snapshot of an old fold to the fold of `FOLD_VERSION`, with no fold of the log (AL-153). The field `since`
 * holds the event types that only the new fold reads. The upgrade is exact only when the log has no event of these types at or
 * before the mark of the snapshot. Then the two folds read the same events, and the upgrade adds the new parts of the state.
 */
export interface SnapshotUpgrade {
  readonly since: readonly RuntimeEvent["type"][];
  /** This function gives the snapshot of `FOLD_VERSION` from a snapshot of the old fold in the same fold context. */
  readonly upgrade: (snapshot: StartSnapshot, context: FoldContext) => StartSnapshot;
  /**
   * This function gives the parts of the context key of the old fold, when they are not the parts of `FOLD_VERSION` (AL-306).
   * The key of the old snapshot has these parts.
   */
  readonly context?: (context: FoldContext) => Record<string, unknown>;
}

/**
 * The upgrades of the snapshots of old folds, by the version of the old fold. A start with no snapshot of `FOLD_VERSION` reads
 * the snapshot of an old fold with an upgrade. Thus a deploy that raises the version does not fold the whole log at its start.
 * A gate test pins each upgrade to the digests of the two versions.
 */
export const SNAPSHOT_UPGRADES: Readonly<Record<number, SnapshotUpgrade>> = {
  // Version 3 (AL-172) changes the retirement of an incident that a person knows. Only a fold of the log gives that state,
  // thus version 2 has no upgrade. The upgrade of version 1 (AL-88: the blocks of the event loop) gave version 2, not 3.
  // Version 4 (AL-187) keeps the incident of the last run of a drill. A snapshot of version 3 can hold that incident already
  // retired, thus version 3 has no upgrade. Version 5 (AL-177) retires old reports of a live incident. Only a fold of the
  // log gives the times of those retirements, thus version 4 has no upgrade. Version 6 (AL-189) keeps the
  // incident of the last run of a drill past the horizon. A snapshot of version 5 can hold that incident already retired,
  // thus version 5 has no upgrade.
  // Version 7 (AL-236) folds the gaps of the own fetch rounds (`dark`). A state with no gap has no list of gaps. Thus a
  // snapshot of version 6 with no dark event at or before its mark is a snapshot of version 7.
  // Version 8 (AL-68) folds the check-ins of this copy (`checkin`). A state with no check-in has no record of check-ins. Thus
  // a snapshot of version 7 with no check-in event at or before its mark is a snapshot of version 8.
  // Version 9 (AL-68-runtime-2) folds the imports of the check-ins of the other copies (`importedCheckIns`). The import of
  // version 8 refuses a shared check-in, thus its log has no such import. Thus each snapshot of version 8 is a snapshot of version 9.
  // Version 10 (AL-304) retires a dormant live incident. A snapshot of version 9 holds such incidents past their time, and
  // only a fold of the log gives the times of their retirements. Thus no older version has an upgrade.
  // Version 11 (AL-306) gives no health to a source with no fetch, and its key has no sources. A start of version 10 gave the
  // start health to each source of the configuration. Only a fetch changes that health, and `fetched` keeps each source with a
  // fetch. Thus the upgrade drops the health of each source with no fetch, and it gives the same state for each log.
  // Version 12 folds the starts of a drill on demand (`drill-demand`). A state with no such start has no record of them. Thus a
  // snapshot of version 11 with no such event at or before its mark is a snapshot of version 12. The upgrade of version 10 gives
  // version 12 for the same logs.
  10: {
    since: ["drill-demand"],
    upgrade: (snapshot, context) => {
      const health = Object.fromEntries(Object.entries(snapshot.state.health).filter(([source]) => snapshot.state.fetched[source] !== undefined));
      const state = { ...snapshot.state, health };
      return { state, entries: snapshot.entries, sources: snapshotSources(state, context) };
    },
    context: (context) => ({ sources: context.sources.map(healthSource), ...contextParts(context) }),
  },
  11: { since: ["drill-demand"], upgrade: (snapshot) => snapshot },
};

/** The content of a snapshot: the state and the entry index at the position of its mark. */
export interface StartSnapshot {
  readonly state: RuntimeState;
  readonly entries: EntrySnapshot;
  /**
   * The fields that the fold reads of each source with a fetch before the mark, by its id (AL-306). The value is `null` for a
   * source that was not in the configuration. A snapshot of a version before 11 has no sources.
   */
  readonly sources?: Readonly<Record<string, HealthSource | null>>;
}

/** This function gives the sources of a snapshot of a state in a fold context: each source with a fetch (AL-306). */
export function snapshotSources(state: RuntimeState, context: FoldContext): Record<string, HealthSource | null> {
  const configured = new Map(context.sources.map((source) => [source.id as string, healthSource(source)]));
  return Object.fromEntries(Object.keys(state.fetched).map((source) => [source, configured.get(source) ?? null]));
}

/** The outcome of the check of the sources of a snapshot for a start (AL-306). */
export type SnapshotReuse = { readonly snapshot: StartSnapshot } | { readonly changed: string } | { readonly unrecorded: true };

/**
 * This function gives the snapshot for a fold context, or the id of a source that makes the snapshot invalid (AL-306). The
 * health of a source comes only from its fetches. Thus for each source with a fetch before the mark:
 *
 * - The same fields keep the health of the source.
 * - A source that left the configuration has no health. The snapshot drops its health.
 * - A new source or a source with changed fields needs a fold of its fetches. Then the snapshot is invalid.
 *
 * A source with no fetch before the mark has no health in the snapshot, thus the fold after the mark gives its health. A
 * snapshot with no sources is invalid, because it does not tell which source each health holds.
 */
export function reuseSnapshot(snapshot: StartSnapshot, context: FoldContext): SnapshotReuse {
  if (snapshot.sources === undefined) return { unrecorded: true };
  const now = snapshotSources(snapshot.state, context);
  const removed: string[] = [];
  for (const [source, field] of Object.entries(now)) {
    const was = snapshot.sources[source];
    if (was === undefined) return { changed: source };
    if (field === null) {
      if (was !== null) removed.push(source);
      continue;
    }
    if (was === null || canonicalHash(was, { form: "json" }) !== canonicalHash(field, { form: "json" })) return { changed: source };
  }
  if (removed.length === 0) return { snapshot: { ...snapshot, sources: now } };
  const health = { ...snapshot.state.health };
  for (const source of removed) delete health[source];
  return { snapshot: { ...snapshot, state: { ...snapshot.state, health }, sources: now } };
}

/** The facts of the log in the key of a snapshot. */
export interface SnapshotLog {
  /** The id of the first event of the log. */
  readonly first: string;
  /** The count of the `recovered` events of the log. */
  readonly recoveries: number;
}

/** This function gives the key of the snapshots of a fold context on a log. */
export function snapshotKey(context: FoldContext, log: SnapshotLog): FoldKey {
  // The canonical hash does not read the order of the fields. Thus the key has the same value as before `contextParts` (AL-169).
  return { version: FOLD_VERSION, key: canonicalHash({ first: log.first, recoveries: log.recoveries, ...contextParts(context) }, { form: "json" }) };
}

/** This function gives the key of the snapshots of an old fold version on a log (AL-306). The key has the parts of that version. */
export function upgradeKey(version: number, context: FoldContext, log: SnapshotLog): FoldKey {
  const parts = SNAPSHOT_UPGRADES[version]?.context?.(context) ?? contextParts(context);
  return { version, key: canonicalHash({ first: log.first, recoveries: log.recoveries, ...parts }, { form: "json" }) };
}

/**
 * This function gives the context key of the old fold of each upgrade with its own parts of the key (AL-306). A stage
 * compares it with the context key of the live slot. When they are the same, the next start upgrades the live snapshot.
 */
export function upgradeContextKeys(context: FoldContext): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const [version, upgrade] of Object.entries(SNAPSHOT_UPGRADES)) {
    if (upgrade.context !== undefined) keys[version] = `${version}:${canonicalHash(upgrade.context(context), { form: "json" })}`;
  }
  return keys;
}

/**
 * This function gives the part of the key of a fold context with no part of the log (AL-169). Two builds with the same
 * context key give the same snapshot key on each log. Thus a stage compares the context keys of the two slots, and it tells
 * when the next start folds the whole log.
 */
export function contextKey(context: FoldContext): string {
  return `${String(FOLD_VERSION)}:${canonicalHash(contextParts(context), { form: "json" })}`;
}

/** The hash of each part of a context key (AL-244). The name of a part is its key, and the hash of its fields is its value. */
export type ContextKeyParts = Readonly<Record<string, string>>;

/**
 * This function gives the hash of each part of the context key of a fold (AL-244). A stage compares the parts of two slots,
 * and it names each part that changes the key. The parts are the fold version, each expectation, the order of the
 * expectations, the health options, the retention and the link policy. The parts also have each source, which is not in
 * the key (AL-306). A stage reads a new or changed source from them.
 */
export function contextKeyParts(context: FoldContext): ContextKeyParts {
  const parts = contextParts(context);
  const hash = (value: unknown): string => canonicalHash(value, { form: "json" }).slice(0, 16);
  const sources = context.sources.map(healthSource);
  const expectations = context.expectations ?? [];
  const named: Record<string, string> = {
    version: String(FOLD_VERSION),
    health: hash(parts["health"]),
    retention: hash(parts["retention"]),
    link: hash(parts["link"]),
    "expectation order": hash(expectations.map((expectation) => expectation.id)),
  };
  for (const source of sources) named[`source ${source.id}`] = hash(source);
  for (const expectation of expectations) named[`expectation ${expectation.id}`] = hash(expectation);
  return named;
}

/**
 * This function gives the name of each source part of `after` that is new or changed from `before` (AL-306). The sources
 * are not in the key, thus a start can fold the whole log for such a source. A removed source does not fold.
 */
export function sourcePartChanges(before: ContextKeyParts, after: ContextKeyParts): string[] {
  return Object.entries(after)
    .filter(([name, hash]) => name.startsWith("source ") && before[name] !== hash)
    .map(([name]) => name);
}

// The parts of the key that the fold context gives.
function contextParts(context: FoldContext): Record<string, unknown> {
  return {
    // The sources are not in the key (AL-306): `reuseSnapshot` checks the sources of the snapshot.
    health: context.health ?? null,
    // The retention with its defaults. Thus a change of a default of the core gives a new key.
    retention: context.retention === undefined ? null : retention(context.retention),
    link: context.link ?? DEFAULT_LINK_POLICY,
    expectations: context.expectations ?? [],
  };
}

// The paths of the objects that the rows split into their fields. The fields of each other object go into one row each.
const NESTED = new Set(["state", "state.own", "state.imported", "state.own.merge", "state.imported.merge", "entries"]);
// The views of the two sides. The snapshot does not keep them, because `withJoins` gives them again.
const VIEWS = new Set(["state.merge", "state.escalationEnds"]);
// The prefix of the part of a row with a number that JSON does not keep.
const TAGGED = "~";
// The key of the tag of a number that JSON does not keep.
const NUMBER_TAG = "~number";

/**
 * This function gives the rows of a snapshot, one at a time. A list gives one row for each item, and an object of records
 * gives one row for each entry. Thus no row holds the text of the whole state.
 */
export function* snapshotRows(snapshot: StartSnapshot): Generator<FoldRow> {
  yield* rowsOf("state", snapshot.state);
  yield* rowsOf("entries", snapshot.entries);
  yield* rowsOf("sources", snapshot.sources);
}

/** This function gives the snapshot of rows of `snapshotRows`. It throws when a row is not in the form of `snapshotRows`. */
export function readSnapshot(rows: Iterable<FoldRow>): StartSnapshot {
  const root: Record<string, unknown> = {};
  for (const row of rows) {
    const tagged = row.part.startsWith(TAGGED);
    const part = tagged ? row.part.slice(TAGGED.length) : row.part;
    const value: unknown = tagged ? JSON.parse(row.value, untag) : JSON.parse(row.value);
    if (part.endsWith("[]")) {
      const list = at(root, part.slice(0, -2));
      if (!Array.isArray(list)) throw new Error(`The snapshot has an item of ${part.slice(0, -2)} before its list.`);
      list.push(value);
    } else if (part.endsWith("{}")) {
      const record = at(root, part.slice(0, -2));
      const [key, item] = Array.isArray(value) && value.length === 2 ? (value as unknown[]) : [];
      if (!isObject(record) || typeof key !== "string") throw new Error(`The snapshot has a bad entry of ${part.slice(0, -2)}.`);
      record[key] = item;
    } else put(root, part, value);
  }
  const { state, entries, sources } = root;
  if (!isRecord(state) || !isRecord(entries)) throw new Error("The snapshot has no state or no entry index.");
  if (sources !== undefined && !isRecord(sources)) throw new Error("The snapshot has sources that are not a record.");
  // The rows keep the form of the state and of the index, thus the casts hold for rows of `snapshotRows`.
  const read = { state: withJoins(state as unknown as Omit<RuntimeState, "merge" | "escalationEnds">), entries: entries as unknown as EntrySnapshot };
  return sources === undefined ? read : { ...read, sources: sources as Record<string, HealthSource | null> };
}

// The rows of one value at a path.
function* rowsOf(path: string, value: unknown): Generator<FoldRow> {
  if (VIEWS.has(path) || value === undefined) return;
  if (Array.isArray(value)) {
    yield { part: path, value: "[]" };
    for (const item of value) yield rowOf(`${path}[]`, item);
  } else if (isPlain(value) && NESTED.has(path)) {
    yield { part: path, value: "{}" };
    for (const [key, field] of Object.entries(value)) yield* rowsOf(`${path}.${key}`, field);
  } else if (isPlain(value)) {
    yield { part: path, value: "{}" };
    for (const entry of Object.entries(value)) if (entry[1] !== undefined) yield rowOf(`${path}{}`, entry);
  } else yield rowOf(path, value);
}

// The row of one value. A value with an infinite number, NaN or -0 gets a tag for each such number.
function rowOf(part: string, value: unknown): FoldRow {
  let odd = false;
  const text: string | undefined = JSON.stringify(value, function (this: unknown, _key: string, item: unknown): unknown {
    checkValue(this, item);
    if (isOdd(item)) odd = true;
    return item;
  });
  // JSON gives no text for an undefined value, a function or a symbol.
  if (text === undefined) throw new TypeError("A snapshot keeps only JSON data, and the state has a value with no JSON text.");
  if (!odd) return { part, value: text };
  return { part: `${TAGGED}${part}`, value: JSON.stringify(value, (_key, item: unknown) => (isOdd(item) ? { [NUMBER_TAG]: Object.is(item, -0) ? "-0" : String(item) } : item)) };
}

// A number that JSON does not keep: JSON writes `null` for an infinite number and NaN, and 0 for -0.
const isOdd = (item: unknown): item is number => typeof item === "number" && (!Number.isFinite(item) || Object.is(item, -0));

// JSON keeps no map, no set and no function, and it writes `null` for an undefined item of a list. A state has none of them.
function checkValue(holder: unknown, item: unknown): void {
  if (item instanceof Map || item instanceof Set || typeof item === "function" || typeof item === "symbol") throw new TypeError("A snapshot keeps only JSON data, and the state has a value of another kind.");
  if (item === undefined && Array.isArray(holder)) throw new TypeError("A snapshot keeps only JSON data, and the state has a list with an undefined item.");
}

// The number of a tag of `rowOf`.
function untag(_key: string, item: unknown): unknown {
  if (isRecord(item) && typeof item[NUMBER_TAG] === "string" && Object.keys(item).length === 1) return Number(item[NUMBER_TAG]);
  return item;
}

// A plain object: not a list, and not an instance of a class.
function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// The value at a path of field names.
function at(root: Record<string, unknown>, path: string): unknown {
  let value: unknown = root;
  for (const key of path.split(".")) value = isRecord(value) ? value[key] : undefined;
  return value;
}

// The rows come from JSON.parse, thus each object of the read is a plain object that the read can change.
const isObject = (value: unknown): value is Record<string, unknown> => isRecord(value);

// This function puts a value at a path of field names. The objects of the path come before it in the rows.
function put(root: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  const last = keys.pop() as string;
  const holder = keys.length === 0 ? root : at(root, keys.join("."));
  if (!isObject(holder)) throw new Error(`The snapshot has the part ${path} before its object.`);
  holder[last] = value;
}

/** The time between two writes of the snapshot of the start by the instance: 30 minutes of the wall clock. */
export const START_SNAPSHOT_EVERY: Duration = 30 * 60_000;

/**
 * The least count of new events of the log since the last snapshot for a write of the instance (AL-115). In CI, a start
 * folds 136924 events in 3.2 s to 4.8 s, thus it folds 500 events in less than 20 ms. The read of a snapshot takes 0.5 s to 0.8 s.
 */
export const START_SNAPSHOT_FLOOR = 500;

/** The name of the file of the snapshot of the start of an older runtime in the home folder, next to the log. The store reads it (AL-169). */
export const START_SNAPSHOT_FILE = "snapshot.sqlite";

/** The read of the log at the open of a runtime (AL-105). */
export interface StartRead {
  /** The mark of the snapshot that the open read. It is undefined when the open folded the whole log. */
  readonly snapshot?: FoldMark;
  /** The count of the events that the open folded. */
  readonly events: number;
  /** The name of the error of the read of the snapshot. Then the open folded the whole log. */
  readonly fault?: string;
  /** The version of the old fold of the snapshot that the open upgraded (AL-153). It is undefined for a snapshot of `FOLD_VERSION`. */
  readonly upgraded?: number;
  /** The id of a new or changed source with a fetch before the mark of the snapshot (AL-306). Then the open folded the whole log. */
  readonly changed?: string;
}

/** This function gives the line of the output for the read of the log at a start. The line has counts and positions only. */
export function startReadText(start: StartRead): string {
  const folded = `${String(start.events)} events`;
  const upgraded = start.upgraded === undefined ? "" : ` It upgraded the snapshot from the fold version ${String(start.upgraded)}.`;
  if (start.snapshot !== undefined) return `The start read the snapshot at the position ${String(start.snapshot.seq)} of the log, and it folded the ${folded} after it.${upgraded}`;
  if (start.fault !== undefined) return `The read of the snapshot failed (${start.fault}). The start folded the ${folded} of the whole log.`;
  if (start.changed !== undefined) return `The snapshot has a fetch of the source ${start.changed}, which is new or changed. The start folded the ${folded} of the whole log.`;
  return `The start had no snapshot of this log and of this configuration. It folded the ${folded} of the whole log.`;
}

/** The store of the snapshot of the start in its file. */
export interface OpenedStartSnapshot {
  /** The store. It is undefined when the file did not open. Then each start folds the whole log. */
  readonly store?: SnapshotFile;
  /** The quarantine of a broken file. Then the store starts empty, and the next start folds the whole log. */
  readonly quarantined?: Quarantined;
  /** The name of the error of a file that did not open. */
  readonly fault?: string;
}

/**
 * This function opens the file of the snapshot of the start. A broken file goes into quarantine, and the store starts empty.
 * The file is a copy of a fold of the log, thus the loss of the file loses no event. The function does not throw.
 */
export function openStartSnapshot(path: string): OpenedStartSnapshot {
  try {
    const { value: store, quarantined } = openOrQuarantine(path, openSnapshotFile);
    return quarantined === undefined ? { store } : { store, quarantined };
  } catch (error) {
    return { fault: error instanceof Error ? error.name : typeof error };
  }
}

/**
 * The name of the folder of the snapshots of the start in the home folder (AL-169). The folder has one file for each key of
 * a fold. Thus the snapshot of one set of private files stays when a start uses another set.
 */
export const START_SNAPSHOTS_FOLDER = "snapshots";

/**
 * The count of the keys that the folder of the snapshots keeps (AL-169). A deploy gives a new key, and the last good set has
 * the key of the set before it. Thus three files keep the snapshot of each set that a start can use, and one more.
 */
export const START_SNAPSHOT_KEEP = 3;

/** The options of `openStartSnapshots`. */
export interface StartSnapshotsOptions {
  /** This value is the count of the keys that the folder keeps: a whole number of 1 or more. The default is `START_SNAPSHOT_KEEP`. */
  readonly keep?: number;
  /** The store calls this function for each broken file that goes into quarantine. */
  readonly onQuarantine?: (quarantined: Quarantined) => void;
}

/** This function gives the name of the file of the snapshots of a key in the folder of the snapshots. */
export function snapshotFileName(key: FoldKey): string {
  const text = /^[0-9a-f]{16,}$/u.test(key.key) ? key.key : canonicalHash({ key: key.key }, { form: "json" });
  return `${text.slice(0, 16)}.sqlite`;
}

const SNAPSHOT_OPTIONS = { wal: true, synchronous: "NORMAL", busyTimeoutMs: 5000, makeFolder: true } as const;

/** The name of the snapshots in their SQLite spans: the attribute `db.namespace`. It is a name and not a path, because a path can hold a user name. */
const SNAPSHOTS_NAMESPACE = "snapshots";

/** The store of the snapshots in one file or in a folder of files, with the limit of the automatic checkpoint of each connection (AL-222). */
export interface SnapshotFile extends Omit<FoldSnapshotFile, "checkpoint" | "setAutocheckpoint">, AutoCheckpointing {}

/**
 * This function opens one file of snapshots with `openFoldSnapshot` of `@mark1russell7/sqlite`. With the automatic checkpoint
 * off, a write in chunks does no checkpoint after each chunk: the worker of checkpoints does them (AL-222, AL-254).
 *
 * Each read of the file gets a span with the attribute `db.namespace` of `SNAPSHOTS_NAMESPACE`. The store prepares its
 * statements at its open. A statement that it prepares before the telemetry starts gets no span at any time. Thus `main.ts`
 * opens the snapshots after `startTelemetry`. A write gets no span: it inserts one row at a time, thus a span for each
 * row gives thousands of spans for one snapshot.
 */
function openSnapshotFile(file: string): SnapshotFile {
  const store = openFoldSnapshot(file, { ...SNAPSHOT_OPTIONS, trace: sqliteTrace({ namespace: SNAPSHOTS_NAMESPACE }) });
  const untraced = <T>(work: () => T): T => context.with(suppressTracing(context.active()), work);
  return {
    ...store,
    write: (key, mark, rows) => untraced(() => store.write(key, mark, rows)),
    writeInChunks: (key, mark, rows, options) => untraced(() => store.writeInChunks(key, mark, rows, options)),
    autoCheckpoint: (value) => store.setAutocheckpoint(value),
  };
}
// The files of SQLite next to a database file.
const SIDE_FILES = ["", "-wal", "-shm", "-journal"];

/**
 * This function opens the snapshots of the start in the home folder (AL-169). The store keeps the newest snapshot of each key
 * in its own file of the folder `START_SNAPSHOTS_FOLDER`, and the newest `keep` files. The file of a key does not hold the
 * version of the fold in its name. Thus the read of an old fold for an upgrade (AL-153) finds it.
 *
 * The file `START_SNAPSHOT_FILE` of an older runtime is one more file for the reads. The keep counts it, thus the store
 * removes it after `keep` writes of other keys. A broken file goes into quarantine. The function does not throw.
 */
export function openStartSnapshots(home: string, options: StartSnapshotsOptions = {}): OpenedStartSnapshot {
  const legacyPath = join(home, START_SNAPSHOT_FILE);
  const legacy = existsSync(legacyPath) ? openStartSnapshot(legacyPath) : {};
  if (legacy.quarantined !== undefined) options.onQuarantine?.(legacy.quarantined);
  try {
    const store = keyedSnapshots(join(home, START_SNAPSHOTS_FOLDER), legacy.store === undefined ? undefined : { path: legacyPath, store: legacy.store }, options);
    return legacy.quarantined === undefined ? { store } : { store, quarantined: legacy.quarantined };
  } catch (error) {
    legacy.store?.close();
    return { fault: error instanceof Error ? error.name : typeof error };
  }
}

interface OpenFile {
  readonly path: string;
  readonly store: SnapshotFile;
}

function keyedSnapshots(folder: string, legacy: OpenFile | undefined, options: StartSnapshotsOptions): SnapshotFile {
  const keep = options.keep ?? START_SNAPSHOT_KEEP;
  if (!Number.isInteger(keep) || keep < 1) throw new RangeError("The store keeps 1 or more keys.");
  mkdirSync(folder, { recursive: true });
  const files = new Map<string, OpenFile>();
  let old = legacy;
  // The limit of the automatic checkpoint of each connection, also of a file that opens later (AL-222).
  let pages = WAL_AUTO_CHECKPOINT;
  const fileOf = (key: FoldKey, make: boolean): SnapshotFile | undefined => {
    const path = join(folder, snapshotFileName(key));
    const known = files.get(path);
    if (known !== undefined) return known.store;
    if (!make && !existsSync(path)) return undefined;
    const { value: store, quarantined } = openOrQuarantine(path, openSnapshotFile);
    if (quarantined !== undefined) options.onQuarantine?.(quarantined);
    if (pages !== WAL_AUTO_CHECKPOINT) store.autoCheckpoint(pages);
    files.set(path, { path, store });
    return store;
  };
  // On Windows a file that another connection holds open (the checkpoint worker, a scanner) refuses a delete with
  // EBUSY or EPERM. The prune then keeps that file, and the next prune deletes it (AL-222).
  const remove = (path: string): void => {
    try {
      rmSync(path, { force: true });
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code !== "EBUSY" && code !== "EPERM") throw error;
    }
  };
  const drop = (file: OpenFile): void => {
    file.store.close();
    for (const side of SIDE_FILES) remove(`${file.path}${side}`);
  };
  // The newest `keep` files stay: the file of the last write, and the files with the newest changes.
  const prune = (written: string): void => {
    const candidates = readdirSync(folder)
      .filter((name) => name.endsWith(".sqlite"))
      .map((name) => join(folder, name));
    if (old !== undefined) candidates.push(old.path);
    const others = candidates.filter((path) => path !== written).sort((left, right) => changedAt(right) - changedAt(left));
    for (const path of others.slice(keep - 1)) {
      if (old?.path === path) {
        drop(old);
        old = undefined;
        continue;
      }
      const open = files.get(path);
      files.delete(path);
      if (open !== undefined) drop(open);
      else for (const side of SIDE_FILES) remove(`${path}${side}`);
    }
  };
  const closeAll = (): void => {
    for (const file of files.values()) file.store.close();
    files.clear();
    old?.store.close();
  };
  return {
    read(key, log, work) {
      const own = fileOf(key, false)?.read(key, log, work);
      return own !== undefined ? own : old?.store.read(key, log, work);
    },
    write(key, mark, rows) {
      const count = (fileOf(key, true) as SnapshotFile).write(key, mark, rows);
      prune(join(folder, snapshotFileName(key)));
      return count;
    },
    async writeInChunks(key, mark, rows, chunks) {
      const count = await (fileOf(key, true) as SnapshotFile).writeInChunks(key, mark, rows, chunks);
      prune(join(folder, snapshotFileName(key)));
      return count;
    },
    clear() {
      for (const file of files.values()) drop(file);
      files.clear();
      for (const name of readdirSync(folder)) rmSync(join(folder, name), { force: true });
      old?.store.clear();
    },
    autoCheckpoint(value) {
      for (const file of files.values()) file.store.autoCheckpoint(value);
      old?.store.autoCheckpoint(value);
      pages = value;
    },
    close: closeAll,
  };
}

// The time of the last change of a database file: its own time or the time of its WAL file, the newest of the two.
function changedAt(path: string): number {
  let newest = 0;
  for (const side of ["", "-wal"]) {
    try {
      newest = Math.max(newest, statSync(`${path}${side}`).mtimeMs);
    } catch {
      // A missing file has no time.
    }
  }
  return newest;
}
