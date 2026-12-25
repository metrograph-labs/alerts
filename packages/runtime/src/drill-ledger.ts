/**
 * This module holds the ledger of the drills: each run of the last days with its first send, its acknowledgment and its
 * verdict. The state of the runtime keeps only the last run of each drill. The event log keeps each run, thus the ledger
 * comes from the log.
 *
 * The procedure `alerts.drill.runs` gives the ledger. It is on the listener of the intake of the operator, and only the
 * token of the operator gets it. It only reads.
 *
 * - The read has its own connection to the log, to read only. Each statement uses the index of the types, thus a long log
 *   with few drills gives a short read.
 * - The runs are the runs of this copy, for the drills of the configuration. Each other copy has its own ledger.
 * - A path passes when it has a run with the verdict `passed`. A run with no acknowledgment in its wait has the verdict
 *   `failed` with a reason. Thus no run ends with no answer and no reason.
 * - The answer holds no person, no address and no key of a message. The signals hold only counts.
 */
import { Client, createProcedure, HttpTransport, pathToMethod, type AnyProcedure } from "@procedures/client";
import { DRILL_KIND, drillVerdict, type Acknowledgment, type ChannelId, type Delivery, type DrillConfig, type DrillRun, type DrillVerdict, type Duration, type Instant } from "@mark1russell7/alerts";
import { openDatabase, type SqlTrace } from "@mark1russell7/sqlite";
import { sqliteTrace } from "@mark1russell7/sqlite/otel";
import * as z from "zod";
import { pathAcknowledgment, type RunReport } from "./drills.ts";
import { parseEvent, type RuntimeEvent } from "./events.ts";
import { procedureSignals, type CallSignals, type SignalSources } from "./procedure-signals.ts";
import { TELL_BASE_PATH, type TellCallOptions } from "./tell-intake.ts";

/** The path of the procedure that gives the ledger of the drills. */
export const DRILL_RUNS_PATH: readonly string[] = Object.freeze(["alerts", "drill", "runs"]);

/** The name of the procedure that gives the ledger, for the token rules of the host. It is also the event name of the log record. */
export const DRILL_RUNS_KEY = "alerts.drill.runs";

/** The attribute of the span, the log record and the histogram with the outcome: `read`, or `invalid` for a bad input. */
export const DRILL_RUNS_OUTCOME_ATTRIBUTE = "alerts.drill.runs.outcome";

/** The start of the attributes of the span and the log record with the count of the runs of each verdict. */
export const DRILL_RUNS_COUNT_PREFIX = "alerts.drill.runs.";

/** The days of a ledger with no `days` in the call. */
export const DRILL_LEDGER_DAYS = 30;

/** The most days of a ledger. */
export const DRILL_LEDGER_MAX_DAYS = 90;

const DAY = 86_400_000;

// The next pass after a start writes the report of the run. A run with no report in this count of system events sent nothing.
// The search also stops at the next start of the drill, because the reports after it are of another run.
const REPORT_LOOKAHEAD = 200;

/** One run of a drill in the ledger. Each time is the time of its event in the log of this copy. */
export interface DrillLedgerRun {
  /** The id of the drill. */
  readonly drill: string;
  /** The channel of the path that the run tests. */
  readonly channel: ChannelId;
  /** The start of the run came from the schedule or from a call of the operator. */
  readonly start: "schedule" | "demand";
  /** The start of the run. */
  readonly at: Instant;
  /** The time of the first send of the run that the channel of the path accepted. */
  readonly sent?: Instant;
  /** The time of the first acknowledgment on the path. */
  readonly acked?: Instant;
  /** The way of that acknowledgment: the channel, or `link` for the link of its message. */
  readonly via?: Acknowledgment["via"];
  /** The time from the first send to the acknowledgment. */
  readonly answered?: Duration;
  readonly verdict: DrillVerdict["state"];
  /** The reason of a failure. `no-send`: the channel of the path accepted no message of the run. */
  readonly why?: "no-send" | "no-ack" | "late-ack";
}

