/**
 * This module holds the ledger of the gaps: each down span of the outside checks of this copy in the last days, with its
 * causes. The up time tells how long a check was down. The ledger tells why, from the own records of the copy.
 *
 * The outside check goes down when the copy sends no success ping. These facts of the event log stop the pings:
 *
 * - `stopped`: the runtime did not run, or it waited after a start. A start (`started`) ends the time without a run. The
 *   gap of the fetch rounds before it (`dark`) gives the begin of that time. After a start, the pings wait (`settle`).
 * - `asleep`: the host slept. The wall clock made a forward step longer than the poll period (`hostSleeps`).
 * - `blocked`: the event loop was blocked for longer than the poll period (`hostSleeps`).
 * - `stalled`: the copy started no fetch round, with no start, no sleep and no block in that time.
 * - `offline`: the fetches of the copy failed one after the other. Then the network of the copy did not operate.
 * - `refused`: a channel refused a send. The heartbeat sends no success ping until the next try of the send, or until the
 *   channel accepts a later send.
 *
 * Each cause has the time of the gap that its facts cover. A gap has the cause with the longest time. When all the facts
 * cover less than `EXPLAINED_SHARE` of the gap, its cause is `unknown`. Thus a short fact does not explain a long gap.
 *
 * The facts are facts of this copy only. The shared check goes down when each copy sends no ping. Thus the ledger of each
 * copy gives the part of that copy in the same gap.
 *
 * The procedure `alerts.uptime.gaps` gives the ledger (`gap-ledger-call.ts`). The first call loads this module and the range
 * sets. Thus the start of a runtime imports only the types of this module, and `start-graph.test.ts` checks that.
 */
import { hostSleeps, type ChannelId, type ClockStep, type DarkCause, type Duration, type Instant, type LoopBlock } from "@mark1russell7/alerts";
import { intersectRanges, normalizeRanges, rangeLength, subtractRanges, type IntegerRange, type RangeSet } from "@mark1russell7/collections";
import { openDatabase, type SqlTrace } from "@mark1russell7/sqlite";
import { sqliteTrace } from "@mark1russell7/sqlite/otel";
import { parseEvent, REFUSAL_FAULTS, type RuntimeEvent } from "./events.ts";
import { downSpanList, type Flip } from "./joint.ts";

/** The most gaps of one check in a ledger. The last gaps stay, and `older` counts the others. Thus one read has a bound. */
export const GAP_LEDGER_MAX = 100;

/** The part of a gap that the facts must cover. Below it, the cause of the gap is `unknown`. */
export const EXPLAINED_SHARE = 0.5;

const DAY = 86_400_000;

// The read of the fetches of one gap: it takes this count of samples with this count of fetches. A gap of a day has
// many thousand fetches, and each one is a long text. Thus the read of a gap has a bound.
const FETCH_SAMPLES = 12;
const FETCH_RUN = 6;

/** The causes of a gap, in the order of the ledger for causes with equal times. */
export const GAP_CAUSES = ["stopped", "asleep", "blocked", "stalled", "offline", "refused"] as const;

/** A cause of a gap. */
export type GapCause = (typeof GAP_CAUSES)[number];

/** One cause of a gap, and the time of the gap that its facts cover. Two causes can cover the same time. */
export interface GapCover {
  readonly cause: GapCause;
  readonly covers: Duration;
}

/** One gap: a down span of a check in the window. */
export interface Gap {
  readonly check: string;
  /** The start of the gap: the last ping before the check went down, or the start of the window. */
  readonly start: Instant;
  /** The end of the gap: the time when the check went up, or the end of the window. */
  readonly end: Instant;
  /** The value `true` tells that the check was down at the end of the window. */
  readonly open: boolean;
  /** The cause with the longest time, or `unknown`. */
  readonly cause: GapCause | "unknown";
  /** The time of the gap that the facts of all the causes cover. */
  readonly explained: Duration;
  /** Each cause with facts in the gap, the longest time first. */
  readonly causes: readonly GapCover[];
}

