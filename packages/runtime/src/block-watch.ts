/**
 * This module holds the watch of a long block of the event loop (AL-119). The watch of AL-88 (`loop-watch.ts`) writes a block
 * after its end. A supervisor stops a child with a block of approximately 30 s before that end, thus the log has no cause of
 * the stop. This watch sees the block while it continues.
 *
 * - The main thread writes a heartbeat into a `SharedArrayBuffer` at each `BLOCK_BEAT_EVERY`. The heartbeat is the time of a
 *   monotonic clock of the process, and the buffer also holds the code of the phase of the runtime.
 * - A worker thread reads the buffer at each `BLOCK_READ_EVERY`. When the heartbeat is `BLOCK_WATCH_LIMITS[0]` old, and
 *   again at each other limit, the worker writes one line synchronously to the target.
 * - When the heartbeat comes back, the worker writes nothing more. The watch of AL-88 writes the end of the block.
 * - The main thread also keeps a record of its phases and of its named steps (`within()`), with their times. After the end
 *   of a block, the main thread reads the phases of the block from that record (`phasesOf`). Thus the end line of each
 *   block names the time of each phase in the block (AL-222). A ring of heartbeats gave a wrong phase to blocks with no gap.
 *
 * The worker holds no state of the runtime, and it imports only `node:fs` and `node:worker_threads`. Its source is the text of
 * the functions of this module (`blockWatchSource()`), as JavaScript in a `data:` URL. A worker that loads a `.ts` file also
 * loads the type stripper of Node into its isolate. That approximately doubles the memory of the worker.
 */
import { Worker } from "node:worker_threads";
import type { Duration } from "@mark1russell7/alerts";

/** The ages of the heartbeat that each give one line, in their order. The liveness stop comes after approximately 30 s. */
export const BLOCK_WATCH_LIMITS: readonly Duration[] = [10_000, 20_000];

/** The time between two heartbeats of the main thread. */
export const BLOCK_BEAT_EVERY: Duration = 1_000;

/** The time between two reads of the worker. */
export const BLOCK_READ_EVERY: Duration = 1_000;

/**
 * The limits of the heap of the worker. The young generation of 1 MiB keeps the resident memory of the worker approximately
 * 2 MiB lower. A worker with an old generation of 4 MiB stops in its start, thus the old generation has a margin.
 */
export const BLOCK_WORKER_LIMITS = { maxYoungGenerationSizeMb: 1, maxOldGenerationSizeMb: 16 } as const;

/**
 * The steps of a pass and of the exchange that `within()` names (AL-222). Each step is synchronous work. A block line of the
 * run thus names the step that holds the loop. A new step goes at the end, thus the code of each phase stays.
 */
