/**
 * This module gives the hold of the runtime (AL-259). A deploy writes a hold mark into the host folder. The supervisor reads
 * it, stops its runtime and starts no new runtime until the mark goes. Thus a deploy stops the runtime with no change to the
 * boot task. On Windows, a change of the boot task needs an elevated shell.
 *
 * - The mark has a token and an end time. The supervisor writes the token into the answer file when the runtime is stopped.
 * - A mark after its end time is no hold. A mark that ends more than `HOLD_LIMIT_MS` after a read is no hold either.
 *   Thus a stale mark keeps the runtime down for `HOLD_LIMIT_MS` or less, also after a restart of the computer.
 * - A removed mark releases the hold. The supervisor then makes a new group, and its runtime starts from the live path.
 */
import { join } from "node:path";
import type { Clock } from "@mark1russell7/algebra/clock";
import { errorMessage } from "@mark1russell7/text";

/** This name is the name of the hold mark in the host folder. Only a deploy writes it. */
export const HOLD_FILE = "runtime.hold";

/** This name is the name of the answer of the supervisor in the host folder. It holds the token of the hold that it keeps. */
export const HELD_FILE = "runtime.held";

/** The supervisor reads the hold mark at this interval, in milliseconds. */
export const HOLD_POLL_MS = 2000;

/**
 * This time is the longest hold, in milliseconds. A deploy can stop the runtime before its stage on a small host. Then the
 * stage and the fold (its time-out is 60 min) come before the start. Two hours is more than the two together.
 */
export const HOLD_LIMIT_MS: number = 2 * 60 * 60_000;

/** The longest token of a mark. */
const TOKEN_LENGTH = 64;

/** A hold mark tells the token of a hold and the end time of the hold on the wall clock, in milliseconds. */
export interface HoldMark {
  readonly token: string;
  readonly until: number;
}

/** This function gives the path of the hold mark in a host folder. */
export const holdPath = (hostFolder: string): string => join(hostFolder, HOLD_FILE);

/** This function gives the path of the answer of the supervisor in a host folder. */
export const heldPath = (hostFolder: string): string => join(hostFolder, HELD_FILE);

/** This function gives the text of a hold mark: one line of JSON. */
export const holdText = (mark: HoldMark): string => `${JSON.stringify({ token: mark.token, until: mark.until })}\n`;

/** This function reads a hold mark. A missing file or a bad text gives `undefined`, thus a bad mark holds nothing. */
export function parseHold(text: string | null): HoldMark | undefined {
  if (text === null) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { token, until } = value as Record<string, unknown>;
  if (typeof token !== "string" || token.length === 0 || token.length > TOKEN_LENGTH) return undefined;
  if (typeof until !== "number" || !Number.isFinite(until)) return undefined;
  return { token, until };
}

/** This function reads the token in the answer of the supervisor. A missing file gives `undefined`. */
export function heldToken(text: string | null): string | undefined {
  const token = text?.trim() ?? "";
  return token.length > 0 ? token : undefined;
}

/**
 * The state of the hold in the supervisor: the token of the hold that it keeps, or null when its runtime runs.
 * The empty token is the state before the first read: no runtime runs and no hold is answered.
 */
export type HoldState = string | null;

/** The state of the supervisor before its first read of the mark. */
export const HOLD_FIRST: HoldState = "";

/** The action of one read of the mark. */
export type HoldAction =
  | { readonly kind: "none" }
  | { readonly kind: "stop"; readonly token: string }
  | { readonly kind: "answer"; readonly token: string }
  | { readonly kind: "start"; readonly expired: boolean };

/**
 * This function gives the next state and the action of one read of the mark.
 * - A live mark stops a runtime that runs. When no runtime runs, the supervisor only writes the new token into its answer.
 * - A mark is live before its end time, and only when its end time is `HOLD_LIMIT_MS` or less after `now`.
 * - No live mark starts the runtime when it does not run. An expired mark tells it in the action.
 */
export function holdStep(state: HoldState, mark: HoldMark | undefined, now: number): { readonly state: HoldState; readonly action: HoldAction } {
  const live = mark !== undefined && now < mark.until && mark.until - now <= HOLD_LIMIT_MS;
  if (live) {
    if (state === mark.token) return { state, action: { kind: "none" } };
    return { state: mark.token, action: state === null ? { kind: "stop", token: mark.token } : { kind: "answer", token: mark.token } };
  }
  if (state === null) return { state, action: { kind: "none" } };
  return { state: null, action: { kind: "start", expired: mark !== undefined } };
}

/** The ports of the watch of the hold. A test gives fakes. */
export interface HoldPorts {
  /** This function gives the text of a file, or null when the file does not exist. */
  readonly read: (path: string) => Promise<string | null>;
  /** This function writes a whole file. */
  readonly write: (path: string, text: string) => Promise<void>;
  /** This function removes a file. A missing file is not an error. */
  readonly remove: (path: string) => Promise<void>;
  readonly clock: Pick<Clock, "after">;
  /** This function gives the time of the wall clock in milliseconds. The end time of a mark is on the wall clock. */
  readonly wall: () => number;
}

/** The runtime that the watch holds: the group of the supervisor. */
export interface HoldTarget {
  /** This function stops the runtime. */
  readonly stop: () => Promise<void>;
  /** This function starts a new runtime. */
  readonly start: () => void;
}

/** The watch of the hold. */
export interface HoldWatch {
  /** This function does the first read: it starts the runtime, or it keeps it stopped for a live mark. Then the reads repeat. */
  readonly start: () => Promise<void>;
  /** This function stops the reads. It does not start or stop the runtime. */
  readonly end: () => void;
}

/**
 * This function makes the watch of the hold for a host folder. Each read waits for its action before the next read.
 * A read error of the mark changes nothing after the first read. Thus a busy file does not stop or start the runtime.
 */
export function holdWatch(hostFolder: string, target: HoldTarget, ports: HoldPorts, line: (text: string) => void): HoldWatch {
  let state: HoldState = HOLD_FIRST;
  let ended = false;
  let cancel: (() => void) | undefined;
  const act = async (action: HoldAction): Promise<void> => {
    switch (action.kind) {
      case "none":
        return;
      case "stop":
        line("The supervisor stops the runtime for the hold of a deploy. It starts no runtime until the hold ends.");
        await target.stop();
        await ports.write(heldPath(hostFolder), `${action.token}\n`);
        return;
      case "answer":
        await ports.write(heldPath(hostFolder), `${action.token}\n`);
        return;
      case "start":
        await ports.remove(heldPath(hostFolder));
        if (action.expired) line("The hold of the runtime ended at its time limit. The supervisor starts the runtime.");
        if (!ended) target.start();
        return;
    }
  };
  const read = async (): Promise<void> => {
    let mark: HoldMark | undefined;
    try {
      mark = parseHold(await ports.read(holdPath(hostFolder)));
    } catch {
      // Before the first read, no runtime runs. Thus a read error at the first read starts the runtime.
      if (state !== HOLD_FIRST) return;
      mark = undefined;
    }
    const step = holdStep(state, mark, ports.wall());
    state = step.state;
    try {
      await act(step.action);
    } catch (error) {
      line(`The hold of the runtime: a step failed: ${errorMessage(error)}`);
    }
  };
  const next = (): void => {
    if (ended) return;
    cancel = ports.clock.after(HOLD_POLL_MS, () => {
      void read().then(next);
    });
  };
  return {
    start: async () => {
      await read();
      next();
    },
    end: () => {
      ended = true;
      cancel?.();
    },
  };
}