/** The sums of one check in the ledger. */
export interface GapCheck {
  readonly check: string;
  /** The down time of the check in the window. */
  readonly down: Duration;
  /** The share of the window with the check up, from 0 to 1. A time before the first flip of the log counts as up. */
  readonly share: number;
  /** The down time of the gaps of each cause, the longest time first. Their sum is the down time of the gaps of the ledger. */
  readonly byCause: readonly { readonly cause: GapCause | "unknown"; readonly gaps: number; readonly down: Duration }[];
  /** The count of the gaps before the first gap of the ledger. It is above 0 only with more than `GAP_LEDGER_MAX` gaps. */
  readonly older: number;
}

/** The ledger of the gaps of one copy in one window. */
export interface GapLedger {
  readonly copy: string;
  readonly from: Instant;
  readonly to: Instant;
  /** One entry for each check, also for a check with no gap. */
  readonly checks: readonly GapCheck[];
  /** The gaps, the last gap first. */
  readonly gaps: readonly Gap[];
}

/** One outside check of the copy. */
export interface LedgerCheck {
  /** The name of the check in the `flip` events: `joint`, or the id of the copy. */
  readonly check: string;
  /** The longest time after a start in which the copy holds its success pings: `LOUD_STEADY` or `END_GROUP`. */
  readonly settle: Duration;
  /** The channels whose refusals do not stop the pings of this check (`machineChannels`). The default is none. */
  readonly ignores?: readonly ChannelId[];
}

/** The input of a ledger. */
export interface GapLedgerInput {
  readonly copy: string;
  readonly checks: readonly LedgerCheck[];
  readonly from: Instant;
  readonly to: Instant;
  /** The poll period of the copy (`pollPeriod`). A step or a block longer than it stops the pings. */
  readonly period: Duration;
}

/** The facts of the log for a ledger. */
export interface GapFacts {
  readonly flips: readonly (Flip & { readonly check: string })[];
  /** The starts of the runtime. */
  readonly starts: readonly Instant[];
  /** The times with no fetch round of this copy. */
  readonly dark: readonly IntegerRange[];
  readonly steps: readonly ClockStep[];
  readonly blocks: readonly LoopBlock[];
  /** The refusals that make the heartbeat fail. Each one ends at the next try of the send, or at the next delivery on its channel. */
  readonly refusals: readonly (IntegerRange & { readonly channel: ChannelId })[];
  /** This function gives the times between `start` and `end` in which each fetch failed. The ledger calls it only for a gap that the other facts do not explain. */
  readonly failed: (start: Instant, end: Instant) => RangeSet;
}

/** This function gives the ledger of the facts of a log. It reads no clock. */
export function gapLedger(facts: GapFacts, input: GapLedgerInput): GapLedger {
  const { copy, from, to, period } = input;
  const slept = hostSleeps(facts.steps, facts.blocks, period);
  const sleeps = (cause: DarkCause): RangeSet => normalizeRanges(slept.filter((span) => span.causes.includes(cause)).map((span) => ({ start: span.at, end: span.at + span.size })));
  const asleep = sleeps("step");
  const blocked = sleeps("block");
  const dark = normalizeRanges(facts.dark);
  const ledgers = input.checks.map((check): { readonly check: GapCheck; readonly gaps: readonly Gap[] } => {
    const stopped = normalizeRanges(facts.starts.map((at) => ({ start: dark.find((span) => span.start <= at && at <= span.end)?.start ?? at, end: at + check.settle })));
    const known: readonly (readonly [GapCause, RangeSet])[] = [
      ["stopped", stopped],
      ["asleep", asleep],
      ["blocked", blocked],
      // A dark time with a start, a sleep or a block has its cause.
      ["stalled", dark.filter((span) => [stopped, asleep, blocked].every((ranges) => intersectRanges([span], ranges).length === 0))],
      ["refused", normalizeRanges(facts.refusals.filter((refusal) => check.ignores?.includes(refusal.channel) !== true).map(({ start, end }) => ({ start, end })))],
    ];
    const spans = spansOf(facts.flips.filter((flip) => flip.check === check.check), from, to);
    const kept = spans.slice(-GAP_LEDGER_MAX);
    const gaps = kept.map((span) => gapOf(check.check, span, to, known, facts.failed));
    const down = rangeLength(spans);
    const causes = [...GAP_CAUSES, "unknown" as const].flatMap((cause) => {
      const own = gaps.filter((gap) => gap.cause === cause);
      return own.length === 0 ? [] : [{ cause, gaps: own.length, down: own.reduce((sum, gap) => sum + gap.end - gap.start, 0) }];
    });
    return { check: { check: check.check, down, share: 1 - down / (to - from), byCause: causes.toSorted((a, b) => b.down - a.down), older: spans.length - kept.length }, gaps };
  });
  return { copy, from, to, checks: ledgers.map((ledger) => ledger.check), gaps: ledgers.flatMap((ledger) => ledger.gaps).toSorted((a, b) => b.start - a.start || (a.check < b.check ? -1 : 1)) };
}

