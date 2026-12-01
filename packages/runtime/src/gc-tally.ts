/**
 * This module holds the tally of the garbage collection of the runtime child (AL-274). The memory status file shows it, and
 * each long block of the event loop gets the time of the garbage collection inside the block. Thus an operator sees if a long
 * block is work or garbage collection.
 *
 * - The pauses come from the `gc` entries of `node:perf_hooks`.
 * - The tally keeps one count and one sum for each kind, the longest pauses and the recent pauses. Its memory does not grow
 *   with the count of the pauses.
 *
 * This module only shows the garbage collection. It changes no setting of V8.
 */
import { constants, performance, PerformanceObserver } from "node:perf_hooks";
import type { Duration } from "@mark1russell7/alerts";

/** The kinds of a pause of the garbage collection of V8. */
export const GC_KINDS = ["minor", "major", "incremental", "weak"] as const;

/** One kind of a pause of the garbage collection. */
export type GcKind = (typeof GC_KINDS)[number];

/** One pause of the garbage collection. The time `at` is the start of the pause on the wall clock, in milliseconds. */
export interface GcPause {
  readonly kind: GcKind;
  readonly ms: Duration;
  readonly at: number;
}

/** The count and the sum of the pauses of one kind. */
export interface GcTotal {
  readonly count: number;
  readonly ms: Duration;
}

/** The count of the longest pauses that the tally keeps. */
export const GC_TALLY_LONGEST = 3;

/** The largest count of the recent pauses that the tally keeps. */
export const GC_RECENT_COUNT = 2_048;

/** The largest age of a recent pause, after the newest pause. */
export const GC_RECENT_AGE: Duration = 120_000;

/**
 * The time from the end of a block to its entry in the tally of the blocks. The observer of `node:perf_hooks` gives the
 * pauses of a block after the block, thus the entry of the block waits for them.
 */
export const GC_SETTLE: Duration = 1_000;

/** The tally of the pauses of the garbage collection. */
export interface GcTally {
  /** This function adds one pause. */
  add(pause: GcPause): void;
  /** This function gives the count and the sum of the pauses of each kind. */
  totals(): Readonly<Record<GcKind, GcTotal>>;
  /** This function gives the `GC_TALLY_LONGEST` longest pauses. The longest pause comes first. */
  longest(): readonly GcPause[];
  /** This function gives the time of the recent pauses inside the time from `from` to `to` on the wall clock. */
  within(from: number, to: number): Duration;
}

/** This function gives an empty tally of pauses. */
export function gcTally(): GcTally {
  const totals = Object.fromEntries(GC_KINDS.map((kind) => [kind, { count: 0, ms: 0 }])) as Record<GcKind, { count: number; ms: number }>;
  let longest: GcPause[] = [];
  let recent: GcPause[] = [];
  return {
    add: (pause) => {
      totals[pause.kind].count += 1;
      totals[pause.kind].ms += pause.ms;
      if (longest.length < GC_TALLY_LONGEST || pause.ms > longest[longest.length - 1]!.ms) {
        longest = [...longest, pause].sort((a, b) => b.ms - a.ms || a.at - b.at).slice(0, GC_TALLY_LONGEST);
      }
      recent.push(pause);
      const oldest = pause.at - GC_RECENT_AGE;
      if (recent.length > GC_RECENT_COUNT || recent[0]!.at < oldest) recent = recent.filter((each) => each.at >= oldest).slice(-GC_RECENT_COUNT);
    },
    totals: () => Object.fromEntries(GC_KINDS.map((kind) => [kind, { ...totals[kind] }])) as Record<GcKind, GcTotal>,
    longest: () => longest,
    within: (from, to) => recent.reduce((sum, pause) => sum + Math.max(0, Math.min(to, pause.at + pause.ms) - Math.max(from, pause.at)), 0),
  };
}

/** This function gives the kind of the code of a `gc` entry of `node:perf_hooks`. An unknown code gives `minor`. */
export function gcKindOf(code: number): GcKind {
  if (code === constants.NODE_PERFORMANCE_GC_MAJOR) return "major";
  if (code === constants.NODE_PERFORMANCE_GC_INCREMENTAL) return "incremental";
  if (code === constants.NODE_PERFORMANCE_GC_WEAKCB) return "weak";
  return "minor";
}

/** The ports of `watchGc()`. */
export interface GcWatchPorts {
  readonly tally: Pick<GcTally, "add">;
  /** This function gives the time of the wall clock in milliseconds. */
  readonly wall: () => number;
}

/** This function starts the observer of the `gc` entries. It gives the function that stops the observer. */
export function watchGc(ports: GcWatchPorts): () => void {
  const observer = new PerformanceObserver((list) => {
    // The entries come after the pauses: the wall time of each start is the time of the wall clock less its age.
    const wall = ports.wall();
    const now = performance.now();
    for (const entry of list.getEntries()) {
      // The types of this version of Node have no field `detail` on an entry, but each `gc` entry has it.
      const detail = (entry as { readonly detail?: { readonly kind?: number } }).detail;
      const kind = gcKindOf(detail?.kind ?? 0);
      ports.tally.add({ kind, ms: entry.duration, at: Math.round(wall - (now - entry.startTime)) });
    }
  });
  observer.observe({ entryTypes: ["gc"] });
  return () => observer.disconnect();
}
