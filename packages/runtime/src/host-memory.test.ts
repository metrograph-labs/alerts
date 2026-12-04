import { MEMORY_FLOOR, MEMORY_HOLD } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { hostMemoryWatch, MEMORY_KILLS_KEPT, memoryWatchSettings, statusKills } from "./host-memory.ts";
import { MEMINFO_PATH, VMSTAT_PATH } from "./host-memory.ts";

const MIB = 1024 * 1024;
const AT = Date.UTC(2026, 11, 2, 12);

// Made-up round numbers. They are not the memory of a real host.
const meminfo = (availableKib: number): string => [`MemTotal:        1000000 kB`, `MemAvailable:   ${String(availableKib)} kB`, ""].join("\n");
const vmstat = (kills: number): string => [`pswpin 10`, `pswpout 20`, `oom_kill ${String(kills)}`, ""].join("\n");

// A fake host: each read gives the current text of the file, or undefined.
function host(start: { readonly available?: number; readonly kills?: number }) {
  const files = { available: start.available, kills: start.kills };
  const read = (path: string): string | undefined => {
    if (path === MEMINFO_PATH) return files.available === undefined ? undefined : meminfo(files.available);
    if (path === VMSTAT_PATH) return files.kills === undefined ? undefined : vmstat(files.kills);
    return undefined;
  };
  return { files, read };
}

describe("the memory watch of the host (AL-285)", () => {
  it("starts a span below the floor, keeps its start, and ends it at a read above the floor", () => {
    const fake = host({ available: 400 * 1024, kills: 0 });
    const watch = hostMemoryWatch({ floor: 100 * MIB, hold: MEMORY_HOLD, read: fake.read });
    expect(watch.memory(AT)).toEqual({ floor: 100 * MIB, hold: MEMORY_HOLD, read: { at: AT, available: 400 * MIB }, kills: [] });
    fake.files.available = 60 * 1024;
    expect(watch.memory(AT + 60_000).lowSince).toBe(AT + 60_000);
    fake.files.available = 30 * 1024;
    expect(watch.memory(AT + 120_000)).toMatchObject({ read: { at: AT + 120_000, available: 30 * MIB }, lowSince: AT + 60_000 });
    // A failed read keeps the span, and the watch has no read.
    fake.files.available = undefined;
    const unread = watch.memory(AT + 180_000);
    expect(unread.read).toBeUndefined();
    expect(unread.lowSince).toBe(AT + 60_000);
    fake.files.available = 300 * 1024;
    expect(watch.memory(AT + 240_000).lowSince).toBeUndefined();
  });

  it("uses the measured floor in place of the given floor when the history gives one (AL-312)", () => {
    const fake = host({ available: 150 * 1024, kills: 0 });
    let measured: number | undefined;
    const watch = hostMemoryWatch({ floor: 100 * MIB, hold: MEMORY_HOLD, read: fake.read, measured: () => measured });
    // With no measured floor, the given floor holds: 150 MiB is above 100 MiB.
    expect(watch.memory(AT)).toMatchObject({ floor: 100 * MIB });
    expect(watch.memory(AT).lowSince).toBeUndefined();
    // A measured floor of 200 MiB puts the same read below the floor.
    measured = 200 * MIB;
    expect(watch.memory(AT + 60_000)).toMatchObject({ floor: 200 * MIB, lowSince: AT + 60_000 });
    // When the history gives no floor again, the given floor holds again, and the span ends.
    measured = undefined;
    expect(watch.memory(AT + 120_000)).toMatchObject({ floor: 100 * MIB });
    expect(watch.memory(AT + 120_000).lowSince).toBeUndefined();
  });

  it("gives a kill for each growth of the count, and takes a smaller count as a new base", () => {
    const fake = host({ available: 400 * 1024, kills: 2 });
    const watch = hostMemoryWatch({ floor: 100 * MIB, hold: MEMORY_HOLD, read: fake.read });
    // With no old count, the first read is the base.
    expect(watch.memory(AT).kills).toEqual([]);
    fake.files.kills = 3;
    expect(watch.memory(AT + 60_000).kills).toEqual([{ at: AT + 60_000, count: 3 }]);
    expect(watch.memory(AT + 120_000).kills).toEqual([{ at: AT + 60_000, count: 3 }]);
    // A new start of the host sets the count to 0: no kill.
    fake.files.kills = 0;
    expect(watch.memory(AT + 180_000).kills).toHaveLength(1);
    fake.files.kills = 1;
    expect(watch.memory(AT + 240_000).kills).toEqual([{ at: AT + 60_000, count: 3 }, { at: AT + 240_000, count: 1 }]);
    for (let count = 2; count < 2 + MEMORY_KILLS_KEPT; count += 1) {
      fake.files.kills = count;
      watch.memory(AT + count * 60_000);
    }
    expect(watch.memory(AT + 9_000_000).kills).toHaveLength(MEMORY_KILLS_KEPT);
  });

  it("gives a kill at the first read when the count is larger than the count of the last run", () => {
    const fake = host({ available: 400 * 1024, kills: 5 });
    expect(hostMemoryWatch({ floor: 100 * MIB, hold: MEMORY_HOLD, read: fake.read, lastKills: 4 }).memory(AT).kills).toEqual([{ at: AT, count: 5 }]);
    expect(hostMemoryWatch({ floor: 100 * MIB, hold: MEMORY_HOLD, read: fake.read, lastKills: 5 }).memory(AT).kills).toEqual([]);
  });

  it("reads the old count from the status file, and refuses a bad text", () => {
    expect(statusKills(`${JSON.stringify({ format: 1, host: { MemAvailable: 1, oomKills: 7 } })}\n`)).toBe(7);
    for (const text of [undefined, "", "{", JSON.stringify({ format: 1 }), JSON.stringify({ host: { oomKills: -1 } }), JSON.stringify({ host: { oomKills: 1.5 } }), JSON.stringify({ host: { oomKills: "7" } })]) expect(statusKills(text)).toBeUndefined();
  });

  it("runs on a Linux host with the defaults, and on another host only with the setting of the copy", () => {
    expect(memoryWatchSettings(undefined, true)).toEqual({ floor: MEMORY_FLOOR * MIB, hold: MEMORY_HOLD });
    expect(memoryWatchSettings(undefined, false)).toBeUndefined();
    expect(memoryWatchSettings({ floor: 200 }, false)).toEqual({ floor: 200 * MIB, hold: MEMORY_HOLD });
    expect(memoryWatchSettings({ floor: 50, hold: 60_000 }, true)).toEqual({ floor: 50 * MIB, hold: 60_000 });
  });
});