export const PASS_PHASES = [
  "pass: fetch and fold of a source",
  "pass: view of the state",
  "pass: observe step",
  "pass: delivery step",
  "exchange: take of a page",
  // On 2026-11-29 the blocks of 10 to 23 s on a small host had the base phase "run after the good start". The steps below
  // held no name before. Their names show which step holds the loop.
  "exchange: share of a page",
  "pass: work after the pass",
  "pass: indicator reads",
  "pass: steps before the view",
  "pass: steps after the delivery",
  "pass: prune of the readings",
  // On 2026-11-30 a small host had blocks of 7 to 9 s of processor time in the base phase "run after the good start".
  // The steps below are the work outside the sections of a pass: the hooks after a pass, the keepers, the API and the
  // work after an answer of a host. Their names show which step holds the loop.
  "after pass: heartbeats",
  "after pass: log check and reload hook",
  "after pass: use reads",
  "after pass: coverage report",
  "after pass: lag report",
  "after pass: steps of the good start",
  "pass: start of the fetches",
  "host: work after an answer",
  "shapes: steps after a pass",
  "shapes: step of the basemap build",
  "shapes: read or write of the cache",
  "shapes: report of a refresh",
  "transit: steps after a pass",
  "transit: use of a new catalog",
  "transit: write of the places of a static feed",
  "snapshot: rows of the start snapshot",
  "api: map",
  "api: health",
  "api: history",
  "exchange: report of a round",
  "outage: start of a deploy",
  "loop watch: report of a block",
  // On 2026-11-30 a small host had two blocks of 25 s in "pass: work after the pass" with 0.4 s of processor time. One
  // came 30 s after the ready start, and one 30 min later: the times of the write of the snapshot. The steps below are
  // the parts of that work. Their names show which part waits for the disk.
  "after pass: keep of the pass",
  "snapshot: due check of the write",
  "snapshot: counts of the log",
  "snapshot: cut of the state",
  "snapshot: start of the write",
  "snapshot: chunk of the write",
  "checkpoint: note of the worker",
  "indicators: signals of the series",
  "indicators: breadth",
  "indicators: histories of the units",
  "indicators: record of the units",
  // The memory status file of the child (AL-256): the reads of `/proc` and the text of the file, one time in each minute.
  "status: memory file",
  "pass: events of the up time",
  // On 2026-12-02 the delivery step blocked a small host for 2.5 to 4.7 s (AL-300). The parts of the step before its first
  // call have their own names. A turn of the event loop comes between them.
  "delivery: incidents of the merge",
  "delivery: cut of the incidents",
  "delivery: holds of the places",
  "delivery: routes",
  // The parts of the routes part (AL-300). On 2026-12-03 the routes part blocked a small host 120 times in 17 min.
  "delivery: route of the incidents",
  "delivery: send limits",
  "delivery: throttle",
  "api: feed",
  // The parts of the steps before the view. On a small host that section held the loop for up to 3 s. A turn of the event
  // loop comes between its parts.
  "before the view: blocks of the loop",
  "before the view: quotas and stores",
  "before the view: holds and old places",
  "intake: ledger of the drills",
  "intake: ledger of the gaps",
  "intake: record of the news reader",
] as const;

/** The phases of the runtime in the shared buffer. The code of a phase is its index. */
export const BLOCK_PHASES: readonly ["none", "start: files", "start: open and fold of the log", "start: service and first pass", "run after the good start", "fold: write of the snapshot", ...typeof PASS_PHASES] = ["none", "start: files", "start: open and fold of the log", "start: service and first pass", "run after the good start", "fold: write of the snapshot", ...PASS_PHASES];

/** A phase of the runtime in the shared buffer. */
export type BlockPhase = (typeof BLOCK_PHASES)[number];

/** A step of a pass or of the exchange. */
export type PassPhase = (typeof PASS_PHASES)[number];

/**
 * This function names the phase of one step of synchronous work. It gets the phase and the work, and it gives the result of
 * the work. The phase before the step comes back at the end of the step, also when the work throws.
 */
export type PhaseScope = <T>(phase: PassPhase, work: () => T) => T;

/**
 * This function names the phase of the work from this time to the next turn of the event loop (AL-222). The work after an
 * answer of a host is a chain of promise steps, and that chain ends before the next turn. A step of `within()` in that
 * time keeps its own name.
 */
export type TurnScope = (phase: PassPhase) => void;

/**
 * This function gives the steps of a generator, each in a named step of `within`. Thus a block in one step of a sliced
 * job names the job. The close of the steps also closes the generator.
 */
export function* phasedSteps<T, R>(within: PhaseScope, phase: PassPhase, steps: Iterator<T, R, undefined>): Generator<T, R, undefined> {
  let done = false;
  try {
    for (;;) {
      const step = within(phase, () => steps.next());
      if (step.done === true) {
        done = true;
        return step.value;
      }
      yield step.value;
    }
  } finally {
    if (!done) steps.return?.();
  }
}

/**
 * This function gives a call that names the work after each answer. After the promise of `call` resolves, `note` runs
 * before the steps that wait for the promise. A rejected call does not run `note`.
 */
