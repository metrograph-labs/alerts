/**
 * This module holds the drills of this copy of the system (AL-43). It gives the drills that the copy starts and the start
 * of each due drill. It also decides the start of a run on demand. It gives the acknowledgment of each run, and the next time
 * when a drill changes. The functions read no clock.
 */
import { DRILL_KIND, drillDue, drillInCopy, drillInQuiet, drillLine, drillVerdict, missedDrillAt, nextDrillAt, type Acknowledgment, type Delivery, type DrillConfig, type DrillRun, type DrillSnapshot, type DrillWatch, type Instant, type QuietWindow, type Recipient, type Report, type ReportId } from "@mark1russell7/alerts";
import { envelope, frameTag, type DrillDemandEvent, type DrillEvent } from "./events.ts";
import { lastDrillStart, type RuntimeState } from "./state-shape.ts";

/** A drill that this copy starts, with the quiet window of its person. */
export interface CopyDrill {
  readonly drill: DrillConfig;
  readonly quiet?: QuietWindow;
}

/**
 * This function gives the drills that the copy `copy` of the rank `rank` starts (`drillInCopy`). Each drill has the
 * quiet window of its person. Thus the start of a drill does not come in the quiet window.
 */
export function copyDrills(drills: readonly DrillConfig[], recipients: readonly Recipient[], copy: string, rank: number): CopyDrill[] {
  return drills.flatMap((drill) => {
    if (!drillInCopy(drill, copy, rank)) return [];
    const quiet = recipients.find((recipient) => recipient.watch.person === drill.person)?.watch.quiet;
    return [quiet === undefined ? { drill } : { drill, quiet }];
  });
}

/**
 * This function gives the drills of other copies that the copy `copy` of the rank `rank` watches (`watchedDrillMiss`).
 * Each drill has the quiet window of its person, as in `copyDrills`.
 *
 * - A drill with a list of copies gives one watch for each copy of the list, other than `copy`.
 * - A drill with no list starts in the copy of rank 0. Each copy of another rank watches it, with no copy in the watch.
 * - The watch reads only the copies that are peers of this copy. It has no read of another copy.
 */
export function watchedDrills(drills: readonly DrillConfig[], recipients: readonly Recipient[], copy: string, rank: number): DrillWatch[] {
  return drills.flatMap((drill) => {
    const quiet = recipients.find((recipient) => recipient.watch.person === drill.person)?.watch.quiet;
    const watched = drill.copies === undefined ? (rank === 0 ? [] : [undefined]) : drill.copies.filter((other) => other !== copy);
    return watched.map((other): DrillWatch => ({ drill, ...(quiet === undefined ? {} : { quiet }), ...(other === undefined ? {} : { copy: other }) }));
  });
}

// The last run of the schedule of a drill. The next start and the missed start count from it. Thus a run on demand moves neither.
function plannedRuns(state: Pick<RuntimeState, "drills">, drill: string): DrillRun[] {
  const at = state.drills[drill];
  return at === undefined ? [] : [{ drill, at }];
}

/** The part of a run report that names its run. */
export type RunReport = Pick<Report, "id" | "onset">;

/** The facts of a run: the ids of its reports, the sends and the acknowledgments. */
export interface RunSignals {
  readonly reports: ReadonlySet<ReportId>;
  readonly deliveries: readonly Delivery[];
  readonly acks: readonly Acknowledgment[];
}

/**
 * This function gives the first acknowledgment that tests the path of a drill, for the run that starts at `at`. It is an
 * acknowledgment of the person of the drill on the channel of the path, for a report of the run. An acknowledgment in the
 * user interface or on another channel does not test the path.
 *
 * An acknowledgment by the link of a message (`link`) also tests the path. The channel of the path must deliver the run
 * report to the person before it. The person then opened the message of that channel, and pushed its button.
 */
export function pathAcknowledgment(drill: DrillConfig, at: Instant, { reports, deliveries, acks }: RunSignals): Acknowledgment | undefined {
  const { channel } = drill.path;
  const onPath = (ack: Acknowledgment): boolean =>
    ack.via === channel || (ack.via === "link" && deliveries.some((delivery) => delivery.channel === channel && delivery.incident === ack.incident && delivery.person === ack.person && delivery.level === ack.level && delivery.at <= ack.at));
  let first: Acknowledgment | undefined;
  for (const ack of acks) {
    if (ack.person !== drill.person || !onPath(ack) || ack.at < at || !reports.has(ack.incident)) continue;
    if (first === undefined || ack.at < first.at) first = ack;
  }
  return first;
}

/**
 * This function gives the last run of a drill in the state, or `undefined` before the first start. The run has the first
 * acknowledgment that tests its path (`pathAcknowledgment`), for a run report of the copy after the start.
 */
