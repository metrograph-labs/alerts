/**
 * This module holds the store of the indicator readings: one SQLite file in the home folder, next to the event log. The
 * event log holds no reading. Thus a series with a short cadence does not make the log larger. The store deletes each
 * reading that is older than the window of a baseline.
 *
 * A broken file goes into quarantine, and the store starts empty. A source does not give its old readings again. Thus
 * each series then has no read until its history has enough values again.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { checkWith, DEFAULT_BASELINE, readingSchema, type BucketReads, type Duration, type Instant, type Reading, type SignalUnit, type SourceId } from "@mark1russell7/alerts";
import { migrate, openDatabase, openOrQuarantine, setAutocheckpoint, transaction, type Migration } from "@mark1russell7/sqlite";
import { sqliteTrace } from "@mark1russell7/sqlite/otel";
import { type AutoCheckpointing } from "./checkpoint-worker.ts";

/** The name of the file of the store in the home folder of the instance. */
export const READINGS_FILE = "readings.sqlite";

/** The time that the store keeps a reading after the window of the default baseline: one day. */
export const READING_SLACK: Duration = 86_400_000;

/** The age of the oldest reading that the store keeps by default: the window of `DEFAULT_BASELINE` and `READING_SLACK`. */
export const READING_RETENTION: Duration = DEFAULT_BASELINE.window + READING_SLACK;

/** The id of one series in the store: a source, a measure and a series. The read of a series gives each version. */
export interface SeriesRef {
  readonly source: SourceId;
  readonly measure: string;
  readonly series: string;
}

/** The order of a scan of a series: the earliest time first, or the latest time first. */
export type ScanOrder = "forward" | "back";

/**
 * The statements of the reads of a series (AL-300). Each statement is a seek of the primary key, and none sorts its rows
 * in a temporary tree. A test reads the plan of each statement. Thus a change that reads a whole history fails the test.
 */
export const SERIES_STATEMENTS = {
  firstRef: "SELECT source, measure, series FROM readings ORDER BY source, measure, series LIMIT 1",
  nextRef: "SELECT source, measure, series FROM readings WHERE (source, measure, series) > ($source, $measure, $series) ORDER BY source, measure, series LIMIT 1",
  firstVersion: "SELECT version FROM readings WHERE source = $source AND measure = $measure AND series = $series ORDER BY version LIMIT 1",
  nextVersion: "SELECT version FROM readings WHERE source = $source AND measure = $measure AND series = $series AND version > $version ORDER BY version LIMIT 1",
  forward: "SELECT body FROM readings WHERE source = $source AND measure = $measure AND series = $series AND version = $version AND at >= $from AND at <= $to ORDER BY at, observation",
  back: "SELECT body FROM readings WHERE source = $source AND measure = $measure AND series = $series AND version = $version AND at >= $from AND at <= $to ORDER BY at DESC, observation DESC",
} as const;

/** The store of the indicator readings. */
export interface ReadingStore {
  /**
   * This function adds readings in one transaction, and gives the count of the new readings. The key of a reading is its
   * source, measure, series, version, time and observation. A reading with the key of a stored reading changes nothing.
   * When the write fails, the function throws, and nothing changed.
   */
  add(readings: readonly Reading[]): number;
  /**
   * This function gives the readings of one series at `since` or later, of each version, in the order of their times.
   * The function `readSeries` of the core takes this list. A row that fails the schema of a reading gives no reading.
   */
  series(ref: SeriesRef, since: Instant): Reading[];
  /**
   * This function gives each series of the store, in the order of the source, the measure and the series. Each series is
   * one seek of the key, thus the function reads no row of a history (AL-300).
   */
  refs(): SeriesRef[];
  /**
   * This function gives each version of one series in its order: the binary order of SQLite. A reading with no version has
   * the empty text. Each version is one seek of the key (AL-300).
   */
  versions(ref: SeriesRef): string[];
  /**
   * This function gives the readings of one version of a series with a time from `from` to `to`, with the two ends
   * (AL-300). The order `forward` gives the earliest time first, and in one time the smallest observation id first.
   * The order `back` is the opposite order. The function reads one row at each step, thus a caller that stops reads no
   * more rows. A row that fails the schema of a reading gives no reading.
   */
  scan(ref: SeriesRef, version: string, from: Instant, to: Instant, order: ScanOrder): IterableIterator<Reading>;
  /**
   * This function adds the reads of the units of one bucket (AL-24) in one transaction. It gives the count of the new
   * reads. The key of a read is its bucket and its unit. A read with the key of a stored read changes nothing.
   */
  addUnitReads(reads: BucketReads): number;
  /** This function gives the reads of the units of each bucket at `since` or later, in the order of the buckets. */
  unitReads(since: Instant): BucketReads[];
  /**
   * This function deletes each reading before `before`, and gives the count of the deleted readings. It also deletes the
   * reads of the units of each bucket before `before`.
   */
  prune(before: Instant): number;
  /** This function gives the count of the readings in the store. */
  count(): number;
  close(): void;
}

