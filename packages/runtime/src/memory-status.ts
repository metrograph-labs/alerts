/**
 * This module holds the memory status file of the runtime child (AL-256). The child writes the file next to the log of the
 * program one time in each minute. The file is small JSON. An operator reads it on a host with little free memory, where a
 * read of the whole log is not possible.
 *
 * - The memory of the host comes from `/proc/meminfo` and `/proc/vmstat`. A host with no `/proc` gives no field of the host.
 * - The memory of the child comes from `process.memoryUsage()` and the heap limit of V8.
 * - The native memory of the child comes from `/proc/self/status`: its anonymous pages, in memory and in swap, less the heap.
 * - The blocks come from the tally of the blocks of the main thread (`blockTally()` of `block-watch.ts`).
 * - The garbage collection comes from the tally of its pauses (`gcTally()` of `gc-tally.ts`, AL-274).
 *
 * - Each write also gives the memory of the host to the hook `onHost` (AL-312). The gauges of `host-metrics.ts` read it.
 *
 * This file only shows the memory. It changes no setting of the runtime.
 */
import { join } from "node:path";
import type { Duration, Instant } from "@mark1russell7/alerts";
import type { Clock } from "@mark1russell7/algebra/clock";
import { workerLoop, type WorkerLoop } from "@mark1russell7/service";
import { BLOCK_TALLY_LEAST, type BlockTally, type PhaseScope } from "./block-watch.ts";
import { GC_KINDS, type GcKind, type GcTally, type GcTotal } from "./gc-tally.ts";
import { hostFolder, RUNTIME_PROGRAM } from "./host.ts";
import { MEMINFO_PATH, procFields, STATUS_PATH, VMSTAT_PATH } from "./host-memory.ts";

/** The name of the memory status file in the folder of the logs of the host. */
export const MEMORY_STATUS_FILE: string = `${RUNTIME_PROGRAM}-memory.json`;

/** This function gives the path of the memory status file: next to the log of the program, in `host/logs`. */
export const memoryStatusPath = (home: string): string => join(hostFolder(home), "logs", MEMORY_STATUS_FILE);

/** The time between two writes of the file. */
export const MEMORY_STATUS_EVERY: Duration = 60_000;

/** The largest size of the text of the file in bytes. The troughs of the heap (AL-274) add approximately 450 bytes at most. */
export const MEMORY_STATUS_LIMIT = 3_072;

/** The count of the phases with blocks that the file names. The other phases go into one count. */
export const MEMORY_STATUS_PHASES = 8;

/** This module gives the `/proc` reader of `host-memory.ts` again, under its old names. */
export { MEMINFO_PATH, procFields, VMSTAT_PATH };

/** The fields of `/proc/meminfo` that the file holds, in bytes. */
export const MEMINFO_FIELDS = ["MemAvailable", "MemTotal", "SwapTotal", "SwapFree", "Cached"] as const;

/**
 * The fields of `/proc/vmstat` that the file holds, since the start of the host. They are the pages of swap in and of swap
 * out, and the count of the out-of-memory stops.
 */
export const VMSTAT_FIELDS = ["pswpin", "pswpout", "oom_kill"] as const;

/**
 * The memory of the host in bytes, and the pages of swap in and out since the last write. The field `oomKills` is the count
 * of the out-of-memory stops since the start of the host (AL-285). The next start reads it. Each field can be absent.
 */
export type HostMemory = Partial<Record<(typeof MEMINFO_FIELDS)[number], number>> & {
  readonly swapInPages?: number;
  readonly swapOutPages?: number;
  readonly oomKills?: number;
};

/** The memory of the child in bytes: the fields of `process.memoryUsage()` and the heap limit of V8. */
export interface ChildMemory {
  readonly rss: number;
  readonly heapUsed: number;
  readonly heapTotal: number;
  readonly external: number;
  readonly arrayBuffers: number;
  readonly heapLimit: number;
  /**
   * The memory outside the heap: the anonymous pages in memory and in swap, less `heapTotal`. It holds the memory of
   * malloc, of the worker threads and the pages that V8 did not return yet. A host with no `/proc` has no value.
   */
  readonly native?: number;
}

