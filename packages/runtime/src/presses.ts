/**
 * The watch of the presses of the key 1 in the reminder calls of the check-ins (AL-278). The press Function of Twilio writes
 * each press to a map of Twilio Sync. This watch reads the map and takes each press of this copy as a check-in tap.
 *
 * - The watch reads only while a reminder call of a check-in is open. The window opens when the call channel builds a
 *   call that asks for the key 1 (`opened`). It ends `span` after that, or at the end of the cancel window when that is later.
 * - The window closes early when the plan of the check-in is `waiting`, `told` or `closed` (`plans`), or after a press that the runtime took.
 * - While a window is open, the watch reads each `every`. Outside, it does not read. Each read of Sync costs money.
 * - The watch keeps the key of each press that it took, in memory, until the press expires. Thus a press counts one time.
 * - After a restart the watch has no window. The press of a call from before the restart does not count. The link of the push message still works.
 * - The health and the notes hold no key, no SID and no message of Twilio.
 */
import type { CheckInConfig, CheckInState, Duration, Instant, ReadHealth, SecretLookup } from "@mark1russell7/alerts";
import type { WallClock } from "@mark1russell7/algebra/clock";
import { checkCode } from "./checkins.ts";
import { readHealth, readSchedule, type ReadWatch } from "./schedule.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** The words of the watch of the presses in the health route. */
export const PRESS_READ_WHAT = "presses of the reminder calls";

/** The time between two reads while a window is open. */
export const PRESS_READ_EVERY: Duration = 20 * SECOND;

/** The time from the build of a reminder call to the end of its window, when the cancel window ends before. */
export const PRESS_CALL_SPAN: Duration = 10 * MINUTE;

/** The clock difference between Twilio and the copy that the watch permits: a press this long before its window counts. */
export const PRESS_SKEW: Duration = MINUTE;

/** The time that the watch keeps the key of a press with no expiry. It is the time to live of the presses in the map. */
export const PRESS_KEEP: Duration = HOUR;

/** One press of the map, as the reader gives it. */
export interface PressEntry {
  readonly key: string;
  readonly checkIn: string;
  readonly at: Instant;
  readonly expiresAt?: Instant;
  /** The digits of a check-in that asks for its code. No log line and no health field holds them. */
  readonly code?: string;
}

/** The answer of a reader of the presses: the presses of this copy, or the reason of the failure. A throw is a failure too. */
export type PressReading = { readonly ok: true; readonly presses: readonly PressEntry[] } | { readonly ok: false; readonly message: string };

/** The answer of the tap of a press: the runtime took it, or the reason that it refused it. The reason holds no code. */
export type PressTap = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** The part of the plan of a check-in that the watch reads. */
export interface PressPlan {
  readonly checkIn: string;
  readonly plan: { readonly state: CheckInState; readonly tellAt?: Instant };
}

/** The options of the watch of the presses. */
export interface PressWatchOptions {
  /** This function reads the presses of this copy at the time `since` or later. It stops at the abort of the signal. */
  readonly read: (since: Instant, signal: AbortSignal) => Promise<PressReading>;
  /** This function takes one press as a tap. The second value is the code of a press that has one. */
  readonly tap: (checkIn: string, code: string | undefined) => PressTap;
  /** This function gets one line for each press that the watch took or refused. No line holds a key. */
  readonly log?: (line: string) => void;
  /** The time between two reads while a window is open. The default is `PRESS_READ_EVERY`. */
  readonly every?: Duration;
  /** The time from a failed read to the next read. The default is `every`. */
  readonly retry?: Duration;
  /** The time limit of one read, with all its pages. The default is 15 seconds. */
  readonly limit?: Duration;
  /** The time from the build of a reminder call to the end of its window. The default is `PRESS_CALL_SPAN`. */
  readonly span?: Duration;
}

/** The last read of the presses that passed: its end, and the count of the presses that it took. */
export interface PressRead {
  readonly at: Instant;
  readonly taken: number;
}

/** The watch of the presses. */
export interface PressWatch extends ReadWatch {
  /** This method opens the window of a check-in at the build of a reminder call that asks for the key 1. */
  opened(checkIn: string, at: Instant): void;
  /** This method gives the plans of a pass to the watch. It closes the window of each check-in with no open cycle, and moves the end to the cancel window. */
  plans(plans: readonly PressPlan[], at: Instant): void;
  /** This method gives the count of the open windows at the time `at`. */
  open(at: Instant): number;
  /** This method gives the last read that passed, or `undefined` before it. */
  read(): PressRead | undefined;
  /** This method gives the message of the failure of the last read, or `undefined` when the last read passed. */
  failure(): string | undefined;
  /** This method gives the health of the watch for the health route. */
  health(): ReadHealth;
}

// The window of one check-in: its start and its end.
interface Window {
  start: Instant;
  end: Instant;
}

// The states of a plan with an open cycle: the reminders or the cancel window run.
const OPEN_STATES: ReadonlySet<CheckInState> = new Set<CheckInState>(["reminding", "grace", "held"]);

/**
 * This function makes the watch of the presses.
 *
 * @throws Error when a time is not above 0.
 */
