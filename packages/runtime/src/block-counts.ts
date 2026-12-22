/**
 * This module reads the counts of the long blocks from the memory status file (`memory-status.ts`). An operator reads the
 * file one time after a run of some hours. The reader gives the count and the rate of each phase since the good start.
 *
 * The reader also gives a verdict for the steps before the view of the state. A small host had blocks of up to 3 s in these
 * steps, and later a turn of the event loop came between them. The verdict tells if a run of `VERDICT_WINDOW` had such a block.
 */
import type { Duration } from "@mark1russell7/alerts";
import { err, ok, type Result } from "@mark1russell7/optional";
import { countOf } from "@mark1russell7/text";
import { z } from "zod";
import { BLOCK_PHASES } from "./block-watch.ts";

/** The least time from the good start to the write of the file for a verdict with no block. */
export const VERDICT_WINDOW: Duration = 2 * 3_600_000;

/** The phases of the steps before the view of the state. */
export const BEFORE_VIEW_PHASES: readonly string[] = BLOCK_PHASES.filter((phase) => phase === "pass: steps before the view" || phase.startsWith("before the view: "));

const time = z.iso.datetime();
const fileSchema = z.object({
  format: z.literal(1),
  at: time,
  readyAt: time.exactOptional(),
  blocks: z.object({ least: z.number(), counts: z.record(z.string(), z.int().min(0)), others: z.int().min(0) }),
});

/**
 * The verdict for the steps before the view:
 *
 * - `blocks`: these steps had one block or more.
 * - `clear`: a run of `VERDICT_WINDOW` or longer had no block in these steps.
 * - `short`: the run had no such block, but it is shorter than `VERDICT_WINDOW`.
 * - `hidden`: the file names no such block, but it does not name the phase of each block.
 */
export type BeforeViewVerdict = "blocks" | "clear" | "short" | "hidden";

/** The counts of the long blocks since the good start. */
export interface BlockCounts {
  /** The time of the write of the file. */
  readonly at: string;
  /** The time from the good start to the write. */
  readonly window: Duration;
  /** The least size of a counted block. */
  readonly least: Duration;
  /** The count and the rate in one hour of each phase that the file names. The largest count comes first. */
  readonly phases: readonly { readonly phase: string; readonly count: number; readonly perHour: number }[];
  /** The count of the blocks of the phases that the file does not name. */
  readonly others: number;
  /** The count of the blocks of the steps before the view. */
  readonly beforeView: number;
  readonly verdict: BeforeViewVerdict;
}

/** This function reads the text of the memory status file. A bad text, or a runtime with no good start, gives a problem. */
export function readBlockCounts(text: string): Result<BlockCounts, string> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return err("The memory status file is not JSON.");
  }
  const parsed = fileSchema.safeParse(value);
  if (!parsed.success) return err(`The memory status file has a bad field: ${parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ")}.`);
  const { at, readyAt, blocks } = parsed.data;
  if (readyAt === undefined) return err("The runtime has no good start yet, thus it has no count.");
  const window = Date.parse(at) - Date.parse(readyAt);
  if (window <= 0) return err("The memory status file is not newer than the good start.");
  const phases = Object.entries(blocks.counts)
    .map(([phase, count]) => ({ phase, count, perHour: (count * 3_600_000) / window }))
    .sort((a, b) => b.count - a.count);
  const beforeView = phases.filter((each) => BEFORE_VIEW_PHASES.includes(each.phase)).reduce((total, each) => total + each.count, 0);
  const verdict = beforeView > 0 ? "blocks" : blocks.others > 0 ? "hidden" : window < VERDICT_WINDOW ? "short" : "clear";
  return ok({ at, window, least: blocks.least, phases, others: blocks.others, beforeView, verdict });
}

const VERDICTS: Readonly<Record<BeforeViewVerdict, string>> = {
  blocks: "The steps before the view still hold the loop.",
  clear: "The steps before the view held the loop in no long block.",
  short: "The steps before the view have no long block yet, but the run is too short for a verdict. Read the file again later.",
  hidden: "The file does not name the phase of each block, thus there is no verdict. Read the log for the other phases.",
};

/** This function gives the lines of the counts for a person. */
export function blockCountsLines(counts: BlockCounts): readonly string[] {
  return [
    `The run is ${(counts.window / 3_600_000).toFixed(1)} h long from its good start to ${counts.at}. The counts are of blocks over ${String(counts.least / 1000)} s.`,
    ...counts.phases.map((each) => `${each.phase}: ${countOf(each.count, "block")}, ${each.perHour.toFixed(1)} in one hour.`),
    ...(counts.others > 0 ? [`Other phases: ${countOf(counts.others, "block")}.`] : []),
    `Before the view: ${countOf(counts.beforeView, "block")}. ${VERDICTS[counts.verdict]}`,
  ];
}
