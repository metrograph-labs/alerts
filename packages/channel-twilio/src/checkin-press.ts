/**
 * The press Function of the check-in reminders (AL-273, AL-278). A reminder call asks for the key 1. Twilio sends the key to
 * this Function, and the Function writes the press to a map of Twilio Sync. The copy that made the call reads the map while
 * the reminder is open, and takes each press of its own as a check-in tap.
 *
 * - The Function is protected. Twilio signs each request, and the runtime of Twilio refuses a request with no good signature.
 * - The address of the press holds only the id of the check-in and the id of the copy.
 * - The Function holds no token of a copy, and it calls no copy. Thus each copy keeps its intake on the private network.
 * - Each press is one item of the map `presses`, with a TTL of one hour. The key holds the copy, the check-in and the call.
 * - A check-in with `keypad` asks for its code. The press then holds the digits, and only the copy checks them. The Function
 *   says the same text after each code, thus a duress code and a wrong code sound the same as the usual code.
 * - No reply and no log line holds a secret or a digit of a code.
 *
 * The same Function takes the key 1 of an alert call. The address of that press holds only `ack=1`, and the key of its item
 * holds only the SID of the call. The copy that reads the call finds the press by the SID, thus each copy can read it.
 */

import { errorMessage } from "@mark1russell7/text";
import { twilioSayTwiml } from "@procedures/notify/twilio";
import type { FunctionReply } from "./function.ts";
import { OUTAGE_PATHS } from "./outage.ts";

/** The path of the press Function of the check-in reminders on the service of the outage call. */
export const CHECK_IN_PRESS_PATH: typeof OUTAGE_PATHS.checkin = OUTAGE_PATHS.checkin;

/** The texts that the call says after a key. No text holds a code or a token. */
export const CHECK_IN_PRESS_TEXTS = {
  taken: "The check-in is recorded. Goodbye.",
  refused: "The check-in did not go. Open the link in the push message to check in.",
  key: "That key does not check in. Open the link in the push message to check in.",
  code: "The code is received. If the reminders continue, open the link in the push message. Goodbye.",
} as const;

/** The texts that an alert call says after a key. */
export const ACK_PRESS_TEXTS = {
  taken: "The alert is acknowledged. Goodbye.",
  refused: "The acknowledgment did not go. Acknowledge the alert in the app.",
  key: "That key does not acknowledge the alert. Acknowledge the alert in the app.",
} as const;

/** The time limit of the write of a press. Twilio stops a Function after 10 seconds, and the call must hear a text before. */
export const CHECK_IN_PRESS_TIMEOUT_MS = 8_000;

/** The Sync service of the presses. The deploy finds it by this friendly name, and it makes it when it is missing. */
export const CHECK_IN_SYNC_SERVICE = "alerts-checkin";

/** The unique name of the Sync map of the presses in the service. */
export const CHECK_IN_PRESS_MAP = "presses";

/** The variable of the service of the outage call that holds the SID of the Sync service of the presses. The deploy sets it. */
export const CHECK_IN_SYNC_VARIABLE = "CHECKIN_SYNC_SERVICE";

/** The time to live of each press in the map, in seconds. Then Twilio deletes the item. */
export const CHECK_IN_PRESS_TTL_S = 3_600;

/**
 * The time to live of the press of an alert call in the map, in seconds: 1 day. A copy that is down in the call reads the
 * press after its restart.
 */
export const ACK_PRESS_TTL_S = 86_400;

/** The data of the press of an alert call in the map. `at` is the time of the press as an ISO 8601 text. */
export interface AckPressData {
  readonly ack: true;
  readonly at: string;
}

/** The data of one press in the map. `at` is the time of the press as an ISO 8601 text. */
export interface CheckInPressData {
  readonly checkIn: string;
  readonly copy: string;
  readonly at: string;
  /** The digits of a check-in that asks for its code. */
  readonly code?: string;
}

/** One item of the map of the presses: its key, its data and its time to live in seconds. */
export interface CheckInPressItem {
  readonly key: string;
  readonly data: CheckInPressData | AckPressData;
  readonly ttl: number;
}

/** The effects of the press Function. A test gives fakes. */
export interface CheckInPressPorts {
  /**
   * This port writes one item to the map of the presses. It throws when the write fails. An item with the same key is a
   * success: Twilio sent the same press two times.
   */
  readonly record: (item: CheckInPressItem) => Promise<void>;
  /** This port gives the time in milliseconds. */
  readonly now: () => number;
  /** This port writes one line to the log of the Function. */
  readonly log: (line: string) => void;
}

// The form of the id of a check-in and of a copy in the address of the press. The intake takes ids of 64 characters or fewer.
const ID_FORM = /^[A-Za-z0-9._-]{1,64}$/u;

// The form of the SID of a call: `CA` and 32 hexadecimal digits.
const CALL_SID_FORM = /^CA[0-9a-fA-F]{32}$/u;

