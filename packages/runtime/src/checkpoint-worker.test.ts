import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, setAutocheckpoint } from "@mark1russell7/sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkpointNoteLine, checkpointRound, startCheckpointWorker, type CheckpointData, type CheckpointNote, type CheckpointPorts, type CheckpointResult, type CheckpointState } from "./checkpoint-worker.ts";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

function folder(): string {
  const path = mkdtempSync(join(tmpdir(), "alerts-checkpoint-"));
  folders.push(path);
  return path;
}

const DATA: CheckpointData = { files: ["/data/runtime.sqlite", "/data/readings.sqlite"], folders: ["/data/snapshots"], every: 5_000, behindFrames: 100, slowMs: 1_000 };

// The ports of one round with a script of results. Each checkpoint takes `ms` on the fake clock.
function ports(results: Map<string, CheckpointResult | Error>, wal: Set<string>, ms = 10): CheckpointPorts & { readonly notes: CheckpointNote[]; readonly done: string[] } {
  let now = 0;
  const notes: CheckpointNote[] = [];
  const done: string[] = [];
  return {
    notes,
    done,
    checkpoint: (path) => {
      done.push(path);
      now += ms;
      const result = results.get(path) ?? { busy: 0, log: 0, checkpointed: 0 };
      if (result instanceof Error) throw result;
      return result;
    },
    exists: (path) => wal.has(path),
    list: () => ["a.sqlite", "a.sqlite-wal", "b.sqlite", "notes.txt"],
    now: () => now,
    note: (note) => notes.push(note),
  };
}

describe("the round of checkpoints (AL-222)", () => {
  it("checkpoints each file with a WAL file, also each database file of a folder", () => {
    const wal = new Set(["/data/runtime.sqlite-wal", "/data/snapshots/a.sqlite-wal"]);
    const round = ports(new Map(), wal);
    checkpointRound(DATA, round, { behind: new Set(), faults: new Map() });
    // A file with no WAL file gets no checkpoint, thus the worker makes no file that a store removed.
    expect(round.done).toEqual(["/data/runtime.sqlite", "/data/snapshots/a.sqlite"]);
    expect(round.notes).toEqual([]);
  });

  it("gives a note when a WAL file becomes large, when it is small again, and for a new fault", () => {
    const wal = new Set(["/data/runtime.sqlite-wal", "/data/readings.sqlite-wal"]);
    const results = new Map<string, CheckpointResult | Error>([
      ["/data/runtime.sqlite", { busy: 0, log: 150, checkpointed: 20 }],
      ["/data/readings.sqlite", new Error("disk I/O error")],
    ]);
    const state: CheckpointState = { behind: new Set(), faults: new Map() };
    const round = ports(results, wal);
    checkpointRound(DATA, round, state);
    checkpointRound(DATA, round, state);
    // Each note comes at a change only.
    expect(round.notes).toEqual([
      { kind: "behind", file: "runtime.sqlite", frames: 150, checkpointed: 20 },
      { kind: "fault", file: "readings.sqlite", message: "disk I/O error" },
    ]);
    results.set("/data/runtime.sqlite", { busy: 0, log: 10, checkpointed: 10 });
    results.set("/data/readings.sqlite", { busy: 0, log: 0, checkpointed: 0 });
    checkpointRound(DATA, round, state);
    expect(round.notes.slice(2)).toEqual([{ kind: "caught-up", file: "runtime.sqlite", frames: 10 }]);
    expect(state.faults.size).toBe(0);
  });

  it("gives a note for a slow checkpoint", () => {
    const round = ports(new Map(), new Set(["/data/runtime.sqlite-wal"]), 2_500);
    checkpointRound(DATA, round, { behind: new Set(), faults: new Map() });
    expect(round.notes).toEqual([{ kind: "slow", file: "runtime.sqlite", ms: 2_500 }]);
    expect(checkpointNoteLine(round.notes[0]!)).toBe("A checkpoint of runtime.sqlite in the worker took 2.5 s.");
  });
});

describe("the worker of checkpoints (AL-222)", () => {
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
      const worker = startCheckpointWorker({ files: [path], every: 20, onNote: (note) => notes.push(note), onEnd: (error) => ends.push(error) });
      await worker.ready;
      // The checkpoint of the worker copies the pages into the database file.
      await vi.waitFor(() => expect(statSync(path).size).toBeGreaterThan(before + 100_000), { timeout: 10_000, interval: 20 });
      await worker.stop();
      // After the stop, no checkpoint comes: the new pages stay in the WAL file.
      const stopped = statSync(path).size;
      for (let n = 0; n < 200; n += 1) insert.run("y".repeat(1000));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(statSync(path).size).toBe(stopped);
      // A stop is not an end with a fault, and a second stop gives the same promise.
      expect(ends).toEqual([]);
      expect(worker.stop()).toBe(worker.stop());
      expect(notes).toEqual([]);
    } finally {
      db.close();
    }
  });
});
