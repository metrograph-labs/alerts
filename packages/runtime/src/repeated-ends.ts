/**
 * This module groups the repeated ends of one copy into one incident of its first check.
 *
 * The first check of a copy goes down when the copy ends for longer than the period and the grace of the check. The check
 * then tells the owner one time. Before this module, the first pass of the next start sent a success. Thus the check went
 * up, and the next end told the owner again: one message or one call for each end.
 *
 * - A start that finds its first check down is inside an incident. It holds its success pings, thus the check stays down.
 * - A check that is down cannot go down again. Thus the ends inside the incident make no second call.
 * - The other copy tells each later end with its stages `unread`, `unsteady` and `dark`. Each stage gets `notice` at most.
 * - The incident ends when the copy operates for `END_GROUP` with no end. Then the check gets its success.
 *
 * Life safety comes first. The group holds only while another copy is steady (`steadyCopy`). When the steady copy stops its
 * answers, the group ends, and the check gets its success at the next pass. The first check of the steady copy and the
 * shared loud check get the same pings as before. Thus a loss of all the copies gives its call as before.
 *
 * The group holds only a ping. It does not change the assessment, the delivery or the escalation of an alert.
 */
import { copyStages, type CopyStage, type CopyWatch, type Duration, type Instant } from "@mark1russell7/alerts";
import type { JointWatch } from "./joint.ts";

const MINUTE = 60_000;

/** The run of a copy with no end that ends its incident: 1 hour after its first pass. */
export const END_GROUP: Duration = 60 * MINUTE;

/**
 * The run of another copy that makes it steady for a group: `END_GROUP` and the longest ready window, 10 minutes. A copy
 * with this run is not in an incident of its own. Thus two copies do not hold their first checks at the same time.
 */
export const STEADY_RUN: Duration = END_GROUP + 10 * MINUTE;

// Each of these stages tells that the other copy does not answer, or that it sends nothing.
const LOST_STAGES: readonly CopyStage[] = ["unread", "unsteady", "dark"];

/**
 * This function tells if another copy is steady at the time `at`. Its last read passed, it has no stage of a lost copy, and
 * its run is `STEADY_RUN` or longer. A copy that does not tell the start of its run is not steady.
 */
export function steadyCopy(watch: CopyWatch, at: Instant): boolean {
  const { read } = watch;
  if (read?.lastEnd === undefined || watch.unsteadySince !== undefined) return false;
  if (copyStages(watch, at).some((stage) => LOST_STAGES.includes(stage))) return false;
  // The start of the run is on the clock of the other copy. The skew moves `at` to that clock.
  return at + read.skew - read.lastEnd.startedAt >= STEADY_RUN;
}

/** The facts of the group of a start. */
export interface EndGroupOptions {
  /** The watch of the first check of this copy. The first pass of a start reads it before its ping. */
  readonly check: Pick<JointWatch, "uptime">;
  /** This function gives the watches of the other copies. */
  readonly copies: () => readonly CopyWatch[];
}

/** This function tells if a copy holds its success ping at the time `at`. The value `ran` is the time after the first pass of the start. */
export type EndGroup = (at: Instant, ran: Duration) => boolean;

/**
 * This function makes the group of one start. Its first use opens the group when the last read of the first check tells that
 * the check is down. With no good read, the group does not open, and the copy pings as before. An open group ends one time:
 * after `END_GROUP`, or at the first pass with no steady copy.
 */
export function endGroup(options: EndGroupOptions): EndGroup {
  let open: boolean | undefined;
  return (at, ran) => {
    open ??= options.check.uptime()?.readState?.up === false;
    open = open && ran < END_GROUP && options.copies().some((watch) => steadyCopy(watch, at));
    return open;
  };
}
