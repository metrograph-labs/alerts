/**
 * This module gives the hold of the runtime (AL-259). A deploy writes a hold mark into the host folder. The supervisor reads
 * it, stops its runtime and starts no new runtime until the mark goes. Thus a deploy stops the runtime with no change to the
 * boot task. On Windows, a change of the boot task needs an elevated shell.
 *
 * - The mark has a token and an end time. The supervisor writes the token into the answer file when the runtime is stopped.
 * - A mark after its end time is no hold. A mark that ends more than `HOLD_LIMIT_MS` after a read is no hold either.
 *   Thus a stale mark keeps the runtime down for `HOLD_LIMIT_MS` or less, also after a restart of the computer.
 * - A removed mark releases the hold. The supervisor then makes a new group, and its runtime starts from the live path.
 * - The supervisor keeps a record of the last hold in the host folder. The runtime reads the record at its start, then its
 *   log and its health route name the hold. The supervisor has no HTTP server.
 */
import { join } from "node:path";
import { HOLD_TOKEN_LIMIT, type LastHold } from "@mark1russell7/alerts";
import type { Clock } from "@mark1russell7/algebra/clock";
import { errorMessage } from "@mark1russell7/text";

/** This name is the name of the hold mark in the host folder. Only a deploy writes it. */
export const HOLD_FILE = "runtime.hold";

/** This name is the name of the answer of the supervisor in the host folder. It holds the token of the hold that it keeps. */
export const HELD_FILE = "runtime.held";

/** This name is the name of the record of the last hold in the host folder. Only the supervisor writes it. */
export const LAST_HOLD_FILE = "runtime.hold.last.json";

/** The supervisor reads the hold mark at this interval, in milliseconds. */
export const HOLD_POLL_MS = 2000;

/**
 * This time is the longest hold, in milliseconds. A deploy can stop the runtime before its stage on a small host. Then the
 * stage and the fold (its time-out is 60 min) come before the start. Two hours is more than the two together.
 */
export const HOLD_LIMIT_MS: number = 2 * 60 * 60_000;

/** A hold mark tells the token of a hold and the end time of the hold on the wall clock, in milliseconds. */
export interface HoldMark {
  readonly token: string;
  readonly until: number;
}

/** This function gives the path of the hold mark in a host folder. */
export const holdPath = (hostFolder: string): string => join(hostFolder, HOLD_FILE);

/** This function gives the path of the answer of the supervisor in a host folder. */
export const heldPath = (hostFolder: string): string => join(hostFolder, HELD_FILE);

/** This function gives the path of the record of the last hold in a host folder. */
export const lastHoldPath = (hostFolder: string): string => join(hostFolder, LAST_HOLD_FILE);

/** The record of a hold that did not end: the token and the start of the hold. */
export type OpenHold = Pick<LastHold, "token" | "from">;

/** This function gives the text of the record of a hold: one line of JSON. */
export const holdRecordText = (record: OpenHold | LastHold): string => `${JSON.stringify(record)}\n`;

/** This function gives the line of the log of the runtime that names the last hold. */
export function lastHoldText(hold: LastHold): string {
  const seconds = Math.max(0, Math.round((hold.to - hold.from) / 1000));
  return `The last hold of the runtime: from ${new Date(hold.from).toISOString()} to ${new Date(hold.to).toISOString()} (${String(seconds)} s), with the token ${JSON.stringify(hold.token)}. ${hold.expired ? "It ended at its time limit." : "The deploy released it."}`;
}

/** This function gives the text of a hold mark: one line of JSON. */
export const holdText = (mark: HoldMark): string => `${JSON.stringify({ token: mark.token, until: mark.until })}\n`;

/** The largest time of a `Date`, in milliseconds. A larger number has no text of a time. */
const LAST_TIME = 8.64e15;

const isTime = (value: unknown): value is number => typeof value === "number" && Math.abs(value) <= LAST_TIME;

/** This function gives the fields of a JSON object with a good token, or `undefined` for each other text. */
function tokenFields(text: string | null | undefined): (Readonly<Record<string, unknown>> & { readonly token: string }) | undefined {
  if (text === null || text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { token, ...rest } = value as Record<string, unknown>;
  if (typeof token !== "string" || token.length === 0 || token.length > HOLD_TOKEN_LIMIT) return undefined;
  return { ...rest, token };
}

/** This function reads a hold mark. A missing file or a bad text gives `undefined`, thus a bad mark holds nothing. */
export function parseHold(text: string | null): HoldMark | undefined {
  const fields = tokenFields(text);
  if (fields === undefined) return undefined;
  const until = fields["until"];
  if (typeof until !== "number" || !Number.isFinite(until)) return undefined;
  return { token: fields.token, until };
}

/** This function reads the record of a hold that did not end. A record with an end, a missing file or a bad text gives `undefined`. */
export function parseOpenHold(text: string | null): OpenHold | undefined {
  const fields = tokenFields(text);
  if (fields === undefined || !isTime(fields["from"]) || "to" in fields) return undefined;
  return { token: fields.token, from: fields["from"] };
}

/** This function reads the record of a hold that ended. A record with no end, a missing file or a bad text gives `undefined`. */
export function parseLastHold(text: string | null | undefined): LastHold | undefined {
  const fields = tokenFields(text);
  if (fields === undefined || !isTime(fields["from"]) || !isTime(fields["to"]) || typeof fields["expired"] !== "boolean") return undefined;
  return { token: fields.token, from: fields["from"], to: fields["to"], expired: fields["expired"] };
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
  // An open record tells that no runtime started after its time. Thus a new token, or a new supervisor, keeps its start.
  // A fault of the record does not change the hold: the deploy gets its answer, and the runtime starts.
  const record = async (next: (open: OpenHold | undefined) => OpenHold | LastHold | undefined): Promise<void> => {
    try {
      const path = lastHoldPath(hostFolder);
      const written = next(parseOpenHold(await ports.read(path)));
      if (written !== undefined) await ports.write(path, holdRecordText(written));
    } catch (error) {
      line(`The record of the last hold was not written: ${errorMessage(error)}`);
    }
  };
  const act = async (action: HoldAction, at: number): Promise<void> => {
    switch (action.kind) {
      case "none":
        return;
      case "stop":
        line("The supervisor stops the runtime for the hold of a deploy. It starts no runtime until the hold ends.");
        await target.stop();
        await ports.write(heldPath(hostFolder), `${action.token}\n`);
        await record(() => ({ token: action.token, from: at }));
        return;
      case "answer":
        await ports.write(heldPath(hostFolder), `${action.token}\n`);
        await record((open) => ({ token: action.token, from: open?.from ?? at }));
        return;
      case "start":
        await ports.remove(heldPath(hostFolder));
        // The record gets its end before the start, thus the new runtime reads it.
        await record((open) => (open === undefined ? undefined : { ...open, to: at, expired: action.expired }));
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
    const at = ports.wall();
    const step = holdStep(state, mark, at);
    state = step.state;
    try {
      await act(step.action, at);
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