/** The counts of one drill in the ledger. A drill tests one path. */
export interface DrillLedgerPath {
  readonly drill: string;
  readonly channel: ChannelId;
  readonly passed: number;
  readonly failed: number;
  readonly pending: number;
  /** The start of the last run that passed. */
  readonly lastPassed?: Instant;
}

/** The ledger of the drills of one copy in one window. */
export interface DrillLedger {
  readonly copy: string;
  readonly from: Instant;
  readonly to: Instant;
  /** One entry for each drill of the copy, in the order of the configuration, also for a drill with no run. */
  readonly paths: readonly DrillLedgerPath[];
  /** The runs, the last run first. */
  readonly runs: readonly DrillLedgerRun[];
}

/** One start of a run with its facts: the reports of the run, the sends and the acknowledgments after the start. */
interface RunFacts {
  readonly start: DrillLedgerRun["start"];
  readonly at: Instant;
  readonly reports: readonly RunReport[];
}

/** The facts of the log for a ledger. */
export interface DrillFacts {
  /** The starts of each drill, by its id, in the order of the log. */
  readonly starts: ReadonlyMap<string, readonly RunFacts[]>;
  readonly deliveries: readonly Delivery[];
  readonly acks: readonly Acknowledgment[];
}

/** The input of `drillLedger`. */
export interface DrillLedgerInput {
  readonly drills: readonly DrillConfig[];
  readonly copy: string;
  readonly from: Instant;
  readonly to: Instant;
  /**
   * This function gives the last run of a drill in the state of the runtime (`drillRunOf`). The state also has the
   * acknowledgments that another copy took. Thus the last run of the ledger has the verdict that the runtime tells.
   */
  readonly last?: (drill: DrillConfig) => DrillRun | undefined;
}

/** This function gives the ledger of the facts of a log. It reads no clock. */
export function drillLedger(facts: DrillFacts, input: DrillLedgerInput): DrillLedger {
  const { drills, copy, from, to } = input;
  const runs = drills.flatMap((drill) => (facts.starts.get(drill.id) ?? []).filter(({ at }) => at >= from && at <= to).map((run) => ledgerRun(drill, run, facts, to, input.last?.(drill))));
  const paths = drills.map((drill): DrillLedgerPath => {
    const own = runs.filter((run) => run.drill === drill.id);
    const count = (verdict: DrillLedgerRun["verdict"]): number => own.filter((run) => run.verdict === verdict).length;
    const passed = own.filter((run) => run.verdict === "passed").map((run) => run.at);
    return { drill: drill.id, channel: drill.path.channel, passed: count("passed"), failed: count("failed"), pending: count("pending"), ...(passed.length === 0 ? {} : { lastPassed: Math.max(...passed) }) };
  });
  return { copy, from, to, paths, runs: runs.toSorted((a, b) => b.at - a.at || (a.drill < b.drill ? -1 : 1)) };
}

// One run of the ledger. The verdict is the verdict of the runtime (`drillVerdict`) at the end of the window.
function ledgerRun(drill: DrillConfig, run: RunFacts, facts: DrillFacts, to: Instant, last: DrillRun | undefined): DrillLedgerRun {
  const { channel } = drill.path;
  const reports = new Set(run.reports.map((report) => report.id));
  const sends = facts.deliveries.filter((delivery) => delivery.channel === channel && delivery.person === drill.person && reports.has(delivery.incident) && delivery.at <= to);
  const sent = sends.length === 0 ? undefined : Math.min(...sends.map((delivery) => delivery.at));
  const ack = pathAcknowledgment(drill, run.at, { reports, deliveries: facts.deliveries, acks: facts.acks.filter((item) => item.at <= to) });
  const acked = ack?.at ?? (last?.at === run.at && last.acked !== undefined && last.acked <= to ? last.acked : undefined);
  const verdict = drillVerdict(drill, { drill: drill.id, at: run.at, ...(acked === undefined ? {} : { acked }) }, to);
  return {
    drill: drill.id,
    channel,
    start: run.start,
    at: run.at,
    ...(sent === undefined ? {} : { sent }),
    ...(acked === undefined ? {} : { acked }),
    ...(ack === undefined ? {} : { via: ack.via }),
    ...(acked === undefined || sent === undefined ? {} : { answered: Math.max(0, acked - sent) }),
    verdict: verdict.state,
    ...(verdict.state !== "failed" ? {} : { why: verdict.why === "no-ack" && sent === undefined ? "no-send" : verdict.why }),
  };
}

