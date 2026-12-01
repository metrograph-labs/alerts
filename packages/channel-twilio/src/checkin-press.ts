/**
 * The press Function of the check-in reminders (AL-273). A reminder call asks for the key 1. Twilio sends the key to this
 * Function, and the Function posts the check-in to the intake of the copy that made the call.
 *
 * - The Function is protected. Twilio signs each request, and the runtime of Twilio refuses a request with no good signature.
 * - The address of the press holds only the id of the check-in and the id of the copy.
 * - The variables of the service hold the address of the intake and the token of each copy. Each copy deploys only its own two.
 * - The token is the token of the check-in links. It gets only the procedure `alerts.checkin`.
 * - No reply and no log line holds a token.
 */

import { errorMessage } from "@mark1russell7/text";
import { twilioSayTwiml } from "@procedures/notify/twilio";
import type { FunctionReply } from "./function.ts";
import { OUTAGE_PATHS } from "./outage.ts";

/** The path of the press Function of the check-in reminders on the service of the outage call. */
export const CHECK_IN_PRESS_PATH: typeof OUTAGE_PATHS.checkin = OUTAGE_PATHS.checkin;

/** The texts that the call says after a key. No text holds a code or a token. */
export const CHECK_IN_PRESS_TEXTS = {
  taken: "The check-in is received. Goodbye.",
  refused: "The check-in did not go. Open the link in the push message to check in.",
  key: "That key does not check in. Open the link in the push message to check in.",
} as const;

/** The time limit of the post to the intake. Twilio stops a Function after 10 seconds, and the call must hear a text before. */
export const CHECK_IN_PRESS_TIMEOUT_MS = 8_000;

/** The intake of one copy: the address of its procedure `alerts.checkin` and the token of its check-in links. */
export interface CheckInPressTarget {
  readonly url: string;
  readonly token: string;
}

/** The answer of the post to the intake: the part of a `Response` of `fetch` that the Function reads. */
export interface CheckInPressAnswer {
  readonly ok: boolean;
  json(): Promise<unknown>;
}

/** The effects of the press Function. A test gives fakes. */
export interface CheckInPressPorts {
  /** This port gives the intake of a copy from the variables of the service, or undefined. */
  readonly target: (copy: string) => CheckInPressTarget | undefined;
  /** This port posts one request. The Function gives the abort signal of its time limit. */
  readonly post: (url: string, init: { readonly method: "POST"; readonly headers: Readonly<Record<string, string>>; readonly body: string; readonly signal: AbortSignal }) => Promise<CheckInPressAnswer>;
  /** This port writes one line to the log of the Function. */
  readonly log: (line: string) => void;
}

// The form of the id of a check-in and of a copy in the address of the press. The intake takes ids of 64 characters or fewer.
const ID_FORM = /^[A-Za-z0-9._-]{1,64}$/u;

/**
 * This function gives the names of the two variables of a copy: the address of its intake and its token. Each character of
 * the copy id that is not a letter or a digit becomes `_`.
 */
export function checkInPressVariables(copy: string): { readonly url: string; readonly token: string } {
  const key = copy.toUpperCase().replace(/[^A-Z0-9]/gu, "_");
  return { url: `CHECKIN_URL_${key}`, token: `CHECKIN_TOKEN_${key}` };
}

/** This function gives the address of the press of a check-in: the base of the Functions, the path, the check-in and the copy. */
export function checkInPressUrl(base: string, checkIn: string, copy: string): string {
  return `${base}${CHECK_IN_PRESS_PATH}?${new URLSearchParams({ checkin: checkIn, copy }).toString()}`;
}

const say = (text: string): FunctionReply => ({ status: 200, type: "text/xml", body: twilioSayTwiml(text, 1) });

/**
 * This function operates the press Function. It does not throw.
 *
 * - Only the key 1 checks in. Each other key gets the text `key`.
 * - A bad id, a copy with no variables, a refusal of the intake and a post that fails get the text `refused`.
 * - The intake takes the check-in when its answer has `ok: true`. Then the call says the text `taken`.
 */
export async function checkInPressFunction(ports: CheckInPressPorts, params: Readonly<Record<string, unknown>>): Promise<FunctionReply> {
  const { checkin, copy, Digits: digits } = params;
  if (typeof checkin !== "string" || !ID_FORM.test(checkin) || typeof copy !== "string" || !ID_FORM.test(copy)) {
    ports.log("The press has no good check-in or copy in its address.");
    return say(CHECK_IN_PRESS_TEXTS.refused);
  }
  if (digits !== "1") return say(CHECK_IN_PRESS_TEXTS.key);
  const target = ports.target(copy);
  if (target === undefined) {
    ports.log(`The service has no intake of the copy ${copy}, so the press of the check-in ${checkin} did not go.`);
    return say(CHECK_IN_PRESS_TEXTS.refused);
  }
  try {
    const answer = await ports.post(target.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${target.token}` },
      body: JSON.stringify({ checkIn: checkin }),
      signal: AbortSignal.timeout(CHECK_IN_PRESS_TIMEOUT_MS),
    });
    const body: unknown = answer.ok ? await answer.json() : undefined;
    if (body !== null && typeof body === "object" && (body as { readonly ok?: unknown }).ok === true) {
      ports.log(`The intake of the copy ${copy} took the press of the check-in ${checkin}.`);
      return say(CHECK_IN_PRESS_TEXTS.taken);
    }
    ports.log(`The intake of the copy ${copy} refused the press of the check-in ${checkin}.`);
  } catch (error) {
    // The message of a failed fetch names the address, not the token.
    ports.log(`The press of the check-in ${checkin} did not reach the intake of the copy ${copy}: ${errorMessage(error)}`);
  }
  return say(CHECK_IN_PRESS_TEXTS.refused);
}
