/**
 * This module holds the checkpoints of the WAL files of the runtime in a worker thread (AL-222). `node:sqlite` is
 * synchronous. A checkpoint copies the pages of the WAL file into the database file, and it syncs that file. On a slow
 * disk, an automatic checkpoint at a commit of the main thread thus holds the event loop for seconds.
 *
 * - The worker opens its own connection to each file at each `CHECKPOINT_EVERY`, and it does `PRAGMA wal_checkpoint(PASSIVE)`.
 *   A passive checkpoint does not wait for a lock, and the writes of the main thread continue in its time.
 * - The main connections of the log, of the readings and of the snapshots then get `PRAGMA wal_autocheckpoint = 0`
 *   (`setAutocheckpoint` of `@mark1russell7/sqlite`). A worker that ends with no stop gives them `WAL_AUTO_CHECKPOINT` again.
 * - A WAL file with `WAL_BEHIND_FRAMES` pages or more gives one note. A checkpoint of `SLOW_CHECKPOINT` or more gives one note.
 * - The stop ends the worker with `terminate()`, and it does not wait for a checkpoint. SQLite keeps the file good when a
 *   checkpoint stops in its time.
 *
 * The source of the worker is the text of the functions of this module, as JavaScript in a `data:` URL, as in `block-watch.ts`.
 */
import { Worker } from "node:worker_threads";
import type { Duration } from "@mark1russell7/alerts";
import { BLOCK_WORKER_LIMITS } from "./block-watch.ts";

/** The time between two rounds of checkpoints of the worker. */
export const CHECKPOINT_EVERY: Duration = 5_000;

/** The count of pages of a WAL file that gives a note: 64 MiB with pages of 4 KiB. */
export const WAL_BEHIND_FRAMES = 16_384;

/** The time of one checkpoint that gives a note. */
export const SLOW_CHECKPOINT: Duration = 5_000;

/** The default limit of `PRAGMA wal_autocheckpoint` of SQLite, in pages. */
export const WAL_AUTO_CHECKPOINT = 1000;

/** A store with a main connection that can turn its automatic checkpoint off. */
export interface AutoCheckpointing {
  /** This function sets the limit of the automatic checkpoint of each connection of the store, in pages. */
  autoCheckpoint(pages: number): void;
}

/** The result of one `PRAGMA wal_checkpoint`: the count of pages in the WAL file, and the count that the checkpoint copied. */
export interface CheckpointResult {
  readonly busy: number;
  readonly log: number;
  readonly checkpointed: number;
}

/** A note of the worker. The file is the name of the file, with no folder. */
export type CheckpointNote =
  | { readonly kind: "behind"; readonly file: string; readonly frames: number; readonly checkpointed: number }
  | { readonly kind: "caught-up"; readonly file: string; readonly frames: number }
  | { readonly kind: "slow"; readonly file: string; readonly ms: number }
  | { readonly kind: "fault"; readonly file: string; readonly message: string };

/** The data that the main thread gives to the worker. */
export interface CheckpointData {
  /** The paths of the database files. */
  readonly files: readonly string[];
  /** The paths of the folders. Each `.sqlite` file of a folder is a database file too. */
  readonly folders: readonly string[];
  readonly every: Duration;
  readonly behindFrames: number;
  readonly slowMs: Duration;
}

/** The ports of one round of the worker. */
export interface CheckpointPorts {
  checkpoint(path: string): CheckpointResult;
  exists(path: string): boolean;
  list(folder: string): readonly string[];
  now(): number;
  note(note: CheckpointNote): void;
}

/** The state of the worker from one round to the next: the files that are behind, and the last fault of each file. */
export interface CheckpointState {
  readonly behind: Set<string>;
  readonly faults: Map<string, string>;
}

/**
 * This function does one round of checkpoints. It skips a file with no WAL file, thus it makes no file that a store removed.
 * Each note comes at a change only: a file that becomes behind, a file that catches up, a new fault and a slow checkpoint.
 */
export function checkpointRound(data: CheckpointData, ports: CheckpointPorts, state: CheckpointState): void {
  const nameOf = (path: string): string => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const files = [...data.files];
  for (const folder of data.folders) {
    let names: readonly string[] = [];
    try {
      names = ports.list(folder);
    } catch {
      // A folder that is not there has no file.
    }
    for (const name of names) if (name.endsWith(".sqlite")) files.push(`${folder}/${name}`);
  }
  for (const path of files) {
    if (!ports.exists(`${path}-wal`)) continue;
    const file = nameOf(path);
    const from = ports.now();
    let result: CheckpointResult;
    try {
      result = ports.checkpoint(path);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (state.faults.get(path) !== message) ports.note({ kind: "fault", file, message });
      state.faults.set(path, message);
      continue;
    }
    state.faults.delete(path);
    const ms = ports.now() - from;
    if (ms >= data.slowMs) ports.note({ kind: "slow", file, ms });
    if (result.log >= data.behindFrames) {
      if (!state.behind.has(path)) ports.note({ kind: "behind", file, frames: result.log, checkpointed: result.checkpointed });
      state.behind.add(path);
    } else if (state.behind.delete(path)) ports.note({ kind: "caught-up", file, frames: result.log });
  }
}

/** The constructor of a connection: the `DatabaseSync` of `node:sqlite`. */
export type OpenConnection = new (path: string) => { exec(sql: string): void; prepare(sql: string): { get(): unknown }; close(): void };

/**
 * This function does one passive checkpoint on a new connection, and then it closes the connection. A connection for each
 * checkpoint holds no file open between two rounds. Thus a store can remove a file between two rounds.
 */