// The down spans of a check in the window, from its flips. A down flip of the log has the start of its span. The rules of
// `downSpanList` give the others: the state at the start of the window, a repeat of a state and an open span.
function spansOf(flips: readonly Flip[], from: Instant, to: Instant): RangeSet {
  const moved = flips.map(({ at, up, spanStart }): Flip => ({ at: up ? at : (spanStart ?? at), up }));
  return normalizeRanges(downSpanList({ flips: moved, status: "up", lag: 0, at: to, window: to - from }));
}

function gapOf(check: string, span: IntegerRange, to: Instant, known: readonly (readonly [GapCause, RangeSet])[], failed: GapFacts["failed"]): Gap {
  const size = span.end - span.start;
  const inGap = known.map(([cause, ranges]) => [cause, intersectRanges([span], ranges)] as const);
  const enough = (ranges: RangeSet): boolean => rangeLength(ranges) >= EXPLAINED_SHARE * size;
  let all = normalizeRanges(inGap.flatMap(([, ranges]) => ranges));
  if (!enough(all)) {
    // A copy with no fetch in a time has no failed fetch in it. Thus the other facts keep their time.
    const offline = subtractRanges(intersectRanges([span], failed(span.start, span.end)), all);
    inGap.push(["offline", offline]);
    all = normalizeRanges([...all, ...offline]);
  }
  const causes = inGap
    .flatMap(([cause, ranges]): readonly GapCover[] => (ranges.length === 0 ? [] : [{ cause, covers: rangeLength(ranges) }]))
    .toSorted((a, b) => b.covers - a.covers || GAP_CAUSES.indexOf(a.cause) - GAP_CAUSES.indexOf(b.cause));
  return { check, start: span.start, end: span.end, open: span.end === to, cause: enough(all) ? (causes[0]?.cause ?? "unknown") : "unknown", explained: rangeLength(all), causes };
}

/**
 * This function reads the ledger from the file of a log. It opens the file to read only, and it closes the file. Each
 * statement uses the index of the types. The bodies of the fetch events are long, thus it reads only samples of them.
 */
export function readGapLedger(path: string, input: GapLedgerInput, sql: SqlTrace = sqliteTrace({ namespace: "log" })): GapLedger {
  const db = openDatabase(path, { readOnly: true, trace: sql });
  try {
    const own = db.prepare("SELECT body FROM events WHERE type = ? AND at >= ? ORDER BY seq");
    const since = (type: RuntimeEvent["type"], from: Instant): RuntimeEvent[] => Array.from(own.iterate(type, new Date(from).toISOString()), (row) => parseEvent(JSON.parse(String(row["body"]))));
    // A flip before the window gives the state at its start, and a start before the window can hold the pings in it.
    const before = input.from - Math.max(0, ...input.checks.map((check) => check.settle));
    const refusals = refusalSpans(db, new Date(before - DAY).toISOString());
    return gapLedger(
      {
        flips: since("flip", 0).flatMap((event) => (event.type === "flip" ? [{ check: event.check, at: event.flipAt, up: event.up, ...(event.spanStart === undefined ? {} : { spanStart: event.spanStart }) }] : [])),
        starts: since("started", before).map((event) => event.time),
        dark: since("dark", before).flatMap((event) => (event.type === "dark" && event.from < event.time ? [{ start: event.from, end: event.time }] : [])),
        steps: since("clock", before).flatMap((event) => (event.type === "clock" ? [{ at: event.time, size: event.size }] : [])),
        blocks: since("loop", before - DAY).flatMap((event) => (event.type === "loop" && event.size > input.period ? [{ at: event.time, size: event.size }] : [])),
        refusals,
        failed: failedFetches(db),
      },
      input,
    );
  } finally {
    db.close();
  }
}