/** The store of the readings in a SQLite file. */
export interface FileReadingStore extends ReadingStore, AutoCheckpointing {
  /** The quarantine folder of a broken file, or `undefined` when the file opened. */
  readonly quarantined: string | undefined;
}

// The version of a reading with no version is the empty text, thus the key has no NULL column.
const MIGRATIONS: readonly Migration<DatabaseSync>[] = [
  `CREATE TABLE readings (
    source TEXT NOT NULL,
    measure TEXT NOT NULL,
    series TEXT NOT NULL,
    version TEXT NOT NULL,
    at INTEGER NOT NULL,
    observation TEXT NOT NULL,
    body TEXT NOT NULL,
    PRIMARY KEY (source, measure, series, version, at, observation)
  ) WITHOUT ROWID;
  CREATE INDEX readings_at ON readings (at);`,
];

// The reads of the units (AL-24) are a part of the file with its own version. Thus an older build opens the file: it
// reads only the version of the readings, and it does not know the table.
const UNIT_READS_PART = "unit-reads";
const UNIT_READS_MIGRATIONS: readonly Migration<DatabaseSync>[] = [
  `CREATE TABLE unit_reads (
    bucket INTEGER NOT NULL,
    unit TEXT NOT NULL,
    signal INTEGER NOT NULL,
    PRIMARY KEY (bucket, unit)
  ) WITHOUT ROWID;`,
];

// The body of a row, or `undefined` for a row with a problem. A later build can change the form of a reading.
function readingOf(body: unknown): Reading | undefined {
  if (typeof body !== "string") return undefined;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return undefined;
  }
  const checked = checkWith(readingSchema, value);
  return checked.tag === "ok" ? checked.value : undefined;
}

// The statements of the store that are not in `SERIES_STATEMENTS`.
const STATEMENTS = {
  put: `INSERT INTO readings (source, measure, series, version, at, observation, body) VALUES ($source, $measure, $series, $version, $at, $observation, $body)
     ON CONFLICT DO NOTHING`,
  read: "SELECT body FROM readings WHERE source = $source AND measure = $measure AND series = $series AND at >= $since ORDER BY at, observation, version",
  drop: "DELETE FROM readings WHERE at < $before",
  total: "SELECT count(*) AS n FROM readings",
  putUnit: "INSERT INTO unit_reads (bucket, unit, signal) VALUES ($bucket, $unit, $signal) ON CONFLICT DO NOTHING",
  readUnits: "SELECT bucket, unit, signal FROM unit_reads WHERE bucket >= $since ORDER BY bucket, unit",
  dropUnits: "DELETE FROM unit_reads WHERE bucket < $before",
} as const;

/** The name of the store in its SQLite spans: the attribute `db.namespace`. It is a name and not a path, because a path can hold a user name. */
const READINGS_NAMESPACE = "readings";

/**
 * This function opens the store in a SQLite file, and makes its folder. A file that does not open goes into quarantine,
 * and the store starts empty. The file is in WAL mode with `synchronous` at `NORMAL`. Thus a crash can lose the last
 * writes: a gap in a series, not a wrong value.
 */