// The digits of a code. Twilio does not send the hash key that ends the code.
const CODE_FORM = /^\d{1,10}$/u;

/**
 * This function gives the address of the press of a check-in: the base of the Functions, the path, the check-in and the copy.
 * With `code`, the address tells that the call asks for a code.
 */
export function checkInPressUrl(base: string, checkIn: string, copy: string, code = false): string {
  return `${base}${CHECK_IN_PRESS_PATH}?${new URLSearchParams({ checkin: checkIn, copy, ...(code ? { code: "1" } : {}) }).toString()}`;
}

/** This function gives the key of a press in the map: the copy, the check-in and the SID of the call, with `.` between them. */
export function checkInPressKey(copy: string, checkIn: string, callSid: string): string {
  return `${copy}.${checkIn}.${callSid}`;
}

/** This function gives the address of the press of an alert call: the base of the Functions, the path and `ack=1`. */
export function ackPressUrl(base: string): string {
  return `${base}${CHECK_IN_PRESS_PATH}?ack=1`;
}

/**
 * This function gives the key of the press of an alert call in the map. The id of a copy has no colon, thus no press of a
 * check-in has the same key.
 */
export function ackPressKey(callSid: string): string {
  return `ack:${callSid}`;
}

const say = (text: string): FunctionReply => ({ status: 200, type: "text/xml", body: twilioSayTwiml(text, 1) });

/**
 * This function operates the press Function. It does not throw.
 *
 * - Only the key 1 checks in. Each other key gets the text `key`. An address with `code=1` takes a code of 1 to 10 digits.
 * - A bad id, a bad SID of the call and a write that fails or takes longer than `CHECK_IN_PRESS_TIMEOUT_MS` get the text `refused`.
 * - After a good write, the call says the text `taken`, or the text `code` for a code. The copy reads the press in its next read.
 * - An address with `ack=1` is the press of an alert call. It has the same rules, with the texts `ACK_PRESS_TEXTS`.
 */
export async function checkInPressFunction(ports: CheckInPressPorts, params: Readonly<Record<string, unknown>>): Promise<FunctionReply> {
  const { checkin, copy, Digits: digits, CallSid: callSid } = params;
  if (params["ack"] === "1") {
    if (digits !== "1") return say(ACK_PRESS_TEXTS.key);
    if (typeof callSid !== "string" || !CALL_SID_FORM.test(callSid)) {
      ports.log("The press of an alert call has no good SID of the call.");
      return say(ACK_PRESS_TEXTS.refused);
    }
    const item: CheckInPressItem = { key: ackPressKey(callSid), data: { ack: true, at: new Date(ports.now()).toISOString() }, ttl: ACK_PRESS_TTL_S };
    return say((await recorded(ports, item, "an alert call")) ? ACK_PRESS_TEXTS.taken : ACK_PRESS_TEXTS.refused);
  }
  const asksCode = params["code"] === "1";
  if (typeof checkin !== "string" || !ID_FORM.test(checkin) || typeof copy !== "string" || !ID_FORM.test(copy)) {
    ports.log("The press has no good check-in or copy in its address.");
    return say(CHECK_IN_PRESS_TEXTS.refused);
  }
  if (typeof digits !== "string" || !(asksCode ? CODE_FORM.test(digits) : digits === "1")) return say(CHECK_IN_PRESS_TEXTS.key);
  if (typeof callSid !== "string" || !CALL_SID_FORM.test(callSid)) {
    ports.log(`The press of the check-in ${checkin} has no good SID of the call.`);
    return say(CHECK_IN_PRESS_TEXTS.refused);
  }
  const item: CheckInPressItem = { key: checkInPressKey(copy, checkin, callSid), data: { checkIn: checkin, copy, at: new Date(ports.now()).toISOString(), ...(asksCode ? { code: digits } : {}) }, ttl: CHECK_IN_PRESS_TTL_S };
  if (!(await recorded(ports, item, `the check-in ${checkin} of the copy ${copy}`))) return say(CHECK_IN_PRESS_TEXTS.refused);
  return say(asksCode ? CHECK_IN_PRESS_TEXTS.code : CHECK_IN_PRESS_TEXTS.taken);
}

// The write of one item, with its time limit. The answer is false for a write that fails or that takes too long. `what` names the press in the log.
async function recorded(ports: CheckInPressPorts, item: CheckInPressItem, what: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The write took longer than ${String(CHECK_IN_PRESS_TIMEOUT_MS)} ms.`)), CHECK_IN_PRESS_TIMEOUT_MS);
  });
  try {
    await Promise.race([ports.record(item), late]);
    ports.log(`The press of ${what} is in the map.`);
    return true;
  } catch (error) {
    // The message of a failed write of the helper library names the resource, not a key of the account.
    ports.log(`The write of the press of ${what} failed: ${errorMessage(error)}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}
