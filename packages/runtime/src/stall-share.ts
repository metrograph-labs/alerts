/**
 * This module fits the share of the stall excuse of the liveness probe from the log of the supervisor. The supervisor
 * writes the measured stall share (`stalledShare`) of each liveness failure, counted or excused.
 *
 * - `livenessReader` reads the runs of failures from the text of the log. A run is the failures in sequence of one process.
 * - `replayRun` tells if a run stops the process with an excuse of a different share.
 * - `stallShareFit` counts the stops of each share, and it picks a share.
 *
 * A run that ends with an answer is a proof: the process did not hang, thus a stop in that run is a false stop. A run that
 * ends with a stop is no proof, because nobody knows if the process came back. The fit counts these runs apart.
 */
import type { AliveStall } from "@mark1russell7/service/host";

/** The end of a run: the process answered again, the supervisor stopped it, or the log ends or changes the process first. */
export type LivenessEnd = "answered" | "stopped" | "open";

/** The liveness failures in sequence of one process. */
export interface LivenessRun {
  /** The time of the first failure, as the log gives it. */
  readonly at: string;
  /** The process ID of the program. */
  readonly pid: number;
  /** The stall share of each failure, in order. A failure with no measured share gives `null`. */
  readonly shares: readonly (number | null)[];
  readonly end: LivenessEnd;
}

/** The most lines of one entry. The fields of a liveness entry use at most 6 lines, thus the rest of a long text is not kept. */
export const ENTRY_LINES = 12;

// An entry starts at a line with the ISO time of the wall clock. The fields of the entry can use more lines.
const ENTRY = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z) /u;
const FAILED = /: the liveness probe failed (?:\d+ of \d+ times in sequence|in a full stall of the host) /u;
const STOPPED = / is not alive, thus it stops(?: |$)/u;
const ANSWERED = / is alive again(?: |$)/u;

/** This function gives a number field of an entry, as the console writes it, or `undefined` when the entry has no such field. */
function numberField(entry: string, name: string): number | undefined {
  const found = new RegExp(`[{,\\s]${name}: (-?[\\d.]+(?:e-?\\d+)?)`, "u").exec(entry)?.[1];
  const value = found === undefined ? Number.NaN : Number(found);
  return Number.isFinite(value) ? value : undefined;
}

/** The reader of the runs of a log. It keeps one entry and the runs, not the log. */
export interface LivenessReader {
  /** This function takes the next line of the log. */
  line(text: string): void;
  /** This function takes the end of the log, and it gives the runs in their order. */
  end(): readonly LivenessRun[];
}

/**
 * This function makes a reader of the runs of liveness failures in a log of the supervisor. Each entry of the supervisor
 * starts with its time (`timedLogger`). For a journal of systemd, use `journalctl --output=cat`, because that form has no
 * other prefix. The lines of the runtime and each other line change nothing.
 */
export function livenessReader(): LivenessReader {
  const runs: LivenessRun[] = [];
  let run: { at: string; pid: number; shares: (number | null)[] } | undefined;
  const close = (end: LivenessEnd): void => {
    if (run !== undefined) runs.push({ ...run, end });
    run = undefined;
  };
  const take = (at: string, entry: string): void => {
    const failed = FAILED.test(entry);
    const stopped = !failed && STOPPED.test(entry);
    if (!failed && !stopped && !ANSWERED.test(entry)) return;
    const pid = numberField(entry, "pid");
    if (pid === undefined) return;
    if (run !== undefined && run.pid !== pid) close("open");
    if (failed || stopped) {
      run ??= { at, pid, shares: [] };
      run.shares.push(numberField(entry, "stalledShare") ?? null);
      if (stopped) close("stopped");
    } else close("answered");
  };
  let at = "";
  let entry: string[] = [];
  const flush = (): void => {
    if (entry.length > 0) take(at, entry.join("\n"));
    entry = [];
  };
  return {
    line(text) {
      const time = ENTRY.exec(text)?.[1];
      if (time !== undefined) {
        flush();
        at = time;
        entry = [text];
      } else if (entry.length > 0 && entry.length < ENTRY_LINES) entry.push(text);
    },
    end() {
      flush();
      close("open");
      return runs;
    },
  };
}