/**
 * This function reads the facts of a ledger from the file of a log. It opens the file to read only, and it closes the file.
 * It reads the starts first. With no start in the window, it reads nothing else.
 */
export function readDrillFacts(path: string, input: Pick<DrillLedgerInput, "copy" | "from" | "to">, sql: SqlTrace = sqliteTrace({ namespace: "log" })): DrillFacts {
  const db = openDatabase(path, { readOnly: true, trace: sql });
  try {
    const events = (rows: Iterable<Record<string, unknown>>): RuntimeEvent[] => Array.from(rows, (row) => parseEvent(JSON.parse(String(row["body"]))));
    const found = db
      .prepare("SELECT seq, body FROM events WHERE type IN ('drill', 'drill-demand') ORDER BY seq")
      .all()
      .flatMap((row) => {
        const event = parseEvent(JSON.parse(String(row["body"])));
        return (event.type === "drill" || event.type === "drill-demand") && event.copy === input.copy && event.time >= input.from && event.time <= input.to ? [{ seq: Number(row["seq"]), event }] : [];
      });
    const first = found[0];
    if (first === undefined) return { starts: new Map(), deliveries: [], acks: [] };
    const system = db.prepare(`SELECT body FROM events WHERE type = 'system' AND seq > ? AND seq < ? ORDER BY seq LIMIT ${String(REPORT_LOOKAHEAD)}`);
    const starts = new Map<string, RunFacts[]>();
    for (const [index, { seq, event }] of found.entries()) {
      const next = found.slice(index + 1).find((later) => later.event.drill === event.drill)?.seq ?? Number.MAX_SAFE_INTEGER;
      const reports = runReports(system.iterate(seq, next), input.copy, event.drill, event.time);
      const run: RunFacts = { start: event.type === "drill" ? "schedule" : "demand", at: event.time, reports };
      starts.set(event.drill, [...(starts.get(event.drill) ?? []), run]);
    }
    const after = db.prepare("SELECT body FROM events WHERE type = ? AND seq > ? ORDER BY seq");
    return {
      starts,
      deliveries: events(after.iterate("delivery", first.seq)).flatMap((event) => (event.type === "delivery" ? [event.delivery] : [])),
      acks: events(after.iterate("acknowledgment", first.seq)).flatMap((event) => (event.type === "acknowledgment" ? [event.acknowledgment] : [])),
    };
  } finally {
    db.close();
  }
}

// The report of a run: the first run report of the drill and the copy after the start. The read stops at that report.
function runReports(rows: Iterable<Record<string, unknown>>, copy: string, drill: string, at: Instant): RunReport[] {
  for (const row of rows) {
    const event = parseEvent(JSON.parse(String(row["body"])));
    if (event.type !== "system") continue;
    const own = event.reports.filter((report) => report.kind.code === `${DRILL_KIND}.run` && report.parameters["drill"]?.[0] === drill && report.parameters["copy"]?.[0] === copy && report.onset !== undefined && report.onset >= at);
    if (own.length > 0) return own;
  }
  return [];
}

/** The input of the procedure `alerts.drill.runs`. */
export interface DrillRunsQuery {
  /** The days of the window before the call, from 1 to `DRILL_LEDGER_MAX_DAYS`. The default is `DRILL_LEDGER_DAYS`. */
  readonly days?: number;
}

/** The answer of the procedure: the ledger, or the reason of the refusal. */
export type DrillRunsAnswer = ({ readonly ok: true } & DrillLedger) | { readonly ok: false; readonly reason: "invalid"; readonly message: string };