/** The text of the memory status file. Each time is an ISO 8601 text. */
export interface MemoryStatus {
  readonly format: 1;
  /** The time of the write on the wall clock. */
  readonly at: string;
  /** The start of the child. */
  readonly startedAt: string;
  /** The good start of the child: the startup of the service and one pass. A child that is not ready has no value. */
  readonly readyAt?: string;
  /** The memory of the host. A host with no `/proc` has no value. */
  readonly host?: HostMemory;
  readonly child: ChildMemory;
  readonly blocks: {
    /** The least size of a block in each count. */
    readonly least: Duration;
    /** The count of the blocks of each phase, for the `MEMORY_STATUS_PHASES` phases with the most blocks. */
    readonly counts: Readonly<Record<string, number>>;
    /** The count of the blocks of the other phases. */
    readonly others: number;
    /** The longest blocks since the good start, the longest first. */
    readonly longest: readonly { readonly phase: string; readonly ms: Duration; readonly at: string; readonly gcMs?: Duration }[];
  };
  /** The garbage collection since the start of the child (AL-274). A child with no observer has no value. */
  readonly gc?: {
    /** The count and the sum in milliseconds of the pauses of each kind. */
    readonly totals: Readonly<Record<GcKind, GcTotal>>;
    /** The longest pauses, the longest first. */
    readonly longest: readonly { readonly kind: GcKind; readonly ms: Duration; readonly at: string }[];
    /**
     * The troughs of the used heap (AL-274), the oldest first. The first value of a pair is the start of a span, in minutes
     * since the start of the child. The second value is the least used heap after a major pause in that span, in KiB. A
     * tally with no troughs has no value.
     */
    readonly troughs?: readonly (readonly [number, number])[];
  };
}

/** The data of one write of the file. */
export interface MemoryStatusInput {
  readonly at: Instant;
  readonly startedAt: Instant;
  readonly readyAt?: Instant;
  readonly host?: HostMemory;
  readonly child: ChildMemory;
  readonly blocks: Pick<BlockTally, "counts" | "longest">;
  readonly gc?: Pick<GcTally, "totals" | "longest"> & Partial<Pick<GcTally, "troughs">>;
}

/** This function gives the text of the file. The text is one line of JSON and a line end. */
export function memoryStatusText(input: MemoryStatusInput): string {
  const counts = input.blocks.counts();
  const named = counts.slice(0, MEMORY_STATUS_PHASES);
  const status: MemoryStatus = {
    format: 1,
    at: iso(input.at),
    startedAt: iso(input.startedAt),
    ...(input.readyAt === undefined ? {} : { readyAt: iso(input.readyAt) }),
    ...(input.host === undefined ? {} : { host: input.host }),
    child: input.child,
    blocks: {
      least: BLOCK_TALLY_LEAST,
      counts: Object.fromEntries(named.map((each) => [each.phase, each.count])),
      others: counts.slice(MEMORY_STATUS_PHASES).reduce((total, each) => total + each.count, 0),
      longest: input.blocks.longest().map((block) => ({ phase: block.phase, ms: block.ms, at: iso(block.at), ...(block.gcMs === undefined ? {} : { gcMs: Math.round(block.gcMs) }) })),
    },
    ...(input.gc === undefined ? {} : { gc: gcText(input.gc, input.startedAt) }),
  };
  return `${JSON.stringify(status)}\n`;
}

/** This function gives the garbage collection of the file. Each time in milliseconds is a whole number. */
function gcText(gc: Pick<GcTally, "totals" | "longest"> & Partial<Pick<GcTally, "troughs">>, startedAt: Instant): NonNullable<MemoryStatus["gc"]> {
  const totals = gc.totals();
  const troughs = gc.troughs?.() ?? [];
  return {
    totals: Object.fromEntries(GC_KINDS.map((kind) => [kind, { count: totals[kind].count, ms: Math.round(totals[kind].ms) }])) as Record<GcKind, GcTotal>,
    longest: gc.longest().map((pause) => ({ kind: pause.kind, ms: Math.round(pause.ms), at: iso(pause.at) })),
    ...(troughs.length === 0 ? {} : { troughs: troughs.map((each) => [Math.round((each.at - startedAt) / 60_000), Math.round(each.heapUsed / 1024)] as const) }),
  };
}

/**
 * This function gives the memory of the process outside its heap in bytes, from the text of `/proc/self/status`. A page of
 * the heap in swap counts in the anonymous pages, thus the swap is part of the sum. No text gives `undefined`.
 */
export function nativeMemory(status: string | undefined, heapTotal: number): number | undefined {
  const { RssAnon: anon, VmSwap: swap } = procFields(status ?? "", ["RssAnon", "VmSwap"]);
  return anon === undefined ? undefined : Math.max(0, anon + (swap ?? 0) - heapTotal);
}