export function markedAnswers<A extends readonly unknown[], R>(call: (...args: A) => Promise<R>, note: () => void): (...args: A) => Promise<R> {
  return (...args) =>
    call(...args).then((value) => {
      note();
      return value;
    });
}

/** The index of the heartbeat in the shared buffer. */
const BEAT = 0;
/** The index of the code of the phase in the shared buffer. */
const PHASE = 1;
/** The index of the count of the reads of the worker. Only the worker writes it (AL-222). */
const READS = 2;
/** The index of the count of the lines that the worker did not write. Only the worker writes it (AL-222). */
const LOST = 3;

/** This function gives the count of the cells of the shared buffer. */
export const blockBufferCells = (): number => 4;

/** The count of the heartbeats that the main thread keeps with the counts of the worker. At one each second, it is 10 min. */
export const BEAT_RECORD = 600;

/** This function gives the time of the monotonic clock of the process in milliseconds. Each thread of the process reads the same clock. */
export const monoNow = (): number => Number(process.hrtime.bigint() / 1_000_000n);

/** The state of the worker between two reads: the last heartbeat that it read, and the count of the limits that it told for it. */
export interface BlockWatchState {
  readonly beat: number;
  readonly told: number;
}

/** The result of one read: the next state, and the age of the heartbeat when the read gives a line. */
export interface BlockStep {
  readonly state: BlockWatchState;
  readonly size?: Duration;
}

/**
 * This function decides one read of the worker. A new heartbeat starts a new count. A read gives a line when the age of the
 * heartbeat passes a limit that the worker did not tell for this heartbeat. A read that passes two limits gives one line.
 */
export function blockStep(state: BlockWatchState, beat: number, now: number, limits: readonly Duration[] = BLOCK_WATCH_LIMITS): BlockStep {
  const told = beat === state.beat ? state.told : 0;
  const size = now - beat;
  const reached = limits.filter((limit) => size >= limit).length;
  if (reached <= told) return { state: { beat, told } };
  return { state: { beat, told: reached }, size };
}

/** This function gives the label of the code of a phase. An unknown code gives its number. */
export function phaseLabel(code: number): string {
  return BLOCK_PHASES[code] ?? `code ${String(code)}`;
}

/** This function gives the size of a block as text. The text is the same as the text of `blockSizeText` of `@mark1russell7/alerts`. */
const sizeText = (size: Duration): string => (size < 10_000 ? `${(Math.round(size / 100) / 10).toFixed(1)} s` : `${String(Math.round(size / 1000))} s`);

/**
 * This function gives the line of a block that continues. The line has the format of `timedLogger()` in `output.ts`: the time of
 * the wall clock, a space and the message.
 */
export function blockWatchLine(wall: number, size: Duration, phase: number): string {
  const from = new Date(wall - size).toISOString();
  return `${new Date(wall).toISOString()} The event loop of the runtime is blocked for ${sizeText(size)} from ${from}, in the phase "${phaseLabel(phase)}". The block continues.\n`;
}

/** The ports of one read of the worker. */
export interface BlockReadPorts {
  readonly view: BigInt64Array;
  /** This function writes a line. It gives `false` when it did not write the line. */
  readonly write: (line: string) => boolean | void;
  readonly mono: () => number;
  readonly wall: () => number;
  readonly limits?: readonly Duration[];
}

/**
 * This function gives the read of the worker. Each call reads the shared buffer, and it writes the line of a passed limit. Each
 * call also adds one to the count of the reads. A line that the worker did not write adds one to the count of the lost lines.
 */
