import { describe, expect, it } from "vitest";
import { BLOCK_PHASES, BLOCK_TALLY_LONGEST, blockTally } from "./block-watch.ts";
import { STATUS_PATH } from "./host-memory.ts";
import { GC_KINDS, GC_TALLY_LONGEST, GC_TROUGH_SPAN, GC_TROUGHS_KEPT, gcTally } from "./gc-tally.ts";
import { MEMINFO_FIELDS, MEMINFO_PATH, MEMORY_STATUS_LIMIT, MEMORY_STATUS_PHASES, memoryStatusPath, memoryStatusReader, memoryStatusText, nativeMemory, procFields, VMSTAT_FIELDS, VMSTAT_PATH, type HostMemory, type MemoryStatus } from "./memory-status.ts";

const KIB = 1024;
const AT = Date.UTC(2026, 10, 30, 12);
const STARTED = AT - 600_000;

// Made-up round numbers. They are not the memory of a real host.
const MEMINFO = ["MemTotal:        1000000 kB", "MemFree:           50000 kB", "MemAvailable:     200000 kB", "Cached:           100000 kB", "SwapCached:        10000 kB", "SwapTotal:       2000000 kB", "SwapFree:        1500000 kB", ""].join("\n");
const vmstat = (pswpin: number, pswpout: number, kills = 0): string => [`nr_free_pages 12500`, `pswpin ${String(pswpin)}`, `pswpout ${String(pswpout)}`, `pgfault 900000`, `oom_kill ${String(kills)}`, ""].join("\n");

const CHILD = { rss: 300_000_000, heapUsed: 150_000_000, heapTotal: 200_000_000, external: 10_000_000, arrayBuffers: 5_000_000 };

