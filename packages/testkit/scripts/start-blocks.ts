/**
 * This script measures the blocks of the event loop in a start and in its next passes (AL-115). It seeds one log with the
 * live cache files, and it opens the home two times with `openMeasuredRuntime`. The first start folds the whole log. The
 * second start reads the snapshot that the first start wrote. Time on a shared computer tells nothing, thus the job
 * `blocks-measure` of the workflow `gates.yml` starts it in CI.
 *
 * Usage: node scripts/start-blocks.ts <folder> [size in MB] [passes]. With the environment variable `BLOCK_LIMIT_MS`, the
 * script is a gate. It exits with 1 when one part of a snapshot write between two pauses has more work than the limit
 * (AL-122). The work of a part is its CPU time of the thread apart from the pauses of the garbage collector (AL-174). The wall time of a part also has the waits for the disk and for the runner. It also
 * exits with 1 when the start that folds the whole log has no snapshot write. A gate that cannot read the case is no pass.
 *
 * Each start gives one JSON line. For each phase, the line has the wall time, the CPU time, the blocks of the event loop and
 * the pauses of the garbage collector. A phase is the open with its first pass, or one more pass. The line also has the time
 * of each write of the snapshot: the build of the rows apart from the write of SQLite. It also has the longest part between two
 * pauses of the write, the most CPU time of the thread in one part, and the wait of the longest part.
 *
 * With the environment variable `LEAVE_SOURCES` (source ids with commas), the script opens the home two more times as a copy
 * that leaves these sources (AL-160). The source set of the copy is part of the snapshot key. Thus the start `leave-new` has no
 * snapshot of its key and folds the whole log, and the start `leave-snapshot` reads the snapshot of `leave-new`. The gate
 * reads only the start `full`.
 *
 * With the environment variable `PROFILE_DIR`, the script takes two CPU profiles of the start `snapshot` (AL-222): one of
 * the open, and one of the passes after the open. It writes the files `open-snapshot.cpuprofile` and
 * `passes-snapshot.cpuprofile` to that folder. One more JSON line for each profile gives the functions with the most time.
 * On 2026-11-29 the passes of a small cloud host had blocks of 10 to 30 s. One block of the open is approximately 60 % of
 * its time to ready (capacity CAP-109). These records find the code of both.
 *
 * With the environment variable `SEED_LEVELS` (a JSON object of the levels of `seedHome`), the seed has these levels. The
 * capacity tail gate seeds 10 feeds, 10 persons, 10 incidents and a tail. With a tail above 0, the first start is `tail`:
 * it reads the old snapshot of the seed, folds the tail and writes a new snapshot. The start `snapshot` reads that snapshot,
 * as the second start of the tail gate does. The gate reads only the start `full`, thus a seed with a tail has no gate.
 *
 * After the passes, each start reads the history route two times (AL-266): the phases `history` and `history-again`. On
 * 2026-11-30 one read of the history held the event loop of a home copy for 3.2 s. The second read is of the same merge state,
 * as a page that reads again. The field `history` of the line gives the count of incidents and of changes of the first read.
 *
 * With the environment variable `HISTORY_LIMIT_MS`, the history phases of each start are a gate too. The script exits with 1
 * when one block of the event loop in these phases has more work of the thread than the limit. The work of a block is its CPU
 * time apart from the pauses of the garbage collector. A block with more wall time than the limit, but not more work, is a
 * stall of the runner. That run is noisy: it is no read and exits with 1, thus it is not a pass at any time. The watch gives only the
 * blocks over `LONG_MS`, thus a limit under `LONG_MS` is no stricter.
 */
import { statSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { PerformanceObserver, type PerformanceEntry } from "node:perf_hooks";
import { COPY_FORMAT, sourceIdSchema, type CopySettings } from "@mark1russell7/alerts";
import { longestPartWork, openMeasuredRuntime, START_SNAPSHOT_FILE, type MeasuredRuntime } from "@mark1russell7/alerts-runtime";
import { wallClock } from "@mark1russell7/algebra/clock";
import { EVENT_LOOP_RESOLUTION_MS, watchEventLoop, type LoopBlock } from "@mark1russell7/lag/node";
import { seedHome, type SeedLevels } from "../src/seed-home.ts";

const [folder, sizeText = "192", passesText = "4"] = process.argv.slice(2);
const limitText = process.env["BLOCK_LIMIT_MS"];
const limit = limitText === undefined || limitText === "" ? undefined : Number(limitText);
if (limit !== undefined && !(limit > 0)) throw new RangeError("BLOCK_LIMIT_MS must be a number of milliseconds above 0.");
const historyLimitText = process.env["HISTORY_LIMIT_MS"];
const historyLimit = historyLimitText === undefined || historyLimitText === "" ? undefined : Number(historyLimitText);
if (historyLimit !== undefined && !(historyLimit > 0)) throw new RangeError("HISTORY_LIMIT_MS must be a number of milliseconds above 0.");
if (folder === undefined) throw new Error("Give a scratch folder.");
const size = Number(sizeText);
const passes = Number(passesText);
if (!(size > 0) || !Number.isInteger(passes) || passes < 2) throw new RangeError("Give a size above 0 MB and 2 or more passes.");
const leaveText = process.env["LEAVE_SOURCES"] ?? "";
const leave = leaveText.split(",").map((id) => id.trim()).filter((id) => id !== "").map((id) => sourceIdSchema.parse(id));
// A copy leaves a source only when it has another copy. The start makes no exchange, thus the peer gets no request.
const leaving: CopySettings = {
  format: COPY_FORMAT,
  id: "lab",
  rank: 1,
  listen: { host: "127.0.0.1", port: 9 },
  peers: [{ id: "peer", url: "http://127.0.0.1:9" }],
  leaveSources: leave,
};
const profileDir = process.env["PROFILE_DIR"] ?? "";
const levelsText = process.env["SEED_LEVELS"] ?? "";
const levels = (levelsText === "" ? {} : JSON.parse(levelsText)) as Partial<SeedLevels>;
// The first start folds the whole log, or with a tail it folds the tail after the old snapshot of the seed.
const first = (levels.tail ?? 0) > 0 ? "tail" : "full";

/** One node of a CPU profile of the inspector. */
interface ProfileNode {
  readonly id: number;
  readonly callFrame: { readonly functionName: string; readonly url: string; readonly lineNumber: number };
  readonly children?: readonly number[];
}

/** A CPU profile of the inspector: its nodes, and the node and the time delta in microseconds of each sample. */
interface CpuProfile {
  readonly nodes: readonly ProfileNode[];
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
}

// The name of a frame: the function, and its file from the folder of its package.
const frameName = (node: ProfileNode): string => {
  const url = node.callFrame.url.replace(/^file:\/\//, "").replace(/.*\/(packages\/|node_modules\/\.pnpm\/[^/]+\/node_modules\/)/, "");
  return `${node.callFrame.functionName === "" ? "(anonymous)" : node.callFrame.functionName} ${url}:${String(node.callFrame.lineNumber + 1)}`;
};

/** This function gives the frames with the most self time and the most total time of a profile, in milliseconds. */
function profileTop(profile: CpuProfile, count: number): { readonly ms: number; readonly self: [string, number][]; readonly total: [string, number][] } {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map<number, number>();
  for (const node of profile.nodes) for (const child of node.children ?? []) parents.set(child, node.id);
  const self = new Map<string, number>();
  const total = new Map<string, number>();
  let all = 0;
  profile.samples.forEach((id, index) => {
    const us = profile.timeDeltas[index] ?? 0;
    all += us;
    const leaf = nodes.get(id);
    if (leaf === undefined) return;
    self.set(frameName(leaf), (self.get(frameName(leaf)) ?? 0) + us);
    const seen = new Set<string>();
    for (let at: number | undefined = id; at !== undefined; at = parents.get(at)) {
      const node = nodes.get(at);
      if (node === undefined) break;
      const name = frameName(node);
      if (seen.has(name)) continue;
      seen.add(name);
      total.set(name, (total.get(name) ?? 0) + us);
    }
  });
  const top = (map: Map<string, number>): [string, number][] => [...map].sort((a, b) => b[1] - a[1]).slice(0, count).map(([name, us]) => [name, round(us / 1000)]);
  return { ms: round(all / 1000), self: top(self), total: top(total) };
}

/**
 * This function takes a CPU profile of one part of the start `snapshot` when `PROFILE_DIR` is set. It writes the file
 * `<part>-snapshot.cpuprofile` and one JSON line with the functions with the most time. Each other start has no profile.
 */
async function profiled<T>(start: string, part: string, work: () => Promise<T>): Promise<T> {
  if (profileDir === "" || start !== "snapshot") return work();
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.setSamplingInterval", { interval: 500 });
  await session.post("Profiler.start");
  try {
    return await work();
  } finally {
    const { profile } = await session.post("Profiler.stop");
    session.disconnect();
    writeFileSync(join(profileDir, `${part}-snapshot.cpuprofile`), JSON.stringify(profile));
    console.log(JSON.stringify({ kind: "profile", start, part, ...(part === "passes" ? { passes: passes - 1 } : {}), ...profileTop(profile as unknown as CpuProfile, 40) }));
  }
}

const KINDS: readonly string[] = leave.length === 0 ? [first, "snapshot"] : [first, "snapshot", "leave-new", "leave-snapshot"];

// The timer of the watch ticks at this period. A gap above `LONG_MS` between two ticks is one block of the loop.
const TICK_MS = EVENT_LOOP_RESOLUTION_MS;
const LONG_MS = 100;
// The watch keeps this count of blocks in one span. The record gives the count of the blocks past it.
const MAX_BLOCKS = 100_000;
const round = (value: number): number => Math.round(value * 10) / 10;
// The phases of the reads of the history route (AL-266).
const HISTORY_PHASES: readonly string[] = ["history", "history-again"];

/** One block of the event loop (the gap between two ticks of the timer, from the tick before), or one pause of the collector. */
interface Block {
  readonly start: number;
  readonly ms: number;
  /** The CPU time of the thread in the block. A pause of the collector has no CPU time. */
  readonly cpuMs?: number | undefined;
  /** The pause time of the collector in the block. */
  readonly gcMs?: number | undefined;
}

// The watch of the lag package (AL-117) gives each block with its time, its CPU time and its pauses of the collector. Its
// clock is `performance`, as the clock of the phases and of the `gc` entries.
const blockOf = (block: LoopBlock): Block => ({ start: block.startedAt, ms: block.durationMs, cpuMs: block.cpuMs, gcMs: block.gcMs });

interface Phase {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly cpuMs: number;
}

async function phase(name: string, phases: Phase[], work: () => Promise<unknown>): Promise<void> {
  const start = performance.now();
  const cpu = process.cpuUsage();
  await work();
  const used = process.cpuUsage(cpu);
  const end = performance.now();
  // A pass can end with no turn of the timers, because its promises settle as microtasks. The wait gives the watch one
  // tick, thus it keeps a block at the end of the phase.
  await new Promise((resolve) => setTimeout(resolve, 2 * TICK_MS));
  phases.push({ name, start, end, cpuMs: (used.user + used.system) / 1000 });
}

// The tick before a block often comes before the start of its phase, because a phase starts its work with no wait. Thus a
// block goes to the phase that it overlaps most. A block that overlaps no phase goes to no phase.
const overlap = (block: Block, each: Phase): number => Math.max(0, Math.min(block.start + block.ms, each.end) - Math.max(block.start, each.start));
function phaseOf(block: Block, phases: readonly Phase[]): Phase | undefined {
  let best: Phase | undefined;
  for (const each of phases) if (overlap(block, each) > (best === undefined ? 0 : overlap(block, best))) best = each;
  return best;
}

const fileBytes = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

const dir = join(folder, `seed-${sizeText}mb`);
await rm(dir, { recursive: true, force: true });
await mkdir(dir, { recursive: true });
const seeded = await seedHome(dir, { log: size * 1_000_000, seed: "al105", levels });

// The parts of the snapshot writes in the start that folds the whole log, for the gate: the most CPU time of the thread in one
// part, and the wall time and the wait of the longest part.
let work: { readonly workMs: number; readonly cpuMs: number; readonly gcMs: number; readonly wallMs: number; readonly waitMs: number } | undefined;
// The block of the history phases with the most work of the thread, in all starts, for the gate of the history route.
let historyWork: { readonly start: string; readonly phase: string; readonly workMs: number; readonly ms: number } | undefined;
// The history phases of each start, for the gate. A start with no read of the history is no pass.
let historyReads = 0;
// The block of the history phases with the most wall time, for the read of a stall.
let historyLongest: { readonly start: string; readonly phase: string; readonly ms: number } | undefined;
for (const kind of KINDS) {
  const phases: Phase[] = [];
  const watch = watchEventLoop({ limitMs: LONG_MS, maxBlocks: MAX_BLOCKS });
  let found: readonly Block[] = [];
  let lostBlocks = 0;
  const pauses: PerformanceEntry[] = [];
  const collector = new PerformanceObserver((list) => pauses.push(...list.getEntries()));
  collector.observe({ entryTypes: ["gc"] });
  let measured: MeasuredRuntime | undefined;
  let history: { readonly incidents: number; readonly changes: number } | undefined;
  const lines: string[] = [];
  try {
    await phase("open", phases, async () => {
      measured = await profiled(kind, "open", () => openMeasuredRuntime(dir, { wall: wallClock({ start: seeded.end }), startSnapshot: true, timeSnapshot: true, report: (line) => lines.push(line), ...(kind.startsWith("leave") ? { copy: leaving } : {}) }));
    });
    await profiled(kind, "passes", async () => {
      for (let at = 2; at <= passes; at += 1) await phase(`pass-${String(at)}`, phases, () => measured!.pass());
    });
    // The history route reads the whole merge state (AL-266). The watch gives each block of its read over LONG_MS.
    await phase("history", phases, async () => {
      const payload = await measured!.instance.history(null);
      history = { incidents: payload.incidents.length, changes: payload.incidents.reduce((sum, incident) => sum + incident.changes.length, 0) };
    });
    await phase("history-again", phases, () => measured!.instance.history(null));
  } finally {
    const span = watch.span();
    watch.stop();
    found = span.blocks.map(blockOf);
    lostBlocks = span.blockCount - span.blocks.length;
    pauses.push(...collector.takeRecords());
    collector.disconnect();
    await measured?.close();
  }
  const gc: Block[] = pauses.map((entry) => ({ start: entry.startTime, ms: entry.duration }));
  const writes = measured!.snapshotWrites;
  const works = writes.map((write) => longestPartWork(write.parts, pauses));
  // A block overlaps a write when the two intervals share a point. The interval of a write has its pauses. The longest block
  // outside each write is the work of the pass apart from the snapshot.
  const inWrite = (block: Block): boolean => writes.some((write) => block.start < write.at + write.wallMs && block.start + block.ms > write.at);
  const record = {
    kind: "start",
    start: kind,
    ...(kind.startsWith("leave") ? { leave } : {}),
    size,
    events: seeded.events,
    days: Number(((seeded.end - seeded.start) / 86_400_000).toFixed(2)),
    tickMs: TICK_MS,
    longMs: LONG_MS,
    lostBlocks,
    openedMs: round(measured!.opened - phases[0]!.start),
    phases: phases.map((each) => {
      const own = found.filter((block) => phaseOf(block, phases) === each);
      const outside = own.filter((block) => !inWrite(block));
      const collected = gc.filter((pause) => phaseOf(pause, phases) === each);
      return {
        name: each.name,
        ms: round(each.end - each.start),
        cpuMs: round(each.cpuMs),
        blocks: own.length,
        blockedMs: round(own.reduce((sum, block) => sum + block.ms, 0)),
        longestMs: round(Math.max(0, ...own.map((block) => block.ms))),
        longestOutsideWriteMs: round(Math.max(0, ...outside.map((block) => block.ms))),
        gcPauses: collected.length,
        gcMs: round(collected.reduce((sum, pause) => sum + pause.ms, 0)),
        longestGcMs: round(Math.max(0, ...collected.map((pause) => pause.ms))),
        top: [...own]
          .sort((a, b) => b.ms - a.ms)
          .slice(0, 5)
          .map((block) => ({ atMs: round(block.start - each.start), ms: round(block.ms), ...(block.cpuMs === undefined ? {} : { cpuMs: round(block.cpuMs) }), ...(block.gcMs === undefined ? {} : { gcMs: round(block.gcMs) }), write: inWrite(block) })),
      };
    }),
    writes: writes.map((write, index) => ({
      phase: phases.find((each) => write.at >= each.start && write.at < each.end)?.name ?? "none",
      rows: write.rows,
      chars: write.chars,
      rowsMs: round(write.rowsMs),
      writeMs: round(write.writeMs),
      cpuMs: round(write.cpuMs),
      wallMs: round(write.wallMs),
      longestMs: round(write.longestMs),
      longestCpuMs: round(write.longestCpuMs),
      longestWaitMs: round(write.longestWaitMs),
      longestWorkMs: round(works[index]?.workMs ?? 0),
      longestPartGcMs: round(works[index]?.gcMs ?? 0),
      chunks: write.chunks,
    })),
    files: { snapshot: fileBytes(join(dir, START_SNAPSHOT_FILE)), wal: fileBytes(join(dir, `${START_SNAPSHOT_FILE}-wal`)) },
    reports: lines.length,
    ...(history === undefined ? {} : { history }),
  };
  console.log(JSON.stringify(record));
  // A block with no CPU time from the watch counts its wall time. Thus a gap of the record does not pass.
  for (const each of phases.filter((one) => HISTORY_PHASES.includes(one.name))) {
    historyReads += 1;
    for (const block of found.filter((one) => phaseOf(one, phases) === each)) {
      const workMs = (block.cpuMs ?? block.ms) - (block.gcMs ?? 0);
      if (historyWork === undefined || workMs > historyWork.workMs) historyWork = { start: kind, phase: each.name, workMs, ms: block.ms };
      if (historyLongest === undefined || block.ms > historyLongest.ms) historyLongest = { start: kind, phase: each.name, ms: block.ms };
    }
  }
  if (kind === "full" && writes.length > 0) {
    const slowest = writes.reduce((one, other) => (other.longestMs > one.longestMs ? other : one));
    work = {
      workMs: Math.max(...works.map((each) => each.workMs)),
      cpuMs: Math.max(...writes.map((write) => write.longestCpuMs)),
      gcMs: Math.max(...works.map((each) => each.gcMs)),
      wallMs: slowest.longestMs,
      waitMs: slowest.longestWaitMs,
    };
  }
}
await rm(dir, { recursive: true, force: true });

if (limit !== undefined && first === "tail") {
  console.error("gate: no gate. A seed with a tail has no start that folds the whole log.");
} else if (limit !== undefined) {
  if (work === undefined) {
    console.error("gate: no read. The start that folds the whole log wrote no snapshot.");
    process.exitCode = 1;
  } else if (work.workMs > limit) {
    console.error(`gate: block. One part of the snapshot write has ${String(round(work.workMs))} ms of work of the thread, above the limit of ${String(limit)} ms.`);
    process.exitCode = 1;
  } else {
    console.error(`gate: pass. Each part of the snapshot write has at most ${String(round(work.workMs))} ms of work of the thread, and the limit is ${String(limit)} ms.`);
    // A wait is the disk or the runner, not the work of the write. The record keeps it, and the gate does not count it.
    // A pause of the garbage collector is not the work of the write either (AL-174). The record keeps the most CPU time and the most pause time of one part.
    if (work.gcMs > 0) console.error(`The most CPU time of one part was ${String(round(work.cpuMs))} ms, and the most pause time of the garbage collector in one part was ${String(round(work.gcMs))} ms.`);
    if (work.wallMs > limit) console.error(`The longest part took ${String(round(work.wallMs))} ms, with ${String(round(work.waitMs))} ms of wait for the disk or the runner.`);
  }
}

if (historyLimit !== undefined) {
  if (historyReads < KINDS.length * HISTORY_PHASES.length) {
    console.error(`gate: no read. The starts have ${String(historyReads)} history phases, not ${String(KINDS.length * HISTORY_PHASES.length)}.`);
    process.exitCode = 1;
  } else if (historyWork !== undefined && historyWork.workMs > historyLimit) {
    console.error(`gate: block. One block of the phase ${historyWork.phase} of the start ${historyWork.start} has ${String(round(historyWork.workMs))} ms of work of the thread, above the limit of ${String(historyLimit)} ms.`);
    process.exitCode = 1;
  } else if (historyLongest !== undefined && historyLongest.ms > historyLimit) {
    console.error(`gate: no read. One block of the phase ${historyLongest.phase} of the start ${historyLongest.start} took ${String(round(historyLongest.ms))} ms with less work than the limit of ${String(historyLimit)} ms: a stall of the runner. Run the measure again.`);
    process.exitCode = 1;
  } else {
    const most = historyWork === undefined ? `no block over ${String(LONG_MS)} ms` : `at most ${String(round(historyWork.workMs))} ms of work in one block`;
    console.error(`gate: pass. The reads of the history have ${most}, and the limit is ${String(historyLimit)} ms.`);
  }
}