/** This function gives the runs of liveness failures in the lines of a log (`livenessReader`). */
export function livenessRuns(lines: Iterable<string>): readonly LivenessRun[] {
  const reader = livenessReader();
  for (const line of lines) reader.line(line);
  return reader.end();
}

/**
 * This function tells if a run stops the process with an excuse. It uses the rule of the supervisor: a failure with a share
 * at or above `stall.share` does not count, up to `stall.most` excused failures. The process stops at `failures` counted failures.
 */
export function replayRun(run: Pick<LivenessRun, "shares">, stall: AliveStall, failures: number): boolean {
  let excused = 0;
  let counted = 0;
  for (const share of run.shares) {
    if (share !== null && share >= stall.share && excused < stall.most) excused += 1;
    else counted += 1;
    if (counted >= failures) return true;
  }
  return false;
}

/** The counts of one share of the excuse. */
export interface ShareCounts {
  readonly share: number;
  /** The runs that ended with an answer, and that stop the process with this share. Each is a false stop. */
  readonly falseStops: number;
  /** The runs that ended with a stop, and that do not stop the process in the same failures with this share. */
  readonly spared: number;
}

/** The fit of the share of the stall excuse. */
export interface StallShareFit {
  /** The counts of the runs by their end. */
  readonly ends: Readonly<Record<LivenessEnd, number>>;
  /** The failures with no measured share. They count at each share. */
  readonly unmeasured: number;
  readonly shares: readonly ShareCounts[];
  /** The picked share. */
  readonly share: number;
}

/** The shares that the fit compares: from 0.05 to 1 in steps of 0.05. */
export const FIT_SHARES: readonly number[] = Array.from({ length: 20 }, (_, index) => (index + 1) / 20);

/** The options of `stallShareFit`. */
export interface FitOptions {
  /** The excuse of the supervisor. The fit keeps its share when no other share has fewer false stops. */
  readonly stall: AliveStall;
  /** The counted failures in sequence that stop the process. */
  readonly failures: number;
  /** The shares that the fit compares. The default is `FIT_SHARES`. */
  readonly shares?: readonly number[];
}

/**
 * This function fits the share of the stall excuse. The picked share has the fewest false stops. When the share of the supervisor has
 * that count, the fit keeps it, because the log gives no proof for a change. Else the fit picks the highest share with that
 * count. A higher share excuses fewer failures, thus a process that hangs stops sooner.
 */
export function stallShareFit(runs: readonly LivenessRun[], options: FitOptions): StallShareFit {
  const now = options.stall.share;
  const list = [...new Set([...(options.shares ?? FIT_SHARES), now])].sort((a, b) => a - b);
  const ends: Record<LivenessEnd, number> = { answered: 0, stopped: 0, open: 0 };
  let unmeasured = 0;
  for (const run of runs) {
    ends[run.end] += 1;
    for (const share of run.shares) if (share === null) unmeasured += 1;
  }
  const shares = list.map((share): ShareCounts => {
    const stall = { ...options.stall, share };
    let falseStops = 0;
    let spared = 0;
    for (const run of runs) {
      if (run.end === "open") continue;
      const stops = replayRun(run, stall, options.failures);
      if (run.end === "answered" && stops) falseStops += 1;
      if (run.end === "stopped" && !stops) spared += 1;
    }
    return { share, falseStops, spared };
  });
  const fewest = shares.reduce((least, { falseStops }) => Math.min(least, falseStops), Number.POSITIVE_INFINITY);
  const best = shares.filter(({ falseStops }) => falseStops === fewest);
  const share = best.some((entry) => entry.share === now) ? now : (best.at(-1)?.share ?? now);
  return { ends, unmeasured, shares, share };
}
