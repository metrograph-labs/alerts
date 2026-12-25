/**
 * This module holds the procedure `alerts.uptime.gaps`, which gives the ledger of the gaps (`gap-ledger.ts`). It is on the
 * listener of the intake of the operator, and only the token of the operator gets it. It only reads. The answer holds no
 * person, no address and no key of a message.
 *
 * The start of a runtime loads this module. The calculation of the ledger is in another module, which loads at the first call.
 * Thus a copy that nobody asks for its ledger holds no code of it in memory.
 */
import { Client, createProcedure, HttpTransport, pathToMethod, type AnyProcedure } from "@procedures/client";
import type { Instant } from "@mark1russell7/alerts";
import * as z from "zod";
import type { GapLedger } from "./gap-ledger.ts";
import { asyncProcedureSignals, type CallSignals, type SignalSources } from "./procedure-signals.ts";
import { TELL_BASE_PATH, type TellCallOptions } from "./tell-intake.ts";

/** The path of the procedure that gives the ledger of the gaps. */
export const UPTIME_GAPS_PATH: readonly string[] = Object.freeze(["alerts", "uptime", "gaps"]);

/** The name of the procedure that gives the ledger, for the token rules of the host. It is also the event name of the log record. */
export const UPTIME_GAPS_KEY = "alerts.uptime.gaps";

/** The attribute of the span, the log record and the histogram with the outcome: `read`, or `invalid` for a bad input. */
export const UPTIME_GAPS_OUTCOME_ATTRIBUTE = "alerts.uptime.gaps.outcome";

/** The attribute of the span and the log record with the count of the gaps of the ledger. */
export const UPTIME_GAPS_COUNT_ATTRIBUTE = "alerts.uptime.gaps.count";

/** The attribute of the span and the log record with the count of the gaps of the ledger that have the cause `unknown`. */
export const UPTIME_GAPS_UNKNOWN_ATTRIBUTE = "alerts.uptime.gaps.unknown";

/** The days of a ledger with no `days` in the call. */
export const GAP_LEDGER_DAYS = 30;

/** The most days of a ledger. */
export const GAP_LEDGER_MAX_DAYS = 90;

const DAY = 86_400_000;

/** The input of the procedure `alerts.uptime.gaps`. */
export interface UptimeGapsQuery {
  /** The days of the window before the call, from 1 to `GAP_LEDGER_MAX_DAYS`. The default is `GAP_LEDGER_DAYS`. */
  readonly days?: number;
}

/** The answer of the procedure: the ledger, or the reason of the refusal. */
export type UptimeGapsAnswer = ({ readonly ok: true } & GapLedger) | { readonly ok: false; readonly reason: "invalid"; readonly message: string };

/** The text of the refusal of a bad input. */
export const UPTIME_GAPS_REFUSAL: string = `The input is not a count of days from 1 to ${String(GAP_LEDGER_MAX_DAYS)}.`;

/** The reader of the ledger. */
export interface GapLedgerReader {
  /** This function takes one call. A bad input gives an answer. The promise rejects when the ledger does not load or the read of the log fails. */
  gaps(input: unknown): Promise<UptimeGapsAnswer>;
}

/** The options of `createGapLedger`. */
export interface GapLedgerOptions extends SignalSources {
  /** This function loads the module of the ledger and gives the ledger of one window. */
  readonly read: (from: Instant, to: Instant) => Promise<GapLedger>;
  /** The clock of the end of the window. */
  readonly now: () => Instant;
}

const gapsSchema = z.strictObject({ days: z.int().min(1).max(GAP_LEDGER_MAX_DAYS).default(GAP_LEDGER_DAYS) });

/** This function gives the reader of the ledger. Each call has a span, a log record and an entry of the histogram of the calls. */
export function createGapLedger(options: GapLedgerOptions): GapLedgerReader {
  const call = asyncProcedureSignals(UPTIME_GAPS_KEY, "A call to read the gaps of the up time failed.", options);
  return {
    gaps: (input) =>
      call(async (): Promise<readonly [UptimeGapsAnswer, CallSignals]> => {
        // A call with no input reads the default window.
        const parsed = gapsSchema.safeParse(input ?? {});
        if (!parsed.success) return [{ ok: false, reason: "invalid", message: UPTIME_GAPS_REFUSAL }, { severity: "WARN", body: `A call read no gap of the up time. ${UPTIME_GAPS_REFUSAL}`, counted: { [UPTIME_GAPS_OUTCOME_ATTRIBUTE]: "invalid" } }];
        const to = options.now();
        const ledger = await options.read(to - parsed.data.days * DAY, to);
        const named = { [UPTIME_GAPS_COUNT_ATTRIBUTE]: ledger.gaps.length, [UPTIME_GAPS_UNKNOWN_ATTRIBUTE]: ledger.gaps.filter((gap) => gap.cause === "unknown").length };
        return [{ ok: true, ...ledger }, { severity: "INFO", body: "A call read the gaps of the up time.", counted: { [UPTIME_GAPS_OUTCOME_ATTRIBUTE]: "read" }, named }];
      }),
  };
}

/** This function gives the procedure `alerts.uptime.gaps` of a reader. */
export function gapLedgerProcedures(reader: GapLedgerReader): AnyProcedure[] {
  return [
    createProcedure()
      .path([...UPTIME_GAPS_PATH])
      .input(z.unknown())
      .output(z.unknown())
      .meta({ description: "Gives each down span of the outside checks of this copy in the last days, with its causes from the own records of the copy: a stop, a sleep of the host, a block of the event loop, a stall, a loss of the network or a refused send. A span that the records do not explain has the cause unknown. The input can have the count of days. The default is 30.", effects: { reads: ["alerts.log"], writes: [] } })
      .handler(async (input): Promise<unknown> => reader.gaps(input))
      .build(),
  ];
}

/**
 * This function gives the call of the procedure `alerts.uptime.gaps` over HTTP. The token is the token of the operator: the
 * text of the file `tell.token`. The URL is `POST /tell/alerts.uptime/gaps` on the port of the intake.
 */
export function uptimeGapsCall(options: TellCallOptions): (query?: UptimeGapsQuery, signal?: AbortSignal) => Promise<UptimeGapsAnswer> {
  const transport = new HttpTransport({
    baseUrl: `http://127.0.0.1:${String(options.port)}${TELL_BASE_PATH}`,
    defaultHeaders: { Authorization: `Bearer ${options.token}` },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const client = new Client(transport);
  const method = pathToMethod([...UPTIME_GAPS_PATH]);
  return (query = {}, signal) => client.call<UptimeGapsQuery, UptimeGapsAnswer>(method, query, signal === undefined ? {} : { signal });
}