export function blockReader(ports: BlockReadPorts): () => void {
  let state: BlockWatchState = { beat: Number(Atomics.load(ports.view, BEAT)), told: 0 };
  const counts = ports.view.length > LOST;
  return () => {
    if (counts) Atomics.add(ports.view, READS, 1n);
    const beat = Number(Atomics.load(ports.view, BEAT));
    const now = ports.mono();
    const phase = Number(Atomics.load(ports.view, PHASE));
    const step = blockStep(state, beat, now, ports.limits);
    state = step.state;
    if (step.size !== undefined && ports.write(blockWatchLine(ports.wall(), step.size, phase)) === false && counts) Atomics.add(ports.view, LOST, 1n);
  };
}

/** The least length of a named step that the record of the phases keeps (AL-222). A block is 1 s or longer. */
export const STEP_KEPT: Duration = 200;

/** The count of the named steps that the record of the phases keeps. */
export const STEP_RECORD = 64;

/** The count of the changes of the phase of the runtime that the record keeps. */
export const PHASE_RECORD = 16;

/** The time of one phase in a block. */
export interface PhaseShare {
  readonly phase: BlockPhase;
  readonly ms: Duration;
}

/** The record of the phases and of the named steps of the main thread (AL-222). */
export interface PhaseRecord {
  /** This function records a change of the phase of the runtime. */
  phase(phase: BlockPhase): void;
  /** This function does the work of a named step, and it records the step when it is `STEP_KEPT` or longer. */
  readonly within: PhaseScope;
  /**
   * This function starts a named step, and it gives the function that ends the step. The record keeps the step when it is
   * `STEP_KEPT` or longer. The caller ends the step with no other work in between, as `untilTurn()` of the watch does.
   */
  open(phase: PassPhase): () => void;
  /** This function gives the time of each phase from `from` to `to`. The longest phase comes first. */
  phasesOf(from: number, to: number): readonly PhaseShare[];
}

/** One named step in the record: its phase, and its start and end on the clock of the record. */
interface StepEntry {
  readonly phase: PassPhase;
  readonly from: number;
  readonly to: number;
}

/**
 * This function gives a record of the phases on the clock `now`. The record keeps the last `STEP_RECORD` steps of
 * `STEP_KEPT` or longer and the last `PHASE_RECORD` changes of the phase. In a block, each time goes to the innermost step
 * that holds it. A time in no step goes to the phase of the runtime at that time.
 */
export function phaseRecord(now: () => number): PhaseRecord {
  const steps: StepEntry[] = [];
  const changes: { readonly phase: BlockPhase; readonly at: number }[] = [{ phase: "none", at: Number.NEGATIVE_INFINITY }];
  const baseAt = (at: number): BlockPhase => {
    let phase: BlockPhase = "none";
    for (const change of changes) if (change.at <= at) phase = change.phase;
    return phase;
  };
  const keep = (phase: PassPhase, from: number, to: number): void => {
    if (to - from < STEP_KEPT) return;
    steps.push({ phase, from, to });
    if (steps.length > STEP_RECORD) steps.shift();
  };
  return {
    phase: (phase) => {
      changes.push({ phase, at: now() });
      if (changes.length > PHASE_RECORD) changes.splice(1, 1);
    },
    within: (phase, work) => {
      const from = now();
      try {
        return work();
      } finally {
        keep(phase, from, now());
      }
    },
    open: (phase) => {
      const from = now();
      return () => keep(phase, from, now());
    },
    phasesOf: (from, to) => {
      const inside = steps.filter((step) => step.to > from && step.from < to);
      const cuts = [...new Set([from, to, ...inside.flatMap((step) => [step.from, step.to]), ...changes.map((change) => change.at)])]
        .filter((at) => at >= from && at <= to)
        .sort((a, b) => a - b);
      const shares = new Map<BlockPhase, number>();
      for (let index = 0; index + 1 < cuts.length; index += 1) {
        const start = cuts[index]!;
        const end = cuts[index + 1]!;
        // The innermost step that holds this part is the step with the latest start. An inner step can start in the same
        // millisecond as its outer step (AL-300). Then the inner step is the step with the earlier end. The steps are in
        // the order of their ends, and an inner step comes before its outer step. Thus with the same start and end, the
        // first step is the inner step.
        let holder: StepEntry | undefined;
        for (const step of inside) {
          if (step.from > start || step.to < end) continue;
          if (holder === undefined || step.from > holder.from || (step.from === holder.from && step.to < holder.to)) holder = step;
        }
        const phase = holder?.phase ?? baseAt(start);
        shares.set(phase, (shares.get(phase) ?? 0) + end - start);
      }
      return [...shares].map(([phase, ms]) => ({ phase, ms })).sort((a, b) => b.ms - a.ms);
    },
  };
}

