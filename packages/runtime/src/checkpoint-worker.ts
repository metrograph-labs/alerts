/**
 * This module holds the checkpoints of the WAL files of the runtime in a worker thread (AL-222). The worker is
 * `startCheckpointWorker` of `@mark1russell7/sqlite` (AL-254). This module gives it the memory limits of the workers of
 * the runtime, and it gives the line of the output for each note.
 *
 * - The worker does `PRAGMA wal_checkpoint(PASSIVE)` on each file at each round, on its own connection.
 * - The main connections of the log, of the readings and of the snapshots then get `PRAGMA wal_autocheckpoint = 0`.
 *   A worker that ends with no stop gives them `WAL_AUTO_CHECKPOINT` again.
 */
import { DEFAULT_AUTOCHECKPOINT_PAGES, startCheckpointWorker, type CheckpointNote, type CheckpointWorker, type CheckpointWorkerOptions } from "@mark1russell7/sqlite";
import { BLOCK_WORKER_LIMITS } from "./block-watch.ts";

/** The default limit of `PRAGMA wal_autocheckpoint` of SQLite, in pages. */
export const WAL_AUTO_CHECKPOINT: number = DEFAULT_AUTOCHECKPOINT_PAGES;

/** A store with a main connection that can turn its automatic checkpoint off. */
export interface AutoCheckpointing {
  /** This function sets the limit of the automatic checkpoint of each connection of the store, in pages. */
  autoCheckpoint(pages: number): void;
}

/** The options of `startRuntimeCheckpoints()`: the options of `startCheckpointWorker`, with no memory limits. */
export type RuntimeCheckpointOptions = Omit<CheckpointWorkerOptions, "resourceLimits">;

/** This function starts the worker of checkpoints of `@mark1russell7/sqlite` with the memory limits of the workers of the runtime. */
export function startRuntimeCheckpoints(options: RuntimeCheckpointOptions): CheckpointWorker {
  return startCheckpointWorker({ ...options, resourceLimits: BLOCK_WORKER_LIMITS });
}

/** This function gives the line of the output for a note of the worker. */
export function checkpointNoteLine(note: CheckpointNote): string {
  switch (note.kind) {
    case "behind":
      return `The WAL file of ${note.file} holds ${String(note.pages)} pages. The checkpoints of the worker do not keep up with the writes, or a read holds the file.`;
    case "caught-up":
      return `The WAL file of ${note.file} holds ${String(note.pages)} pages again. The checkpoints of the worker keep up.`;
    case "slow":
      return `A checkpoint of ${note.file} in the worker took ${(note.ms / 1000).toFixed(1)} s.`;
    case "fault":
      return `A checkpoint of ${note.file} in the worker failed: ${note.message}`;
  }
}