export function drillRunOf(state: Pick<RuntimeState, "drills" | "demands" | "merge">, copy: string, drill: DrillConfig): DrillRun | undefined {
  const at = lastDrillStart(state, drill.id);
  if (at === undefined) return undefined;
  const code = `${DRILL_KIND}.run`;
  const reports = new Set(
    state.merge.reports.flatMap((report) => (report.kind.code === code && report.parameters["drill"]?.[0] === drill.id && report.parameters["copy"]?.[0] === copy && report.onset !== undefined && report.onset >= at ? [report.id] : [])),
  );
  const acked = pathAcknowledgment(drill, at, { reports, deliveries: state.merge.deliveries, acks: state.merge.acks })?.at;
  return acked === undefined ? { drill: drill.id, at } : { drill: drill.id, at, acked };
}

/**
 * This function gives the events of the drills that start at the time `at`: each drill whose next start is `at`. The
 * id of an event has the drill, the copy and the time. Thus a write that repeats changes nothing.
 */
export function drillStarts(state: Pick<RuntimeState, "drills" | "steps">, drills: readonly CopyDrill[], copy: string, at: Instant): DrillEvent[] {
  return drills.flatMap(({ drill, quiet }) => {
    if (!drillDue(drill, plannedRuns(state, drill.id), at, quiet)) return [];
    return [{ ...envelope("drill", `drill:${copy}:${drill.id}:${String(at)}${frameTag(state.steps.length)}`, at), drill: drill.id, copy }];
  });
}

/**
 * The outcome of a call that starts a run of a drill on demand.
 *
 * - `started`: the event of the call starts the run.
 * - `unknown`: this copy starts no drill with this id.
 * - `running`: the last run still waits for its acknowledgment, or its line is open. Two runs that wait together hide a verdict.
 * - `quiet`: the run reaches the quiet window of the person (`drillInQuiet`).
 * - `scheduled`: the schedule starts a run before the end of the wait of this run. That run hides the verdict of this run.
 */
export type DrillDemandOutcome = "started" | "unknown" | "running" | "quiet" | "scheduled";

/** The decision of a call that starts a run of a drill on demand. A started run has its event and the end of its wait. */
export type DrillDemand = { readonly outcome: "started"; readonly event: DrillDemandEvent; readonly until: Instant } | { readonly outcome: Exclude<DrillDemandOutcome, "started"> };

/**
 * This function decides a start on demand of the drill `id` at the time `at`. The window of the starts and the time `every` are
 * rules of the schedule, thus they do not refuse the call. The run keeps the quiet window of the person, as each run does.
 */
export function drillDemand(state: Pick<RuntimeState, "drills" | "demands" | "merge" | "lines" | "steps">, drills: readonly CopyDrill[], copy: string, id: string, at: Instant): DrillDemand {
  const entry = drills.find(({ drill }) => drill.id === id);
  if (entry === undefined) return { outcome: "unknown" };
  const { drill, quiet } = entry;
  const run = drillRunOf(state, copy, drill);
  if ((run !== undefined && drillVerdict(drill, run, at).state === "pending") || state.lines.open[drillLine(copy, id)] !== undefined) return { outcome: "running" };
  if (quiet !== undefined && drillInQuiet(drill, at, quiet)) return { outcome: "quiet" };
  const until = at + drill.ackWithin;
  const next = nextDrillAt(drill, plannedRuns(state, id), at, quiet);
  if (next !== undefined && next <= until) return { outcome: "scheduled" };
  return { outcome: "started", event: { ...envelope("drill-demand", `drill-demand:${copy}:${id}:${String(at)}${frameTag(state.steps.length)}`, at), drill: id, copy }, until };
}

/** The drills of a view: the snapshot of each drill for the system fold, and the next time when a drill changes. */
export interface DrillStep {
  readonly snapshots: readonly DrillSnapshot[];
  /** The next start of a drill, or the end of the time of the acknowledgment of a run that waits. It is after `at`. */
  readonly wakeAt?: Instant;
}

/**
 * This function gives the drills of the view at the time `at`. A drill with no next start has `noStart`, and the system
 * fold gives a failure for it. A run that waits for its acknowledgment changes at the end of its time.
 *
 * A drill whose last window ended with no run has `missed` (`missedDrillAt`). This is the case when the copy stopped
 * for the full window. The next pass after the restart gives the failure, and the next run ends it. A run on demand after
 * the missed start also ends it, because that run tests the path.
 */
export function drillStep(state: Pick<RuntimeState, "drills" | "demands" | "merge">, drills: readonly CopyDrill[], copy: string, at: Instant): DrillStep {
  const times: Instant[] = [];
  const snapshots = drills.map(({ drill, quiet }): DrillSnapshot => {
    const run = drillRunOf(state, copy, drill);
    const planned = plannedRuns(state, drill.id);
    const next = nextDrillAt(drill, planned, at, quiet);
    const due = missedDrillAt(drill, planned, at, quiet);
    const missed = due !== undefined && run !== undefined && run.at < due ? due : undefined;
    if (next !== undefined) times.push(next);
    if (run !== undefined && run.acked === undefined) times.push(run.at + drill.ackWithin);
    return { copy, drill, ...(run === undefined ? {} : { run }), ...(next === undefined ? { noStart: true } : {}), ...(missed === undefined ? {} : { missed }) };
  });
  const later = times.filter((time) => time > at);
  return later.length === 0 ? { snapshots } : { snapshots, wakeAt: Math.min(...later) };
}
