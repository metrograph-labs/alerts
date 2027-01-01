/**
 * This module holds the procedure `alerts.placement.ask`, which gives the ask to the owner for the next copy from the front file
 * of this copy (`placement-ask.ts`). It is on the listener of the intake of the operator, and only the token of the operator gets
 * it. It only reads: it opens no account, and it calls no provider.
 *
 * The start of a runtime loads this module. The calculation is in another module, which loads at the first call.
 */
import { Client, createProcedure, HttpTransport, pathToMethod, type AnyProcedure } from "@procedures/client";
import * as z from "zod";
import type { AskAnswer } from "./placement-ask.ts";
import { asyncProcedureSignals, type CallSignals, type SignalSources } from "./procedure-signals.ts";
import { TELL_BASE_PATH, type TellCallOptions } from "./tell-intake.ts";

/** The path of the procedure that gives the ask. */
export const PLACEMENT_ASK_PATH: readonly string[] = Object.freeze(["alerts", "placement", "ask"]);

/** The name of the procedure that gives the ask, for the token rules of the host. It is also the event name of the log record. */
export const PLACEMENT_ASK_KEY = "alerts.placement.ask";

/** The attribute of the signals with the outcome: `ready` for an ask, or `held`. */
export const PLACEMENT_ASK_OUTCOME_ATTRIBUTE = "alerts.placement.ask.outcome";

/** The attribute of the span and the log record with the codes of the causes that hold the ask. */
export const PLACEMENT_ASK_HOLDS_ATTRIBUTE = "alerts.placement.ask.holds";

/** The reader of the ask. */
export interface PlacementAskReader {
  /** This function gives the ask or its holds. The promise rejects when the read of the file fails for another cause than no file. */
  ask(): Promise<AskAnswer>;
}

/** The options of `createPlacementAsk`. */
export interface PlacementAskOptions extends SignalSources {
  /** This function loads the module of the ask, reads the front file and gives the answer. */
  readonly read: () => Promise<AskAnswer>;
}

/** This function gives the reader of the ask. Each call has a span, a log record and an entry of the histogram of the calls. No signal names a provider. */
export function createPlacementAsk(options: PlacementAskOptions): PlacementAskReader {
  const call = asyncProcedureSignals(PLACEMENT_ASK_KEY, "A call to read the ask for the next copy failed.", options);
  return {
    ask: () =>
      call(async (): Promise<readonly [AskAnswer, CallSignals]> => {
        const answer = await options.read();
        const signals: CallSignals = answer.ok
          ? { severity: "INFO", body: "A call read the ask for the next copy.", counted: { [PLACEMENT_ASK_OUTCOME_ATTRIBUTE]: "ready" } }
          : {
              severity: "WARN",
              body: "The front of the placement does not carry an ask.",
              counted: { [PLACEMENT_ASK_OUTCOME_ATTRIBUTE]: "held" },
              named: { [PLACEMENT_ASK_HOLDS_ATTRIBUTE]: answer.holds.map((hold) => hold.code) },
            };
        return [answer, signals];
      }),
  };
}

/** This function gives the procedure `alerts.placement.ask` of a reader. */
export function placementAskProcedures(reader: PlacementAskReader): AnyProcedure[] {
  return [
    createProcedure()
      .path([...PLACEMENT_ASK_PATH])
      .input(z.unknown())
      .output(z.unknown())
      .meta({ description: "Gives the ask to the owner for the next copy from the front file of this copy: the provider, the steps, the limit of cost of a month and the narrow key. Without a front of measured inputs, it gives each cause that holds the ask. It opens no account.", effects: { reads: ["alerts.placement-front"], writes: [] } })
      .handler(async (): Promise<unknown> => reader.ask())
      .build(),
  ];
}

/**
 * This function gives the call of the procedure `alerts.placement.ask` over HTTP. The token is the token of the operator: the
 * text of the file `tell.token`. The URL is `POST /tell/alerts.placement/ask` on the port of the intake.
 */
export function placementAskCall(options: TellCallOptions): (signal?: AbortSignal) => Promise<AskAnswer> {
  const transport = new HttpTransport({
    baseUrl: `http://127.0.0.1:${String(options.port)}${TELL_BASE_PATH}`,
    defaultHeaders: { Authorization: `Bearer ${options.token}` },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const client = new Client(transport);
  const method = pathToMethod([...PLACEMENT_ASK_PATH]);
  return (signal) => client.call<Record<string, never>, AskAnswer>(method, {}, signal === undefined ? {} : { signal });
}
