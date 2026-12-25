/**
 * This module holds the procedure `alerts.drill.runs`, which gives the ledger of the drills (`drill-ledger.ts`). It is on the
 * listener of the intake of the operator, and only the token of the operator gets it. It only reads. The answer holds no
 * person, no address and no key of a message.
 *
 * The start of a runtime loads this module. The calculation of the ledger is in another module, which loads at the first call.
 */
import { Client, createProcedure, HttpTransport, pathToMethod, type AnyProcedure } from "@procedures/client";
import type { Instant } from "@mark1russell7/alerts";
import * as z from "zod";
import type { DrillLedger } from "./drill-ledger.ts";
import { asyncProcedureSignals, type CallSignals, type SignalSources } from "./procedure-signals.ts";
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
  /** This function takes one call. A bad input gives an answer. The promise rejects when the ledger does not load or the read of the log fails. */
  runs(input: unknown): Promise<DrillRunsAnswer>;
}

/** The options of `createDrillLedger`. */
export interface DrillLedgerOptions extends SignalSources {
  /** This function loads the module of the ledger and gives the ledger of one window. */
  readonly read: (from: Instant, to: Instant) => Promise<DrillLedger>;
  /** The clock of the end of the window. */
  readonly now: () => Instant;
}

const runsSchema = z.strictObject({ days: z.int().min(1).max(DRILL_LEDGER_MAX_DAYS).default(DRILL_LEDGER_DAYS) });

/** This function gives the reader of the ledger. Each call has a span, a log record and an entry of the histogram of the calls. */
export function createDrillLedger(options: DrillLedgerOptions): DrillLedgerReader {
  const call = asyncProcedureSignals(DRILL_RUNS_KEY, "A call to read the runs of the drills failed.", options);
  return {
    runs: (input) =>
      call(async (): Promise<readonly [DrillRunsAnswer, CallSignals]> => {
        // A call with no input reads the default window.
        const parsed = runsSchema.safeParse(input ?? {});
        if (!parsed.success) return [{ ok: false, reason: "invalid", message: DRILL_RUNS_REFUSAL }, { severity: "WARN", body: `A call read no run of a drill. ${DRILL_RUNS_REFUSAL}`, counted: { [DRILL_RUNS_OUTCOME_ATTRIBUTE]: "invalid" } }];
        const to = options.now();
        const ledger = await options.read(to - parsed.data.days * DAY, to);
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
