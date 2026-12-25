/**
 * This module holds the intake of the starts of a drill on demand. The procedure `alerts.drill.start` is on the listener of the
 * intake of the operator. Only the token of the operator gets it.
 *
 * - The input is the id of a drill of the configuration. The call starts one run of the drill at once.
 * - The run goes on the path of a run of the schedule: the same report, receipts, wait and verdict. The next start of the
 *   schedule does not move.
 * - A refusal has a reason. A start in the quiet window of the person or during a run is refused (`DrillDemandOutcome`).
 * - Each call has a span and a log record with the name of the procedure. It also goes into the histogram
 *   `rpc.server.call.duration`. The count of the histogram is the rate, and its attributes tell the outcome and the error.
 * - No signal holds a token, a person or a text of the input. A signal names a drill only when this copy starts that drill.
 */
import { Client, createProcedure, HttpTransport, pathToMethod, type AnyProcedure } from "@procedures/client";
import type { Instant } from "@mark1russell7/alerts";
import * as z from "zod";
import type { DrillDemand, DrillDemandOutcome } from "./drills.ts";
import { CALL_DURATION_METRIC, procedureSignals, type SignalSources } from "./procedure-signals.ts";
import { TELL_BASE_PATH, type TellCallOptions } from "./tell-intake.ts";

/** The path of the procedure that starts a run of a drill. */
export const DRILL_START_PATH: readonly string[] = Object.freeze(["alerts", "drill", "start"]);

/** The name of the procedure that starts a run of a drill, for the token rules of the host. It is also the event name of the log record. */
export const DRILL_START_KEY = "alerts.drill.start";

/** The histogram of the calls of the procedure, with the name of the semantic conventions of OpenTelemetry. */
export const DRILL_START_DURATION_METRIC: string = CALL_DURATION_METRIC;

/** The attribute of the span, the log record and the histogram with the outcome: a `DrillDemandOutcome`, or `invalid` for a bad input. */
export const DRILL_START_OUTCOME_ATTRIBUTE = "alerts.drill.outcome";

/** The attribute of the span and the log record with the id of the drill. A call with an unknown drill or a bad input has none. */
export const DRILL_ID_ATTRIBUTE = "alerts.drill.id";

/** The input of the procedure `alerts.drill.start`. */
export interface DrillStart {
  /** The id of a drill that this copy starts. */
  readonly drill: string;
}

/** The reason of a refusal. */
export type DrillStartRefusal = "invalid" | Exclude<DrillDemandOutcome, "started">;

/** The answer of the procedure: the start of the run and the end of its wait, or the reason of the refusal. */
export type DrillStartAnswer = { readonly ok: true; readonly at: Instant; readonly until: Instant } | { readonly ok: false; readonly reason: DrillStartRefusal; readonly message: string };

/** The text of each refusal. No text holds a drill, a token or a person. */
export const DRILL_START_REFUSALS: Readonly<Record<DrillStartRefusal, string>> = Object.freeze({
  invalid: "The input is not the id of one drill.",
  unknown: "This copy starts no drill with this id.",
  running: "A run of this drill still waits for its verdict. Start the drill after that verdict.",
  quiet: "The run reaches the quiet window of the person. Start the drill after that window.",
  scheduled: "The schedule starts this drill before the end of the wait of this run. Use the run of the schedule.",
});

/** The intake of the starts on demand. */
export interface DrillIntake {
  /** This function takes one call. It does not throw for a bad input. It throws when the write to the log fails. */
  start(input: unknown): DrillStartAnswer;
}

/** The options of `createDrillIntake`. */
export interface DrillIntakeOptions extends SignalSources {
  /** This function starts one run of a drill (`Runtime.startDrill`). */
  readonly start: (drill: string) => DrillDemand;
  /** This function gets the outcome of each call, for the log of the program. */
  readonly onOutcome?: (outcome: DrillDemandOutcome | "invalid") => void;
}

const drillStartSchema = z.strictObject({ drill: z.string().min(1).max(32) });

/** This function gives the intake of the starts on demand. */
export function createDrillIntake(options: DrillIntakeOptions): DrillIntake {
  const call = procedureSignals(DRILL_START_KEY, "A call to start a run of a drill failed.", options);
  return {
    start: (input) =>
      call<DrillStartAnswer>(() => {
        const parsed = drillStartSchema.safeParse(input);
        const demand = parsed.success ? options.start(parsed.data.drill) : undefined;
        const outcome = demand?.outcome ?? "invalid";
        const counted = { [DRILL_START_OUTCOME_ATTRIBUTE]: outcome };
        // An id that the configuration does not have is a text of the caller. Thus no signal holds it.
        const named = parsed.success && outcome !== "unknown" ? { [DRILL_ID_ATTRIBUTE]: parsed.data.drill } : {};
        options.onOutcome?.(outcome);
        if (demand?.outcome === "started") return [{ ok: true, at: demand.event.time, until: demand.until }, { severity: "INFO", body: "A call started one run of a drill.", counted, named }];
        const reason = outcome as DrillStartRefusal;
        return [{ ok: false, reason, message: DRILL_START_REFUSALS[reason] }, { severity: "WARN", body: `A call started no run of a drill. ${DRILL_START_REFUSALS[reason]}`, counted, named }];
      }),
  };
}

/** This function gives the procedure `alerts.drill.start` of an intake. */
export function drillProcedures(intake: DrillIntake): AnyProcedure[] {
  return [
    createProcedure()
      .path([...DRILL_START_PATH])
      .input(z.unknown())
      .output(z.unknown())
      .meta({ description: "Starts one run of a configured drill at once. The input is the id of the drill. The run has the quiet window, the wait and the verdict of a run of the schedule, and the next start of the schedule does not move.", effects: { reads: ["alerts.log"], writes: ["alerts.log"] } })
      .handler(async (input): Promise<unknown> => intake.start(input))
      .build(),
  ];
}

/**
 * This function gives the call of the procedure `alerts.drill.start` over HTTP. The token is the token of the operator: the text
 * of the file `tell.token`. The URL is `POST /tell/alerts.drill/start` on the port of the intake.
 */
export function drillStartCall(options: TellCallOptions): (start: DrillStart, signal?: AbortSignal) => Promise<DrillStartAnswer> {
  const transport = new HttpTransport({
    baseUrl: `http://127.0.0.1:${String(options.port)}${TELL_BASE_PATH}`,
    defaultHeaders: { Authorization: `Bearer ${options.token}` },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const client = new Client(transport);
  const method = pathToMethod([...DRILL_START_PATH]);
  return (start, signal) => client.call<DrillStart, DrillStartAnswer>(method, start, signal === undefined ? {} : { signal });
}
