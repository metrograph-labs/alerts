/**
 * This module holds the memory watch of the host of this copy (AL-285). Each pass reads the free memory of the host and the
 * count of its out-of-memory stops. The core makes the system reports from the watch (`MemoryWatch` of `system-reports.ts`).
 *
 * - The free memory is the field `MemAvailable` of `/proc/meminfo`.
 * - The count of the stops is the field `oom_kill` of `/proc/vmstat`, since the start of the host.
 * - A stop that stopped the runtime shows at the next start: the memory status file of the last run holds the old count.
 * - This module imports no module of the runtime. The module `instance.ts` imports it, and an import of `host.ts` makes a loop.
 */
import { MEMORY_FLOOR, MEMORY_HOLD, type Duration, type Instant, type MemoryConfig, type MemoryKill, type MemoryWatch } from "@mark1russell7/alerts";

/** The count of the stops that the watch keeps. The system report shows only the latest stop. */
export const MEMORY_KILLS_KEPT = 8;

/** The count of the bytes in one mebibyte. */
const MIB = 1024 * 1024;

/** The path of the memory counts of a Linux host. */
export const MEMINFO_PATH = "/proc/meminfo";

/** The path of the counts of the virtual memory of a Linux host. */
export const VMSTAT_PATH = "/proc/vmstat";

/** The path of the state of this process on a Linux host. It has the parts of the resident memory and the memory in swap. */
export const STATUS_PATH = "/proc/self/status";

/**
 * This function reads the numbers of the named fields from the text of a file of `/proc`. It reads the lines of
 * `/proc/meminfo` (`MemTotal:  1024 kB`) and of `/proc/vmstat` (`pswpin 10`). A value in kB becomes a value in bytes. A
 * field with no line has no value.
 */
export function procFields<N extends string>(text: string, names: readonly N[]): Partial<Record<N, number>> {
  const fields: Partial<Record<N, number>> = {};
  for (const line of text.split("\n")) {
    const match = /^(\w+):?\s+(\d+)(\s+kB)?\s*$/.exec(line);
    if (match === null) continue;
    const name = match[1] as N;
    if (!names.includes(name)) continue;
    fields[name] = Number(match[2]) * (match[3] === undefined ? 1 : 1024);
  }
  return fields;
}

/** The options of `hostMemoryWatch()`. */
export interface HostMemoryOptions {
  /** The floor of the free memory in bytes. */
  readonly floor: number;
  /**
   * This function gives the floor that the history of the free memory of the host measures, in bytes (AL-312), or `undefined`.
   * When it gives a value, the watch uses it in place of `floor`.
   */
  readonly measured?: () => number | undefined;
  /** The time below the floor before a report. */
  readonly hold: Duration;
  /** This function reads a small file synchronously. A file that is not there gives `undefined`. */
  readonly read: (path: string) => string | undefined;
  /**
   * The count of the stops of the host at the last write of the memory status file of the last run. A larger count at the first
   * read is a stop since that write. With no count, the first read is the base.
   */
  readonly lastKills?: number;
}

/** The memory watch of the host. */
export interface HostMemoryWatch {
  /** This function reads the host one time, and it gives the watch at the time `at`. */
  readonly memory: (at: Instant) => MemoryWatch;
}

/**
 * This function gives the memory watch of the host. A failed read of `/proc/meminfo` keeps the span of the low memory. Then
 * the watch has no read, and the core keeps the open line. A smaller count of the stops is a new start of the host: it is the new base.
 */
export function hostMemoryWatch(options: HostMemoryOptions): HostMemoryWatch {
  const { hold, read } = options;
  let base = options.lastKills;
  let lowSince: Instant | undefined;
  let kills: readonly MemoryKill[] = [];
  return {
    memory: (at) => {
      const floor = options.measured?.() ?? options.floor;
      const available = procFields(read(MEMINFO_PATH) ?? "", ["MemAvailable"]).MemAvailable;
      const count = procFields(read(VMSTAT_PATH) ?? "", ["oom_kill"]).oom_kill;
      if (available !== undefined) lowSince = available < floor ? (lowSince ?? at) : undefined;
      if (count !== undefined) {
        if (base !== undefined && count > base) kills = [...kills, { at, count }].slice(-MEMORY_KILLS_KEPT);
        base = count;
      }
      return {
        floor,
        hold,
        ...(available === undefined ? {} : { read: { at, available } }),
        ...(lowSince === undefined ? {} : { lowSince }),
        kills,
      };
    },
  };
}

/**
 * This function gives the floor and the time of the watch of a host, or `undefined` for no watch. The field `memory` of the
 * settings of the copy comes first. Without it, a Linux host has the floor `MEMORY_FLOOR` and the time `MEMORY_HOLD`.
 */
export function memoryWatchSettings(memory: MemoryConfig | undefined, linux: boolean): { readonly floor: number; readonly hold: Duration } | undefined {
  if (memory !== undefined) return { floor: memory.floor * MIB, hold: memory.hold ?? MEMORY_HOLD };
  return linux ? { floor: MEMORY_FLOOR * MIB, hold: MEMORY_HOLD } : undefined;
}

/** This function reads the count of the stops from the text of a memory status file, or `undefined`. A bad text gives `undefined`. */
export function statusKills(text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  try {
    const status = JSON.parse(text) as { readonly host?: { readonly oomKills?: unknown } };
    const count = status.host?.oomKills;
    return typeof count === "number" && Number.isInteger(count) && count >= 0 ? count : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The node flags of the runtime on a small host. With no limit, the half of the new space of V8 grows to 16 MiB or more.
 * V8 keeps these pages in the heap. The script `packages/testkit/scripts/native-memory.ts` measured a limit of 8 MiB.
 * The resident memory was 39 MB lower at the same CPU time, and it was lower in each of 6 rounds.
 *
 * The memory outside the heap did not change. The setting `MALLOC_ARENA_MAX=2` alone made it 19 MB lower. With this flag it
 * gave no clear gain, thus the runtime does not set it.
 */
export const SMALL_HOST_FLAGS: readonly string[] = ["--max-semi-space-size=8"];