/** The least size of a block that the tally counts (AL-256). A shorter block goes only into the longest blocks. */
export const BLOCK_TALLY_LEAST: Duration = 2_000;

/** The count of the longest blocks that the tally keeps (AL-256). */
export const BLOCK_TALLY_LONGEST = 5;

/** One block in the tally: the longest phase of the block, its size and its start on the wall clock. */
export interface TalliedBlock {
  readonly phase: BlockPhase;
  readonly ms: Duration;
  readonly at: number;
  /** The time of the garbage collection inside the block (AL-274). A block with no value has no measure. */
  readonly gcMs?: Duration;
}

/** The phase of the blocks and their count. */
export interface PhaseCount {
  readonly phase: BlockPhase;
  readonly count: number;
}

/** The tally of the blocks of the main thread (AL-256). Its memory has a fixed size. */
export interface BlockTally {
  /** This function adds one block with its longest phase. An unknown phase counts as `none`. */
  add(block: TalliedBlock): void;
  /** This function gives the count of the blocks over `BLOCK_TALLY_LEAST` of each phase with one block or more. The largest count comes first. */
  counts(): readonly PhaseCount[];
  /** This function gives the `BLOCK_TALLY_LONGEST` longest blocks. The longest block comes first. */
  longest(): readonly TalliedBlock[];
}

/**
 * This function gives an empty tally of blocks. The tally has one count for each phase of `BLOCK_PHASES` and at most
 * `BLOCK_TALLY_LONGEST` blocks. Thus its memory does not grow with the count of the blocks.
 */
export function blockTally(): BlockTally {
  const counts = BLOCK_PHASES.map(() => 0);
  let longest: TalliedBlock[] = [];
  return {
    add: (block) => {
      const code = BLOCK_PHASES.indexOf(block.phase);
      const known: TalliedBlock = code < 0 ? { ...block, phase: "none" } : block;
      if (known.ms > BLOCK_TALLY_LEAST) counts[Math.max(code, 0)]! += 1;
      longest = [...longest, known].sort((a, b) => b.ms - a.ms || a.at - b.at).slice(0, BLOCK_TALLY_LONGEST);
    },
    counts: () =>
      counts
        .map((count, code) => ({ phase: BLOCK_PHASES[code]!, count }))
        .filter((each) => each.count > 0)
        .sort((a, b) => b.count - a.count),
    longest: () => longest,
  };
}

/** The data that the main thread gives to the worker. */
export interface BlockWatchData {
  readonly buffer: SharedArrayBuffer;
  /** The target of the lines: a file descriptor, or the path of a file. The worker appends each line synchronously. */
  readonly target: number | string;
  readonly limits: readonly Duration[];
  readonly every: Duration;
}

/** The synchronous append of `node:fs`: `appendFileSync`. */
export type AppendSync = (target: number | string, text: string) => void;

/** The count of the tries of one write. A full pipe with no wait gives `EAGAIN`, and the supervisor reads the pipe again soon. */
const WRITE_TRIES = 3;

/** This function gives the write of a line to a target. A failed write writes nothing, because the worker has no other output. */
export function targetWrite(target: number | string, append: AppendSync): (line: string) => boolean {
  return (line) => {
    for (let attempt = 0; attempt < WRITE_TRIES; attempt += 1) {
      try {
        append(target, line);
        return true;
      } catch (error) {
        if ((error as { code?: unknown }).code !== "EAGAIN") return false;
      }
    }
    return false;
  };
}

