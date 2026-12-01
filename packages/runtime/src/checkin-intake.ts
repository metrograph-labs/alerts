/**
 * This module holds the intake of the check-ins (AL-68). The procedure `alerts.checkin` is on the listener of the intake
 * of the operator, with the token of that intake.
 *
 * - The input names the check-in, and it can hold a code. A check-in with a usual code or a duress code needs the code.
 * - A tap with the duress code gets the same answer as a usual tap. Only the log and the plan know the difference.
 * - The answer of a refusal tells no code, no secret and no reason that tells the duress code from a wrong code.
 */
import { createProcedure, type AnyProcedure } from "@procedures/client";
import type { CheckInConfig, SecretLookup } from "@mark1russell7/alerts";
import * as z from "zod";
import { checkCode } from "./checkins.ts";

/** The path of the procedure of the intake of the check-ins. */
export const CHECK_IN_PATH: readonly string[] = Object.freeze(["alerts", "checkin"]);

/** The name of the procedure of the intake of the check-ins, for the token rules of the host. */
export const CHECK_IN_KEY = "alerts.checkin";

/** The file of the token of the check-in links in the home (AL-273). The token gets only the procedure `alerts.checkin`. */
export const CHECK_IN_TOKEN_FILE = "checkin.token";

/** The longest code that the intake reads. A longer code is a wrong code. */
export const CHECK_IN_CODE_LENGTH = 128;

/** The input of the procedure `alerts.checkin`. */
export interface CheckInTap {
  /** The id of the check-in in the configuration. */
  readonly checkIn: string;
  /** The code that the person entered. */
  readonly code?: string;
}

/** The answer of the procedure. A duress tap gets the answer of a usual tap. */
export type CheckInAnswer = { readonly ok: true } | { readonly ok: false; readonly message: string };

/** The intake of the check-ins. */
export interface CheckInIntake {
  /** This function takes one tap. It does not throw for a bad input. */
  take(input: unknown): CheckInAnswer;
}

/** The options of `createCheckInIntake`. */
export interface CheckInIntakeOptions {
  /** The check-ins of the configuration. */
  readonly checkIns: readonly CheckInConfig[];
  /** The secret store of the instance. It gives the value of each code. */
  readonly secret: SecretLookup;
  /** This function writes the tap (`Runtime.checkIn`). It gives false for a check-in that the runtime does not have. */
  readonly tap: (checkIn: string, duress: boolean) => boolean;
}

const tapSchema = z.strictObject({ checkIn: z.string().min(1).max(64), code: z.string().max(CHECK_IN_CODE_LENGTH).optional() });

/** This function gives the intake of the check-ins. */
export function createCheckInIntake(options: CheckInIntakeOptions): CheckInIntake {
  const byId = new Map(options.checkIns.map((config) => [config.id, config] as const));
  const refused: CheckInAnswer = { ok: false, message: "The intake did not take the check-in. Examine the check-in and the code." };
  return {
    take(input) {
      const parsed = tapSchema.safeParse(input);
      if (!parsed.success) return refused;
      const config = byId.get(parsed.data.checkIn);
      if (config === undefined) return refused;
      const check = checkCode(config, parsed.data.code, options.secret);
      if (check === "refused") return refused;
      return options.tap(config.id, check === "duress") ? { ok: true } : refused;
    },
  };
}

/** This function gives the procedure `alerts.checkin` of an intake. */
export function checkInProcedures(intake: CheckInIntake): AnyProcedure[] {
  return [
    createProcedure()
      .path([...CHECK_IN_PATH])
      .input(z.unknown())
      .output(z.unknown())
      .meta({ description: "Takes one check-in of a person. The runtime writes it to the log, and the plan of the check-in reads it.", effects: { reads: ["alerts.config"], writes: ["alerts.log"] } })
      .handler(async (input): Promise<unknown> => intake.take(input))
      .build(),
  ];
}