/** The ports of the reads of one write. */
export interface MemoryStatusPorts {
  /** This function reads a small file synchronously. A file that is not there gives `undefined`. */
  readonly read: (path: string) => string | undefined;
  readonly usage: () => Omit<ChildMemory, "heapLimit" | "native">;
  readonly heapLimit: () => number;
  readonly wall: () => Instant;
  readonly startedAt: Instant;
  readonly readyAt: () => Instant | undefined;
  readonly blocks: Pick<BlockTally, "counts" | "longest">;
  /** The tally of the garbage collection. A reader with no tally writes no `gc` field. */
  readonly gc?: Pick<GcTally, "totals" | "longest"> & Partial<Pick<GcTally, "troughs">>;
  /** This function names the reads and the text for the watch of long blocks. The step has the phase `status: memory file`. */
  readonly within?: PhaseScope;
  /**
   * This function gets the memory of the host and the time of each write (AL-312). A host with no `/proc` gives no call.
   * A throw of the function goes to the caller of the reader.
   */
  readonly onHost?: (host: HostMemory, at: Instant) => void;
}

/**
 * This function gives the reader of the text of the file. Each call reads `/proc/meminfo`, `/proc/vmstat` and
 * `/proc/self/status` one time. The
 * pages of swap of a call are the change since the last call. The first base is the read when the reader starts.
 */
export function memoryStatusReader(ports: MemoryStatusPorts): () => string {
  const swapOf = (): Partial<Record<(typeof VMSTAT_FIELDS)[number], number>> => procFields(ports.read(VMSTAT_PATH) ?? "", VMSTAT_FIELDS);
  let last = swapOf();
  const within: PhaseScope = ports.within ?? ((_phase, work) => work());
  const text = (): string => {
    const meminfo = ports.read(MEMINFO_PATH);
    const swap = swapOf();
    const since = (field: "pswpin" | "pswpout"): number | undefined => {
      const now = swap[field];
      const before = last[field];
      return now === undefined || before === undefined ? undefined : Math.max(0, now - before);
    };
    const swapIn = since("pswpin");
    const swapOut = since("pswpout");
    last = swap;
    const host: HostMemory | undefined =
      meminfo === undefined
        ? undefined
        : {
            ...procFields(meminfo, MEMINFO_FIELDS),
            ...(swapIn === undefined ? {} : { swapInPages: swapIn }),
            ...(swapOut === undefined ? {} : { swapOutPages: swapOut }),
            ...(swap.oom_kill === undefined ? {} : { oomKills: swap.oom_kill }),
          };
    const at = ports.wall();
    if (host !== undefined) ports.onHost?.(host, at);
    const usage = ports.usage();
    const native = nativeMemory(ports.read(STATUS_PATH), usage.heapTotal);
    const readyAt = ports.readyAt();
    return memoryStatusText({
      at,
      startedAt: ports.startedAt,
      ...(readyAt === undefined ? {} : { readyAt }),
      ...(host === undefined ? {} : { host }),
      child: { rss: usage.rss, heapUsed: usage.heapUsed, heapTotal: usage.heapTotal, external: usage.external, arrayBuffers: usage.arrayBuffers, heapLimit: ports.heapLimit(), ...(native === undefined ? {} : { native }) },
      blocks: ports.blocks,
      ...(ports.gc === undefined ? {} : { gc: ports.gc }),
    });
  };
  return () => within("status: memory file", text);
}

/** The options of `memoryStatusLoop()`. */
export interface MemoryStatusLoopOptions {
  /** The monotonic clock of the service. */
  readonly clock: Clock;
  /** This function gives the text of one write. */
  readonly text: () => string;
  /** This function replaces the file in one step. */
  readonly write: (text: string) => Promise<void>;
  /** This function gets the error of a failed write. The next write tries again. */
  readonly onError: (error: unknown) => void;
  /** The time between two writes. The default is `MEMORY_STATUS_EVERY`. */
  readonly every?: Duration;
  readonly random?: () => number;
}

/**
 * This function gives the worker loop of the file. The service operates it as the worker `MEMORY_STATUS_WORKER` of `index.ts`. Each
 * iteration writes the file one time. A failed write goes to `onError`, and the loop continues.
 */
export function memoryStatusLoop(options: MemoryStatusLoopOptions): WorkerLoop {
  const every = options.every ?? MEMORY_STATUS_EVERY;
  return workerLoop(
    {
      worker_sleep: ms(every),
      unit_processing_time: ms(every),
      retry_base: ms(every),
      retry_cap: ms(every),
      // The close does not wait for a write: the next start writes the file again.
      close_bound: ms(0),
      concurrency: { value: 1, unit: "count" },
    },
    {
      clock: options.clock,
      ...(options.random === undefined ? {} : { random: options.random }),
      iteration: async () => {
        try {
          await options.write(options.text());
        } catch (error) {
          options.onError(error);
        }
        return undefined;
      },
    },
  );
}

function ms(value: Duration): { readonly value: number; readonly unit: "ms" } {
  return { value, unit: "ms" };
}

function iso(at: Instant): string {
  return new Date(at).toISOString();
}
