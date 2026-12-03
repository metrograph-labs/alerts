import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, setAutocheckpoint, type CheckpointNote } from "@mark1russell7/sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkpointNoteLine, startRuntimeCheckpoints } from "./checkpoint-worker.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "alerts-checkpoint-"));
  folders.push(path);
  return path;
}

// The rounds of the worker have their tests in `@mark1russell7/sqlite` (AL-254). These tests hold the runtime part only.
describe("the lines of the notes of the worker (AL-222)", () => {
  it("gives one line for each kind of note", () => {
    const notes: CheckpointNote[] = [
      { kind: "behind", file: "runtime.sqlite", pages: 150, checkpointed: 20 },
      { kind: "caught-up", file: "runtime.sqlite", pages: 10 },
      { kind: "slow", file: "runtime.sqlite", ms: 2_500 },
      { kind: "fault", file: "readings.sqlite", message: "disk I/O error" },
    ];
    expect(notes.map(checkpointNoteLine)).toEqual([
      "The WAL file of runtime.sqlite holds 150 pages. The checkpoints of the worker do not keep up with the writes, or a read holds the file.",
      "The WAL file of runtime.sqlite holds 10 pages again. The checkpoints of the worker keep up.",
      "A checkpoint of runtime.sqlite in the worker took 2.5 s.",
      "A checkpoint of readings.sqlite in the worker failed: disk I/O error",
    ]);
  });
});

describe("the worker of checkpoints of the runtime (AL-222)", () => {
  it("checkpoints a WAL file that the writes of the main connection grow, and its stop ends it", async () => {
    const path = join(folder(), "store.sqlite");
    const db = openDatabase(path, { wal: true, synchronous: "NORMAL" });
    try {
      setAutocheckpoint(db, 0);
      db.exec("CREATE TABLE rows (n INTEGER PRIMARY KEY, body TEXT NOT NULL)");
      const insert = db.prepare("INSERT INTO rows (body) VALUES (?)");
      for (let n = 0; n < 200; n += 1) insert.run("x".repeat(1000));
      // With no automatic checkpoint, the pages are in the WAL file only.
      const before = statSync(path).size;
      expect(statSync(`${path}-wal`).size).toBeGreaterThan(100_000);
      const notes: CheckpointNote[] = [];
      const ends: unknown[] = [];
      const worker = startRuntimeCheckpoints({ files: [path], everyMs: 20, onNote: (note) => notes.push(note), onEnd: (error) => ends.push(error) });
      await worker.ready;
      // The checkpoint of the worker copies the pages into the database file.
      await vi.waitFor(() => expect(statSync(path).size).toBeGreaterThan(before + 100_000), { timeout: 10_000, interval: 20 });
      await worker.stop();
      // After the stop, no checkpoint comes: the new pages stay in the WAL file.
      const stopped = statSync(path).size;
      for (let n = 0; n < 200; n += 1) insert.run("y".repeat(1000));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(statSync(path).size).toBe(stopped);
      // A stop is not an end with a fault.
      expect(ends).toEqual([]);
      expect(notes).toEqual([]);
    } finally {
      db.close();
    }
  });
});