describe("the memory status file of the child (AL-256)", () => {
  it("is next to the log of the program", () => {
    expect(memoryStatusPath("/data/alerts").replaceAll("\\", "/")).toBe("/data/alerts/host/logs/runtime-memory.json");
  });

  it("reads the named fields of /proc/meminfo in bytes, and of /proc/vmstat as counts", () => {
    expect(procFields(MEMINFO, MEMINFO_FIELDS)).toEqual({ MemTotal: 1_000_000 * KIB, MemAvailable: 200_000 * KIB, Cached: 100_000 * KIB, SwapTotal: 2_000_000 * KIB, SwapFree: 1_500_000 * KIB });
    expect(procFields(vmstat(40, 70, 2), VMSTAT_FIELDS)).toEqual({ pswpin: 40, pswpout: 70, oom_kill: 2 });
    expect(procFields("", MEMINFO_FIELDS)).toEqual({});
    expect(procFields("MemTotal: some text\nMemAvailable:\n", MEMINFO_FIELDS)).toEqual({});
  });

  it("gives one line of JSON with the format, the times, the memory and the blocks", () => {
    const tally = blockTally();
    tally.add({ phase: "pass: view of the state", ms: 3_000, at: AT - 5_000 });
    const text = memoryStatusText({ at: AT, startedAt: STARTED, readyAt: STARTED + 60_000, host: { MemAvailable: 1_000 }, child: { ...CHILD, heapLimit: 500_000_000 }, blocks: tally });
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.split("\n")).toHaveLength(2);
    const status = JSON.parse(text) as MemoryStatus;
    expect(status).toEqual({
      format: 1,
      at: "2026-11-30T12:00:00.000Z",
      startedAt: "2026-11-30T11:50:00.000Z",
      readyAt: "2026-11-30T11:51:00.000Z",
      host: { MemAvailable: 1_000 },
      child: { ...CHILD, heapLimit: 500_000_000 },
      blocks: { least: 2_000, counts: { "pass: view of the state": 1 }, others: 0, longest: [{ phase: "pass: view of the state", ms: 3_000, at: "2026-11-30T11:59:55.000Z" }] },
    });
  });

  it("stays under the limit with a block in each phase and the longest labels", () => {
    const tally = blockTally();
    const long = [...BLOCK_PHASES].sort((a, b) => b.length - a.length);
    BLOCK_PHASES.forEach((phase, code) => {
      for (let count = 0; count <= code; count += 1) tally.add({ phase, ms: 2_500, at: AT - code * 1_000 });
    });
    for (const phase of long.slice(0, BLOCK_TALLY_LONGEST)) tally.add({ phase, ms: 123_456, at: AT });
    const host = Object.fromEntries([...MEMINFO_FIELDS.map((field) => [field, 99_999_999_999]), ["swapInPages", 999_999_999], ["swapOutPages", 999_999_999], ["oomKills", 999_999_999]]) as HostMemory;
    const text = memoryStatusText({ at: AT, startedAt: STARTED, readyAt: AT, host, child: { rss: 9e11, heapUsed: 9e11, heapTotal: 9e11, external: 9e11, arrayBuffers: 9e11, heapLimit: 9e11, native: 9e11 }, blocks: tally });
    expect(Buffer.byteLength(text)).toBeLessThan(MEMORY_STATUS_LIMIT);
    const status = JSON.parse(text) as MemoryStatus;
    expect(Object.keys(status.blocks.counts)).toHaveLength(MEMORY_STATUS_PHASES);
    // The phases with the most blocks come first, and the file adds the other counts into one count.
    const total = (BLOCK_PHASES.length * (BLOCK_PHASES.length + 1)) / 2 + BLOCK_TALLY_LONGEST;
    expect(Object.values(status.blocks.counts).reduce((sum, count) => sum + count, 0) + status.blocks.others).toBe(total);
    // The last phase of the list has the most blocks, and one block more when its label is one of the longest.
    const last = BLOCK_PHASES[BLOCK_PHASES.length - 1]!;
    expect(status.blocks.counts[last]).toBe(BLOCK_PHASES.length + (long.slice(0, BLOCK_TALLY_LONGEST).includes(last) ? 1 : 0));
    expect(status.blocks.longest).toHaveLength(BLOCK_TALLY_LONGEST);
  });

  it("holds the garbage collection and the time of it inside each long block (AL-274)", () => {
    const blocks = blockTally();
    blocks.add({ phase: "pass: indicator reads", ms: 8_000, at: AT - 9_000, gcMs: 6_400.4 });
    blocks.add({ phase: "api: map", ms: 3_000, at: AT - 4_000 });
    const gc = gcTally();
    gc.add({ kind: "minor", ms: 2.4, at: AT - 20_000 });
    gc.add({ kind: "major", ms: 6_400.4, at: AT - 8_900 });
    const status = JSON.parse(memoryStatusText({ at: AT, startedAt: STARTED, child: { ...CHILD, heapLimit: 1 }, blocks, gc })) as MemoryStatus;
    expect(status.blocks.longest).toEqual([
      { phase: "pass: indicator reads", ms: 8_000, at: "2026-11-30T11:59:51.000Z", gcMs: 6_400 },
      { phase: "api: map", ms: 3_000, at: "2026-11-30T11:59:56.000Z" },
    ]);
    expect(status.gc).toEqual({
      totals: { minor: { count: 1, ms: 2 }, major: { count: 1, ms: 6_400 }, incremental: { count: 0, ms: 0 }, weak: { count: 0, ms: 0 } },
      longest: [
        { kind: "major", ms: 6_400, at: "2026-11-30T11:59:51.100Z" },
        { kind: "minor", ms: 2, at: "2026-11-30T11:59:40.000Z" },
      ],
    });
    // The troughs are pairs of minutes since the start of the child and KiB, the oldest first.
    gc.trough(STARTED + 60_000, 200 * KIB * KIB);
    gc.trough(STARTED + GC_TROUGH_SPAN + 60_000, 210.4 * KIB * KIB);
    const withTroughs = JSON.parse(memoryStatusText({ at: AT, startedAt: STARTED, child: { ...CHILD, heapLimit: 1 }, blocks, gc })) as MemoryStatus;
    const span = Math.floor((STARTED + 60_000) / GC_TROUGH_SPAN) * GC_TROUGH_SPAN;
    expect(withTroughs.gc?.troughs).toEqual([
      [Math.round((span - STARTED) / 60_000), 200 * KIB],
      [Math.round((span + GC_TROUGH_SPAN - STARTED) / 60_000), Math.round(210.4 * KIB)],
    ]);
    // A file with no tally of the garbage collection has no field of it.
    expect(JSON.parse(memoryStatusText({ at: AT, startedAt: STARTED, child: { ...CHILD, heapLimit: 1 }, blocks })) as MemoryStatus).not.toHaveProperty("gc");
  });

  it("stays under the limit with the garbage collection and the largest numbers", () => {
    const blocks = blockTally();
    const long = [...BLOCK_PHASES].sort((a, b) => b.length - a.length);
    BLOCK_PHASES.forEach((phase) => blocks.add({ phase, ms: 2_500, at: AT }));
    for (const phase of long.slice(0, BLOCK_TALLY_LONGEST)) blocks.add({ phase, ms: 9e11, at: AT, gcMs: 9e11 });
    const gc = gcTally();
    for (const kind of GC_KINDS) for (let index = 0; index < GC_TALLY_LONGEST; index += 1) gc.add({ kind, ms: 9e11, at: AT });
    // A child of a long age and a large heap gives the widest pairs of the troughs.
    for (let span = 0; span < GC_TROUGHS_KEPT; span += 1) gc.trough(AT + 9e9 + span * GC_TROUGH_SPAN, 9e11);
    const host = Object.fromEntries([...MEMINFO_FIELDS.map((field) => [field, 99_999_999_999]), ["swapInPages", 999_999_999], ["swapOutPages", 999_999_999], ["oomKills", 999_999_999]]) as HostMemory;
    const text = memoryStatusText({ at: AT, startedAt: STARTED, readyAt: AT, host, child: { rss: 9e11, heapUsed: 9e11, heapTotal: 9e11, external: 9e11, arrayBuffers: 9e11, heapLimit: 9e11, native: 9e11 }, blocks, gc });
    expect(Buffer.byteLength(text)).toBeLessThan(MEMORY_STATUS_LIMIT);
  });

  it("reads /proc one time in each write, and gives the pages of swap since the last write", () => {
    let swap = vmstat(1_000, 2_000);
    const reads: string[] = [];
    let ready: number | undefined;
    const read = memoryStatusReader({
      read: (path) => {
        reads.push(path);
        return path === MEMINFO_PATH ? MEMINFO : path === VMSTAT_PATH ? swap : undefined;
      },
      usage: () => CHILD,
      heapLimit: () => 500_000_000,
      wall: () => AT,
      startedAt: STARTED,
      readyAt: () => ready,
      blocks: blockTally(),
    });
    expect(reads).toEqual([VMSTAT_PATH]);
    swap = vmstat(1_040, 2_010, 3);
    const first = JSON.parse(read()) as MemoryStatus;
    expect(reads).toEqual([VMSTAT_PATH, MEMINFO_PATH, VMSTAT_PATH, STATUS_PATH]);
    expect(first.readyAt).toBeUndefined();
    // The count of the kills is a total since the start of the host (AL-285). The next start reads it.
    expect(first.host).toMatchObject({ MemAvailable: 200_000 * KIB, swapInPages: 40, swapOutPages: 10, oomKills: 3 });
    swap = vmstat(1_040, 2_010);
    ready = STARTED + 60_000;
    const second = JSON.parse(read()) as MemoryStatus;
    expect(second.host).toMatchObject({ swapInPages: 0, swapOutPages: 0 });
    expect(second.readyAt).toBe("2026-11-30T11:51:00.000Z");
    expect(second.child).toEqual({ ...CHILD, heapLimit: 500_000_000 });
  });

  it("gives the memory outside the heap from the anonymous pages in memory and in swap", () => {
    const status = "Name:\tnode\nVmRSS:\t  400000 kB\nRssAnon:\t  300000 kB\nRssFile:\t  100000 kB\nVmSwap:\t   50000 kB\n";
    expect(nativeMemory(status, 200_000 * KIB)).toBe(150_000 * KIB);
    // A host with no swap has no line VmSwap, and a heap with pages that no write touched can be larger than the pages.
    expect(nativeMemory("RssAnon:\t  300000 kB\n", 200_000 * KIB)).toBe(100_000 * KIB);
    expect(nativeMemory("RssAnon:\t  300000 kB\n", 400_000 * KIB)).toBe(0);
    expect(nativeMemory(undefined, 200_000 * KIB)).toBeUndefined();
    const read = memoryStatusReader({ read: (path) => (path === STATUS_PATH ? status : undefined), usage: () => ({ ...CHILD, heapTotal: 200_000 * KIB }), heapLimit: () => 1, wall: () => AT, startedAt: STARTED, readyAt: () => undefined, blocks: blockTally() });
    expect((JSON.parse(read()) as MemoryStatus).child.native).toBe(150_000 * KIB);
  });

  it("writes the file with no field of the host on a host with no /proc", () => {
    const read = memoryStatusReader({ read: () => undefined, usage: () => CHILD, heapLimit: () => 1, wall: () => AT, startedAt: STARTED, readyAt: () => undefined, blocks: blockTally() });
    const status = JSON.parse(read()) as MemoryStatus;
    expect(status.host).toBeUndefined();
    expect(status.child.rss).toBe(CHILD.rss);
  });

  it("gives the memory of the host and the time of each write to the hook (AL-312)", () => {
    const calls: [HostMemory, number][] = [];
    let swap = vmstat(1_000, 2_000);
    const read = memoryStatusReader({
      read: (path) => (path === MEMINFO_PATH ? MEMINFO : path === VMSTAT_PATH ? swap : undefined),
      usage: () => CHILD,
      heapLimit: () => 1,
      wall: () => AT,
      startedAt: STARTED,
      readyAt: () => undefined,
      blocks: blockTally(),
      onHost: (host, at) => calls.push([host, at]),
    });
    swap = vmstat(1_005, 2_001);
    const status = JSON.parse(read()) as MemoryStatus;
    expect(calls).toEqual([[status.host, AT]]);
    expect(calls[0]?.[0]).toMatchObject({ MemAvailable: 200_000 * KIB, swapInPages: 5, swapOutPages: 1 });
    let none = 0;
    memoryStatusReader({ read: () => undefined, usage: () => CHILD, heapLimit: () => 1, wall: () => AT, startedAt: STARTED, readyAt: () => undefined, blocks: blockTally(), onHost: () => (none += 1) })();
    expect(none).toBe(0);
  });

  it("names the reads with the phase of the file", () => {
    const phases: string[] = [];
    const read = memoryStatusReader({
      read: () => undefined,
      usage: () => CHILD,
      heapLimit: () => 1,
      wall: () => AT,
      startedAt: STARTED,
      readyAt: () => undefined,
      blocks: blockTally(),
      within: (phase, work) => {
        phases.push(phase);
        return work();
      },
    });
    read();
    expect(phases).toEqual(["status: memory file"]);
  });
});

describe("the tally of the blocks (AL-256)", () => {
  it("counts the blocks over 2 s of each phase, and keeps the 5 longest blocks", () => {
    const tally = blockTally();
    tally.add({ phase: "pass: observe step", ms: 1_500, at: AT });
    tally.add({ phase: "pass: observe step", ms: 2_000, at: AT + 1 });
    tally.add({ phase: "pass: observe step", ms: 2_001, at: AT + 2 });
    tally.add({ phase: "api: map", ms: 9_000, at: AT + 3 });
    tally.add({ phase: "api: map", ms: 4_000, at: AT + 4 });
    tally.add({ phase: "unknown phase" as never, ms: 3_000, at: AT + 5 });
    tally.add({ phase: "api: health", ms: 8_000, at: AT + 6 });
    expect(tally.counts()).toEqual([
      { phase: "api: map", count: 2 },
      { phase: "none", count: 1 },
      { phase: "pass: observe step", count: 1 },
      { phase: "api: health", count: 1 },
    ]);
    expect(tally.longest().map((block) => [block.phase, block.ms])).toEqual([
      ["api: map", 9_000],
      ["api: health", 8_000],
      ["api: map", 4_000],
      ["none", 3_000],
      ["pass: observe step", 2_001],
    ]);
  });
});