export function pressWatch(options: PressWatchOptions): PressWatch {
  const every = options.every ?? PRESS_READ_EVERY;
  const retry = options.retry ?? every;
  const limit = options.limit ?? 15 * SECOND;
  const span = options.span ?? PRESS_CALL_SPAN;
  for (const [name, value] of [["every", every], ["retry", retry], ["limit", limit], ["span", span]] as const) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`The ${name} of the watch of the presses is not a time above 0.`);
  }
  const windows = new Map<string, Window>();
  // The key of each press that the watch took or refused, with the time that the watch forgets it.
  const seen = new Map<string, Instant>();
  let last: PressRead | undefined;

  const prune = (at: Instant): void => {
    for (const [checkIn, window] of windows) if (window.end <= at) windows.delete(checkIn);
    for (const [key, until] of seen) if (until <= at) seen.delete(key);
  };
  // The first read of a window is `every` after its start. A press needs time after the build of the call.
  const firstReadAt = (): Instant | undefined => {
    let first: Instant | undefined;
    for (const window of windows.values()) first = first === undefined ? window.start + every : Math.min(first, window.start + every);
    return first;
  };
  const lastEnd = (): Instant | undefined => {
    let end: Instant | undefined;
    for (const window of windows.values()) end = end === undefined ? window.end : Math.max(end, window.end);
    return end;
  };

  const take = (press: PressEntry): boolean => {
    const window = windows.get(press.checkIn);
    if (seen.has(press.key) || window === undefined || press.at < window.start - PRESS_SKEW) return false;
    seen.set(press.key, press.expiresAt ?? press.at + PRESS_KEEP);
    const tapped = options.tap(press.checkIn, press.code);
    if (!tapped.ok) {
      options.log?.(`The press of the check-in ${press.checkIn} did not count: ${tapped.reason}`);
      return false;
    }
    windows.delete(press.checkIn);
    // The line is the same for the usual code and the duress code.
    options.log?.(`The press of ${press.code === undefined ? "the key 1" : "a code"} checked in the check-in ${press.checkIn}.`);
    return true;
  };

  const reads = readSchedule<{ readonly ok: true; readonly presses: readonly PressEntry[] }>({
    what: PRESS_READ_WHAT,
    every,
    retry,
    limit,
    read: (signal) => {
      let since: Instant | undefined;
      for (const window of windows.values()) since = since === undefined ? window.start : Math.min(since, window.start);
      return options.read((since ?? 0) - PRESS_SKEW, signal);
    },
    use(reading, at) {
      if (!reading.ok) return reading.message;
      let taken = 0;
      for (const press of reading.presses) if (take(press)) taken += 1;
      last = { at, taken };
      return undefined;
    },
  });

  // The time of the next read: the later of the schedule and the first read of the windows, and only before the end of the windows.
  const nextReadAt = (): Instant | undefined => {
    const end = lastEnd();
    const first = firstReadAt();
    if (end === undefined || first === undefined) return undefined;
    const due = Math.max(reads.nextReadAt() ?? first, first);
    return due < end ? due : undefined;
  };

  return {
    opened(checkIn, at) {
      const window = windows.get(checkIn);
      if (window === undefined || window.end <= at) windows.set(checkIn, { start: at, end: at + span });
      else window.end = Math.max(window.end, at + span);
    },
    plans(plans, at) {
      for (const { checkIn, plan } of plans) {
        const window = windows.get(checkIn);
        if (window === undefined) continue;
        if (!OPEN_STATES.has(plan.state)) windows.delete(checkIn);
        else if (plan.tellAt !== undefined) window.end = Math.max(window.end, plan.tellAt);
      }
      prune(at);
    },
    open(at) {
      let count = 0;
      for (const window of windows.values()) if (window.end > at) count += 1;
      return count;
    },
    check(clock: WallClock, stop?: AbortSignal) {
      const now = clock.now();
      prune(now);
      const due = nextReadAt();
      if (due === undefined || now < due) return Promise.resolve();
      return reads.check(clock, stop);
    },
    nextReadAt,
    shift(size) {
      reads.shift(size);
      for (const window of windows.values()) {
        window.start += size;
        window.end += size;
      }
      for (const [key, until] of seen) seen.set(key, until + size);
      if (last !== undefined) last = { ...last, at: last.at + size };
    },
    read: () => last,
    failure: () => reads.failure(),
    health: () => readHealth(PRESS_READ_WHAT, { failure: () => reads.failure(), nextReadAt }, last?.at),
  };
}

/** The note of a failed read of the presses, in the body of each ping of the heartbeat. It holds no key and no message of Twilio. */
export const PRESS_READ_FAILED = "The last read of the presses of the reminder calls failed. A press counts at the next read that passed, while its window is open.";

/** This function gives the notes of the watch of the presses for the heartbeat: one note after a failed read, or none. */
export function pressNotes(watch: Pick<PressWatch, "failure"> | undefined): readonly string[] {
  return watch?.failure() === undefined ? [] : [PRESS_READ_FAILED];
}

/** The part of a check-in of the configuration that the tap of a press reads. */
export type PressCheckIn = Pick<CheckInConfig, "id" | "code" | "duress" | "keypad">;

/**
 * This function takes a press as a tap. It refuses a check-in that the configuration does not have.
 *
 * - A check-in with no code takes the key 1 as a tap with no duress.
 * - A check-in with a code or a duress code takes only a press with a code, and only with `keypad`. One key does not tell
 *   the two codes apart. `checkCode` checks the code, as it does for the check-in page.
 * - The answer is the same for the usual code and the duress code. No reason holds a code.
 */
export function pressTap(checkIns: readonly PressCheckIn[], press: Pick<PressEntry, "checkIn" | "code">, secret: SecretLookup, tap: (checkIn: string, duress: boolean) => boolean): PressTap {
  const { checkIn, code } = press;
  const config = checkIns.find((entry) => entry.id === checkIn);
  if (config === undefined) return { ok: false, reason: "The configuration has no such check-in." };
  if ((config.code !== undefined || config.duress !== undefined) && (config.keypad !== true || code === undefined)) return { ok: false, reason: "The check-in has a code. A press does not check it in." };
  const checked = checkCode(config, code, secret);
  if (checked === "refused") return { ok: false, reason: "The code is not correct." };
  return tap(checkIn, checked === "duress") ? { ok: true } : { ok: false, reason: "The runtime has no such check-in." };
}