export function openReadingStore(path: string): FileReadingStore {
  const open = (file: string): DatabaseSync => {
    const db = openDatabase(file, { wal: true, synchronous: "NORMAL", busyTimeoutMs: 5000, makeFolder: true, trace: sqliteTrace({ namespace: READINGS_NAMESPACE }) });
    try {
      migrate(db, MIGRATIONS);
      // A newer part keeps its table. A read of the units that then fails goes to the hook of the faults, not to quarantine.
      migrate(db, UNIT_READS_MIGRATIONS, { part: UNIT_READS_PART, newer: "keep" });
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  };
  const { value: db, quarantined } = openOrQuarantine(path, open);
  // Each call prepares its statements. The store keeps no statement from its open, thus a store that opened before the
  // telemetry started also gives a span for each statement.
  const refOfRow = (row: Record<string, SQLOutputValue> | undefined): SeriesRef | undefined =>
    row === undefined ? undefined : { source: String(row["source"]) as SourceId, measure: String(row["measure"]), series: String(row["series"]) };
  return {
    quarantined: quarantined?.folder,
    add: (readings) =>
      transaction(db, () => {
        const put = db.prepare(STATEMENTS.put);
        let added = 0;
        for (const reading of readings) {
          const { source, measure, series, at, observation } = reading;
          const result = put.run({ source, measure, series, version: reading.version ?? "", at, observation, body: JSON.stringify(reading) });
          added += Number(result.changes);
        }
        return added;
      }),
    series: (ref, since) =>
      db.prepare(STATEMENTS.read).all({ source: ref.source, measure: ref.measure, series: ref.series, since }).flatMap((row) => readingOf(row["body"]) ?? []),
    refs: () => {
      // A skip scan: each next series is one seek after the key of the series before it.
      const refs: SeriesRef[] = [];
      const firstRef = db.prepare(SERIES_STATEMENTS.firstRef);
      const nextRef = db.prepare(SERIES_STATEMENTS.nextRef);
      for (let ref = refOfRow(firstRef.get()); ref !== undefined; ref = refOfRow(nextRef.get({ ...ref }))) refs.push(ref);
      return refs;
    },
    versions: (ref) => {
      const key = { source: ref.source, measure: ref.measure, series: ref.series };
      const versions: string[] = [];
      const firstVersion = db.prepare(SERIES_STATEMENTS.firstVersion);
      const nextVersion = db.prepare(SERIES_STATEMENTS.nextVersion);
      for (let row = firstVersion.get(key); row !== undefined; row = nextVersion.get({ ...key, version: versions.at(-1)! })) versions.push(String(row["version"]));
      return versions;
    },
    scan: function* (ref, version, from, to, order) {
      for (const row of db.prepare(SERIES_STATEMENTS[order]).iterate({ source: ref.source, measure: ref.measure, series: ref.series, version, from, to })) {
        const reading = readingOf(row["body"]);
        if (reading !== undefined) yield reading;
      }
    },
    addUnitReads: (reads) =>
      transaction(db, () => {
        const putUnit = db.prepare(STATEMENTS.putUnit);
        let added = 0;
        for (const { unit, signal } of reads.units) added += Number(putUnit.run({ bucket: reads.bucket, unit, signal: signal ? 1 : 0 }).changes);
        return added;
      }),
    unitReads: (since) => {
      const buckets: { bucket: Instant; units: SignalUnit[] }[] = [];
      for (const row of db.prepare(STATEMENTS.readUnits).all({ since })) {
        const bucket = Number(row["bucket"]);
        if (buckets.at(-1)?.bucket !== bucket) buckets.push({ bucket, units: [] });
        buckets.at(-1)?.units.push({ unit: String(row["unit"]), signal: Number(row["signal"]) !== 0 });
      }
      return buckets;
    },
    prune: (before) =>
      transaction(db, () => {
        db.prepare(STATEMENTS.dropUnits).run({ before });
        return Number(db.prepare(STATEMENTS.drop).run({ before }).changes);
      }),
    count: () => Number(db.prepare(STATEMENTS.total).get()?.["n"] ?? 0),
    // The worker of checkpoints turns the automatic checkpoint of this connection off (AL-222).
    autoCheckpoint: (pages) => setAutocheckpoint(db, pages),
    close: () => db.close(),
  };
}