// The spans in which a refusal stops the pings. A delivery on the channel after the refusal ends the span, as in `heldOf` of the
// heartbeat. The order of the log decides, because the step writes the refusals of a pass after its deliveries.
function refusalSpans(db: ReturnType<typeof openDatabase>, since: string): GapFacts["refusals"] {
  const spans: { readonly channel: ChannelId; readonly start: Instant; end: Instant }[] = [];
  const open = new Map<ChannelId, (typeof spans)[number][]>();
  for (const row of db.prepare("SELECT body FROM events WHERE type IN ('refused', 'delivery') AND at >= ? ORDER BY seq").iterate(since)) {
    const event = parseEvent(JSON.parse(String(row["body"])));
    if (event.type === "refused" && REFUSAL_FAULTS[event.kind] && event.retryAt > event.time) {
      const span = { channel: event.channel, start: event.time, end: event.retryAt };
      spans.push(span);
      open.set(event.channel, [...(open.get(event.channel) ?? []), span]);
    } else if (event.type === "delivery") {
      for (const span of open.get(event.delivery.channel) ?? []) span.end = Math.max(span.start, Math.min(span.end, event.time));
      open.delete(event.delivery.channel);
    }
  }
  return spans.filter((span) => span.end > span.start);
}

// The times in which the fetches of this copy failed one after the other, from samples of its fetch events. The type
// `import` holds the fetches of another copy, thus the type `fetch` has only the own fetches.
function failedFetches(db: ReturnType<typeof openDatabase>): GapFacts["failed"] {
  // Two selects, because one select with both functions scans each fetch of the index.
  const bounds = db.prepare("SELECT (SELECT min(seq) FROM events WHERE type = 'fetch') AS low, (SELECT max(seq) FROM events WHERE type = 'fetch') AS high");
  const next = db.prepare("SELECT seq, at FROM events WHERE type = 'fetch' AND seq >= ? ORDER BY seq LIMIT 1");
  const run = db.prepare(`SELECT at, json_extract(body, '$.record.failure') IS NOT NULL AS failed FROM events WHERE type = 'fetch' AND seq >= ? AND seq < ? ORDER BY seq LIMIT ${String(FETCH_RUN)}`);
  // The first position of a fetch event at the time `at` or later. The times of the events go up with their positions.
  const positionOf = (at: Instant, first: number, last: number): number => {
    let low = first;
    let high = last + 1;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const row = next.get(middle);
      if (row === undefined || Date.parse(String(row["at"])) >= at) high = middle;
      else low = Number(row["seq"]) + 1;
    }
    return low;
  };
  return (start, end) => {
    const row = bounds.get();
    if (row === undefined || row["low"] === null) return [];
    const [low, high] = [Number(row["low"]), Number(row["high"])];
    const first = positionOf(start, low, high);
    const last = positionOf(end, first, high);
    const samples = Math.min(FETCH_SAMPLES, Math.ceil((last - first) / FETCH_RUN));
    const found = Array.from({ length: samples }, (_, index) => {
      const rows = run.all(first + Math.floor((index * (last - first)) / samples), last);
      return { at: rows.length === 0 ? undefined : Date.parse(String(rows[0]!["at"])), failed: rows.length > 1 && rows.every((entry) => Number(entry["failed"]) === 1) };
    }).filter((sample): sample is { at: number; failed: boolean } => sample.at !== undefined);
    // A failed sample counts up to the next sample.
    return normalizeRanges(found.flatMap((sample, index) => (sample.failed ? [{ start: sample.at, end: found[index + 1]?.at ?? end }] : [])).filter((range) => range.start <= range.end));
  };
}