/** The ports of the worker: the append of `node:fs`, and the message that tells the main thread that the reads run. */
export interface BlockWorkerPorts {
  readonly append: AppendSync;
  readonly ready: () => void;
}

/** This function is the body of the worker. It starts the timer of the reads, and then it tells the main thread. */
export function blockWatchWorker(data: BlockWatchData, ports: BlockWorkerPorts): void {
  const read = blockReader({ view: new BigInt64Array(data.buffer), write: targetWrite(data.target, ports.append), mono: monoNow, wall: () => Date.now(), limits: data.limits });
  // no-raw-loop: the source of the worker imports no package (ends when the worker can import the loop core)
  setInterval(read, data.every);
  ports.ready();
}

/**
 * This function gives the source of the worker: the constants and the functions of this module that the worker uses, as one
 * JavaScript module. Each function refers only to its parameters, to the globals of JavaScript and to the names of this source.
 * Node strips the types of a `.ts` module, thus the text of each function is JavaScript.
 */
export function blockWatchSource(): string {
  return [
    'import { appendFileSync } from "node:fs";',
    'import { parentPort, workerData } from "node:worker_threads";',
    `const BEAT = ${String(BEAT)};`,
    `const PHASE = ${String(PHASE)};`,
    `const READS = ${String(READS)};`,
    `const LOST = ${String(LOST)};`,
    `const WRITE_TRIES = ${String(WRITE_TRIES)};`,
    `const BLOCK_WATCH_LIMITS = ${JSON.stringify(BLOCK_WATCH_LIMITS)};`,
    `const BLOCK_PHASES = ${JSON.stringify(BLOCK_PHASES)};`,
    `const monoNow = ${monoNow.toString()};`,
    `const sizeText = ${sizeText.toString()};`,
    ...[blockStep, phaseLabel, blockWatchLine, blockReader, targetWrite, blockWatchWorker].map((part) => part.toString()),
    'blockWatchWorker(workerData, { append: appendFileSync, ready: () => parentPort.postMessage("ready") });',
    "",
  ].join("\n");
}

/** The options of `startBlockWatch()`. */
export interface BlockWatchOptions {
  /**
   * The target of the lines: a file descriptor, or the path of a file. The runtime gives the descriptor 2. The supervisor
   * writes that output to the log file of the runtime, and it holds the rotation of that file.
   */
  readonly target: number | string;
  /** The ages of the heartbeat that each give one line. The default is `BLOCK_WATCH_LIMITS`. */
  readonly limits?: readonly Duration[];
  /** The time between two heartbeats. The default is `BLOCK_BEAT_EVERY`. */
  readonly beatEvery?: Duration;
  /** The time between two reads of the worker. The default is `BLOCK_READ_EVERY`. */
  readonly readEvery?: Duration;
  /** This function gets a fault of the worker. The watch stops after a fault. */
  readonly onError?: (error: unknown) => void;
}

/** The counts of the worker in a block (AL-222). */
export interface WorkerCounts {
  readonly reads: number;
  readonly lost: number;
}

/** A running watch of long blocks. */
export interface BlockWatch {
  /** This function sets the phase of the runtime in the shared buffer. */
  phase(phase: BlockPhase): void;
  /** This function names the phase of one step of synchronous work, and then puts back the phase before the step (AL-222). */
  readonly within: PhaseScope;
  /** This function names the phase of the work up to the next turn of the event loop (AL-222). */
  readonly untilTurn: TurnScope;
  /**
   * This function gives the time of each phase in a block from `from` to `to` on the clock of `monoNow()` (AL-222). The
   * times come from the record of the main thread. The longest phase comes first.
   */
  phasesOf(from: number, to: number): readonly PhaseShare[];
  /**
   * This function gives the counts of the worker in a block from `from` to `to` (AL-222). The counts are its reads and
   * the lines that it did not write. The counts come from the heartbeats before and after the block. Thus they can include a part of a
   * second at each end. The result is `undefined` when the main thread has no heartbeat before or after the block.
   */
  workerOf(from: number, to: number): WorkerCounts | undefined;
  /** This promise resolves when the worker reads the buffer on its timer. */
  readonly ready: Promise<void>;
  /** This function stops the heartbeat and the worker. A second call does nothing. */
  stop(): Promise<void>;
}