/** The text of the refusal of a bad input. */
export const DRILL_RUNS_REFUSAL: string = `The input is not a count of days from 1 to ${String(DRILL_LEDGER_MAX_DAYS)}.`;

/** The reader of the ledger. */
export interface DrillLedgerReader {
  /** This function takes one call. It does not throw for a bad input. It throws when the read of the log fails. */
  runs(input: unknown): DrillRunsAnswer;
}

/** The options of `createDrillLedger`. */
export interface DrillLedgerOptions extends SignalSources {
  /** This function gives the ledger of one window. */
  readonly read: (from: Instant, to: Instant) => DrillLedger;
  /** The clock of the end of the window. */
  readonly now: () => Instant;
}

const runsSchema = z.strictObject({ days: z.int().min(1).max(DRILL_LEDGER_MAX_DAYS).default(DRILL_LEDGER_DAYS) });

/** This function gives the reader of the ledger. Each call has a span, a log record and an entry of the histogram of the calls. */
export function createDrillLedger(options: DrillLedgerOptions): DrillLedgerReader {
  const call = procedureSignals(DRILL_RUNS_KEY, "A call to read the runs of the drills failed.", options);
  return {
    runs: (input) =>
      call((): readonly [DrillRunsAnswer, CallSignals] => {
        // A call with no input reads the default window.
        const parsed = runsSchema.safeParse(input ?? {});
        if (!parsed.success) return [{ ok: false, reason: "invalid", message: DRILL_RUNS_REFUSAL }, { severity: "WARN", body: `A call read no run of a drill. ${DRILL_RUNS_REFUSAL}`, counted: { [DRILL_RUNS_OUTCOME_ATTRIBUTE]: "invalid" } }];
        const to = options.now();
        const ledger = options.read(to - parsed.data.days * DAY, to);
        const count = (verdict: "passed" | "failed" | "pending"): number => ledger.paths.reduce((sum, path) => sum + path[verdict], 0);
        const named = Object.fromEntries((["passed", "failed", "pending"] as const).map((verdict) => [`${DRILL_RUNS_COUNT_PREFIX}${verdict}`, count(verdict)]));
        return [{ ok: true, ...ledger }, { severity: "INFO", body: "A call read the runs of the drills.", counted: { [DRILL_RUNS_OUTCOME_ATTRIBUTE]: "read" }, named }];
      }),
  };
}

/** This function gives the procedure `alerts.drill.runs` of a reader. */
export function drillLedgerProcedures(reader: DrillLedgerReader): AnyProcedure[] {
  return [
    createProcedure()
      .path([...DRILL_RUNS_PATH])
      .input(z.unknown())
      .output(z.unknown())
      .meta({ description: "Gives each run of the configured drills of this copy in the last days: its first send, its acknowledgment, the time between them, and its verdict with the reason of a failure. The input can have the count of days. The default is 30.", effects: { reads: ["alerts.log"], writes: [] } })
      .handler(async (input): Promise<unknown> => reader.runs(input))
      .build(),
  ];
}

/**
 * This function gives the call of the procedure `alerts.drill.runs` over HTTP. The token is the token of the operator: the text
 * of the file `tell.token`. The URL is `POST /tell/alerts.drill/runs` on the port of the intake.
 */
export function drillRunsCall(options: TellCallOptions): (query?: DrillRunsQuery, signal?: AbortSignal) => Promise<DrillRunsAnswer> {
  const transport = new HttpTransport({
    baseUrl: `http://127.0.0.1:${String(options.port)}${TELL_BASE_PATH}`,
    defaultHeaders: { Authorization: `Bearer ${options.token}` },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const client = new Client(transport);
  const method = pathToMethod([...DRILL_RUNS_PATH]);
  return (query = {}, signal) => client.call<DrillRunsQuery, DrillRunsAnswer>(method, query, signal === undefined ? {} : { signal });
}