export function passiveCheckpoint(Open: OpenConnection, path: string): CheckpointResult {
  const db = new Open(path);
  try {
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("PRAGMA cache_size = -64");
    const row = (db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get() ?? {}) as { busy?: unknown; log?: unknown; checkpointed?: unknown };
    return { busy: Number(row.busy ?? 0), log: Number(row.log ?? -1), checkpointed: Number(row.checkpointed ?? -1) };
  } finally {
    db.close();
  }
}

/** The ports of the worker body. */
export interface CheckpointWorkerPorts extends CheckpointPorts {
  ready(): void;
}

/** This function is the body of the worker. It does a round at each `every`, and it tells the main thread that it started. */
export function checkpointWorker(data: CheckpointData, ports: CheckpointWorkerPorts): void {
  const state: CheckpointState = { behind: new Set(), faults: new Map() };
  const round = (): void => {
    checkpointRound(data, ports, state);
    setTimeout(round, data.every);
  };
  setTimeout(round, data.every);
  ports.ready();
}

/** This function gives the source of the worker: the functions of this module that the worker uses, as one JavaScript module. */
export function checkpointSource(): string {
  return [
    'import { existsSync, readdirSync } from "node:fs";',
    'import { DatabaseSync } from "node:sqlite";',
    'import { parentPort, workerData } from "node:worker_threads";',
    ...[checkpointRound, passiveCheckpoint, checkpointWorker].map((part) => part.toString()),
    "checkpointWorker(workerData, {",
    "  checkpoint: (path) => passiveCheckpoint(DatabaseSync, path),",
    "  exists: (path) => existsSync(path),",
    "  list: (folder) => readdirSync(folder),",
    "  now: () => performance.now(),",
    "  note: (note) => parentPort.postMessage(note),",
    '  ready: () => parentPort.postMessage({ kind: "ready" }),',
    "});",
    "",
  ].join("\n");
}

/** This function gives the line of the output for a note of the worker. */
export function checkpointNoteLine(note: CheckpointNote): string {
  switch (note.kind) {
    case "behind":
      return `The WAL file of ${note.file} holds ${String(note.frames)} pages. The checkpoints of the worker do not keep up with the writes, or a read holds the file.`;
    case "caught-up":
      return `The WAL file of ${note.file} holds ${String(note.frames)} pages again. The checkpoints of the worker keep up.`;
    case "slow":
      return `A checkpoint of ${note.file} in the worker took ${(note.ms / 1000).toFixed(1)} s.`;
    case "fault":
      return `A checkpoint of ${note.file} in the worker failed: ${note.message}`;
  }
}

/** The options of `startCheckpointWorker()`. */
export interface CheckpointWorkerOptions {
  readonly files: readonly string[];
  readonly folders?: readonly string[];
  /** The time between two rounds. The default is `CHECKPOINT_EVERY`. */
  readonly every?: Duration;
  /** The count of pages of a WAL file that gives a note. The default is `WAL_BEHIND_FRAMES`. */
  readonly behindFrames?: number;
  /** The time of one checkpoint that gives a note. The default is `SLOW_CHECKPOINT`. */
  readonly slowMs?: Duration;
  /** This function gets each note of the worker. */
  readonly onNote: (note: CheckpointNote) => void;
  /** This function gets the end of a worker that `stop()` did not end: its fault, or `undefined` for an exit. */
  readonly onEnd?: (error: unknown) => void;
}

/** A running worker of checkpoints. */
export interface CheckpointWorker {
  /** This promise resolves when the worker started its timer. It rejects when the worker did not start. */
  readonly ready: Promise<void>;
  /**
   * This function ends the worker with `terminate()`. A caller that stops the runtime does not wait for the promise: a
   * checkpoint in progress ends first, and then the thread ends. A second call gives the same promise.
   */
  stop(): Promise<void>;
}

/**
 * This function starts the worker of checkpoints. The worker does not keep the process alive, and it gets no environment
 * and no flag of the process. Its output goes nowhere: the experimental warning of `node:sqlite` stays out of the log.
 */
export function startCheckpointWorker(options: CheckpointWorkerOptions): CheckpointWorker {
  const data: CheckpointData = {
    files: options.files.map((path) => path.replaceAll("\\", "/")),
    folders: (options.folders ?? []).map((path) => path.replaceAll("\\", "/")),
    every: options.every ?? CHECKPOINT_EVERY,
    behindFrames: options.behindFrames ?? WAL_BEHIND_FRAMES,
    slowMs: options.slowMs ?? SLOW_CHECKPOINT,
  };
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(checkpointSource())}`), { workerData: data, env: {}, execArgv: [], stdout: true, stderr: true, resourceLimits: BLOCK_WORKER_LIMITS });
  worker.unref();
  let stopping: Promise<void> | undefined;
  const ready = new Promise<void>((resolve, reject) => {
    worker.on("message", (message: CheckpointNote | { readonly kind: "ready" }) => {
      if (message.kind === "ready") resolve();
      else options.onNote(message);
    });
    worker.once("error", reject);
    worker.once("exit", () => reject(new Error("The worker of checkpoints ended before its start.")));
  });
  // A rejected ready with no reader does not stop the process.
  ready.catch(() => undefined);
  // An `error` event with no listener stops the process. A worker that ends with no stop gives `onEnd` one time.
  let ended = false;
  const end = (error: unknown): void => {
    if (ended || stopping !== undefined) return;
    ended = true;
    options.onEnd?.(error);
  };
  worker.on("error", (error) => end(error));
  worker.on("exit", () => end(undefined));
  return {
    ready,
    stop: () => {
      stopping ??= worker.terminate().then(() => undefined);
      return stopping;
    },
  };
}