/**
 * This function starts the heartbeat and the worker of the watch. The timer of the heartbeat and the worker do not keep the
 * process alive. The worker gets no environment and no flag of the process.
 */
export function startBlockWatch(options: BlockWatchOptions): BlockWatch {
  const record = phaseRecord(monoNow);
  const buffer = new SharedArrayBuffer(blockBufferCells() * BigInt64Array.BYTES_PER_ELEMENT);
  const view = new BigInt64Array(buffer);
  const beats: { readonly at: number; readonly reads: number; readonly lost: number }[] = [];
  const beat = (): void => {
    const at = monoNow();
    Atomics.store(view, BEAT, BigInt(at));
    beats.push({ at, reads: Number(Atomics.load(view, READS)), lost: Number(Atomics.load(view, LOST)) });
    if (beats.length > BEAT_RECORD) beats.shift();
  };
  beat();
  // no-raw-loop: the beat measures the main thread, so its timer does no other work (ends when the loop core has a beat)
  const timer = setInterval(beat, options.beatEvery ?? BLOCK_BEAT_EVERY);
  timer.unref();
  const data: BlockWatchData = { buffer, target: options.target, limits: options.limits ?? BLOCK_WATCH_LIMITS, every: options.readEvery ?? BLOCK_READ_EVERY };
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(blockWatchSource())}`), { workerData: data, env: {}, execArgv: [], stdout: true, stderr: true, resourceLimits: BLOCK_WORKER_LIMITS });
  worker.unref();
  let stopped = false;
  const ready = new Promise<void>((resolve, reject) => {
    worker.once("message", () => resolve());
    worker.once("error", reject);
  });
  // A rejected ready with no reader does not stop the process.
  ready.catch(() => undefined);
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    await worker.terminate();
  };
  // A fault of the worker stops the watch. An `error` event with no listener stops the process.
  worker.on("error", (error) => {
    options.onError?.(error);
    void stop();
  });
  // The phase in the buffer is the innermost step of `within()`, then a step to the next turn, then the phase of the runtime.
  // Thus a change of the phase of the runtime in a step stays after the step (AL-222).
  let base = 0n;
  const held: bigint[] = [];
  let turns = 0;
  let turnCode = 0n;
  const show = (): void => {
    Atomics.store(view, PHASE, held.at(-1) ?? (turns > 0 ? turnCode : base));
  };
  return {
    phase: (phase) => {
      base = BigInt(BLOCK_PHASES.indexOf(phase));
      show();
      record.phase(phase);
    },
    within: (phase, work) => {
      held.push(BigInt(BLOCK_PHASES.indexOf(phase)));
      show();
      try {
        return record.within(phase, work);
      } finally {
        held.pop();
        show();
      }
    },
    untilTurn: (phase) => {
      turns += 1;
      turnCode = BigInt(BLOCK_PHASES.indexOf(phase));
      show();
      const end = record.open(phase);
      setImmediate(() => {
        end();
        turns -= 1;
        show();
      });
    },
    phasesOf: (from, to) => record.phasesOf(from, to),
    workerOf: (from, to) => {
      const before = beats.findLast((each) => each.at <= from);
      const after = beats.find((each) => each.at >= to);
      if (before === undefined || after === undefined) return undefined;
      return { reads: after.reads - before.reads, lost: after.lost - before.lost };
    },
    ready,
    stop,
  };
}
