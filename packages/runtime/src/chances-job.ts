/**
 * The weekly read of the measured chances (AL-267). The gate of the joined stack fails on a read that is older than 14
 * days. Thus the runtime writes the file `<home>/chances-read.json` one time in each week, with no step by hand.
 *
 * - The private file `<home>/chances.json` turns the read on. With no file, the runtime does no read. A copy on a small
 *   host keeps the read off, because the read of a large log needs much memory.
 * - The read operates in a child process at the lowest priority, not in the loop of the runtime (AL-300). The child is
 *   the script `chances-read.ts` in its mode `--live`.
 * - The child makes a copy of the live log in the folder `<home>/chances-work` (`VACUUM INTO`). It reads the copy, writes
 *   the file in one step with the mode 0o600, deletes the copy and makes sure that the copy is gone.
 * - With `joined` in the settings, the file holds only the parts of the joined stack. With no `joined`, the file holds
 *   each measured part without the persons. The gate of the joined stack ignores the parts that it does not have.
 * - With `nwr` in the settings, the runtime also reads the outage list of the weather radio each day (`nwr-outages.ts`).
 *   The weekly read takes these reads from the private folder.
 *
 * The state file `<home>/chances-read.state.json` holds the time of the last read. The next read comes one week after a
 * passed read, and one day after a failed read. A stop of the runtime during a read keeps `running`, thus the next start
 * reads again.
 */

import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isRecord } from "@mark1russell7/optional/read";
import { openDatabase, snapshot } from "@mark1russell7/sqlite";
import { errorMessage } from "@mark1russell7/text";
import { writeFileAtomic } from "@procedures/fs/files";
import { runCommand } from "@procedures/shell/command";
import { chancesFromLog, chancesReadText, DEFAULT_CHANCE_DAYS, joinedParts, MIN_CHANCE_DAYS, type LogChances } from "./chances-read.ts";
import { CALL_SIGN, NWR_READS_FILE, parseNwrReads } from "./nwr-outages.ts";
import { DAY_MS } from "./placement-chances.ts";

/** The private file of the settings of the weekly read. With no file, the runtime does no read. */
export const CHANCES_SETTINGS_FILE = "chances.json";

/** The file of the measured chances that the weekly read writes in the private folder. */
export const CHANCES_READ_FILE = "chances-read.json";

/** The state file of the weekly read. */
export const CHANCES_STATE_FILE = "chances-read.state.json";

/** The folder of the copy of the log during a read. The read deletes it. */
export const CHANCES_WORK_FOLDER = "chances-work";

/** The time from a passed read to the next read. */
export const CHANCES_PERIOD: number = 7 * DAY_MS;

/** The time from a failed read to the next try. */
export const CHANCES_RETRY: number = DAY_MS;

/** The longest time of one read. Then the runtime stops the child. */
export const CHANCES_LIMIT: number = 30 * 60_000;

/** The most bytes of the output of the child that the runtime keeps: the last bytes. */
const CHANCES_OUTPUT_BYTES = 16_384;

/** The time that the copy of the live log waits for the lock of the runtime. */
const LIVE_BUSY_MS = 10_000;

/** The path of the script that the child starts. */
export const CHANCES_SCRIPT: string = fileURLToPath(new URL("../scripts/chances-read.ts", import.meta.url));

/** The settings of the weekly read, from the private file `chances.json`. */
export interface ChancesSettings {
  /** The path of the joined stack (`stack/1`). With no path, the file holds each measured part. */
  readonly joined?: string;
  /** The days of the window of each read. */
  readonly days: number;
  /** The call sign of the weather radio transmitter. With no call sign, the runtime does not read the outage list. */
  readonly nwr?: string;
}

/** The fields of the file `chances.json`. */
const SETTINGS_FIELDS: readonly string[] = ["joined", "days", "nwr"];

/**
 * This function reads the settings of the weekly read from the text of `chances.json`. An object with no field gives the
 * default settings: each part, and a window of `DEFAULT_CHANCE_DAYS` days.
 */
export function parseChancesSettings(text: string): { readonly ok: true; readonly settings: ChancesSettings } | { readonly ok: false; readonly reason: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, reason: `The file ${CHANCES_SETTINGS_FILE} is not JSON.` };
  }
  if (!isRecord(value)) return { ok: false, reason: `The file ${CHANCES_SETTINGS_FILE} is not an object.` };
  const extra = Object.keys(value).filter((key) => !SETTINGS_FIELDS.includes(key));
  if (extra.length > 0) return { ok: false, reason: `The file ${CHANCES_SETTINGS_FILE} has unknown fields: ${extra.join(", ")}.` };
  const { joined, days, nwr } = value;
  if (joined !== undefined && (typeof joined !== "string" || joined === "")) return { ok: false, reason: `The field joined of ${CHANCES_SETTINGS_FILE} is not a path.` };
  if (days !== undefined && (typeof days !== "number" || !Number.isInteger(days) || days < MIN_CHANCE_DAYS)) {
    return { ok: false, reason: `The field days of ${CHANCES_SETTINGS_FILE} is not a whole count of ${String(MIN_CHANCE_DAYS)} or more.` };
  }
  if (nwr !== undefined && (typeof nwr !== "string" || !CALL_SIGN.test(nwr))) return { ok: false, reason: `The field nwr of ${CHANCES_SETTINGS_FILE} is not a call sign.` };
  return { ok: true, settings: { ...(joined === undefined ? {} : { joined }), days: days ?? DEFAULT_CHANCE_DAYS, ...(nwr === undefined ? {} : { nwr }) } };
}

/** The state of the weekly read. */
export type ChancesState =
  | { readonly state: "running"; readonly at: number }
  | { readonly state: "passed"; readonly at: number }
  | { readonly state: "failed"; readonly at: number; readonly message: string };

/** This function gives the text of the state file. */
export function chancesStateText(state: ChancesState): string {
  return `${JSON.stringify(state, null, 2)}\n`;
}

/** This function reads the state file. A text that is not a state gives `undefined`. Then the next step reads at once. */
export function parseChancesState(text: string): ChancesState | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || typeof value["at"] !== "number" || !Number.isFinite(value["at"])) return undefined;
  const at = value["at"];
  if (value["state"] === "running" || value["state"] === "passed") return { state: value["state"], at };
  if (value["state"] === "failed") return { state: "failed", at, message: typeof value["message"] === "string" ? value["message"] : "" };
  return undefined;
}

/**
 * This function tells if a read is due. With no state, or after `running`, a read is due at once. A read is due one
 * `CHANCES_PERIOD` after a passed read, and one `CHANCES_RETRY` after a failed read. A step of the clock back before the
 * last read also makes a read due.
 */
export function chancesDue(state: ChancesState | undefined, now: number): boolean {
  if (state === undefined || state.state === "running" || now < state.at) return true;
  return now - state.at >= (state.state === "passed" ? CHANCES_PERIOD : CHANCES_RETRY);
}

/** The result of one read in the child. */
export type ChancesRun = { readonly ok: true } | { readonly ok: false; readonly message: string };

/** The ports of the weekly read. A test gives fakes. */
export interface ChancesJobPorts {
  /** The wall clock. */
  readonly now: () => number;
  /** This function reads `chances.json`. A file that is not there gives `undefined`. */
  readonly readSettings: () => Promise<string | undefined>;
  /** This function reads the state file. A file that is not there gives `undefined`. */
  readonly readState: () => Promise<string | undefined>;
  /** This function writes the state file in one step. */
  readonly writeState: (text: string) => Promise<void>;
  /** This function does one read in a child process. */
  readonly run: (settings: ChancesSettings, signal: AbortSignal) => Promise<ChancesRun>;
  /** This function gets the text of a failed read, of bad settings, or of a fault of a file. */
  readonly onError: (message: string) => void;
}

/** The result of one step of the weekly read. */
export type ChancesStep =
  /** The private folder has no `chances.json`. */
  | { readonly kind: "off" }
  /** The file `chances.json` is not good. The runtime does no read until the next start. */
  | { readonly kind: "bad-settings"; readonly reason: string }
  | { readonly kind: "not-due" }
  /** A read runs. */
  | { readonly kind: "busy" }
  | { readonly kind: "passed" }
  | { readonly kind: "failed"; readonly message: string }
  /** The stop of the runtime stopped the read. The state file keeps `running`. */
  | { readonly kind: "aborted" };

/** The weekly read of the measured chances. */
export interface ChancesJob {
  /**
   * This function starts a read when a read is due and no read runs. The runtime starts it at each pass after the good
   * start. Most steps start nothing. The promise does not reject.
   */
  step(): Promise<ChancesStep>;
}

/**
 * This function makes the weekly read. The first step reads `chances.json` and the state file. A change of
 * `chances.json` has an effect at the next start of the runtime.
 *
 * @param ports - The clock, the files, the child and the reports.
 * @param options - The stop signal of the runtime. An abort stops the child.
 */
export function chancesJob(ports: ChancesJobPorts, options: { readonly signal: AbortSignal }): ChancesJob {
  // `undefined`: not read. `null`: no read in this process.
  let settings: ChancesSettings | null | undefined;
  let state: ChancesState | undefined;
  let stateRead = false;
  let running = false;

  const write = async (next: ChancesState): Promise<void> => {
    state = next;
    try {
      await ports.writeState(chancesStateText(next));
    } catch (error) {
      ports.onError(`The write of the state of the weekly read of the chances failed: ${errorMessage(error)}`);
    }
  };

  const run = async (): Promise<ChancesStep> => {
    if (settings === undefined) {
      let text: string | undefined;
      try {
        text = await ports.readSettings();
      } catch (error) {
        settings = null;
        const reason = `The read of ${CHANCES_SETTINGS_FILE} failed: ${errorMessage(error)}`;
        ports.onError(reason);
        return { kind: "bad-settings", reason };
      }
      if (text === undefined) settings = null;
      else {
        const parsed = parseChancesSettings(text);
        if (!parsed.ok) {
          settings = null;
          ports.onError(`${parsed.reason} The runtime does no weekly read of the chances.`);
          return { kind: "bad-settings", reason: parsed.reason };
        }
        settings = parsed.settings;
      }
    }
    if (settings === null) return { kind: "off" };
    if (!stateRead) {
      stateRead = true;
      try {
        const text = await ports.readState();
        state = text === undefined ? undefined : parseChancesState(text);
      } catch (error) {
        state = undefined;
        ports.onError(`The read of the state of the weekly read of the chances failed: ${errorMessage(error)}`);
      }
    }
    const at = ports.now();
    if (!chancesDue(state, at)) return { kind: "not-due" };
    if (options.signal.aborted) return { kind: "aborted" };
    await write({ state: "running", at });
    let result: ChancesRun;
    try {
      result = await ports.run(settings, options.signal);
    } catch (error) {
      result = { ok: false, message: errorMessage(error) };
    }
    if (options.signal.aborted) return { kind: "aborted" };
    if (result.ok) {
      await write({ state: "passed", at });
      return { kind: "passed" };
    }
    await write({ state: "failed", at, message: result.message });
    ports.onError(`The weekly read of the chances failed: ${result.message}`);
    return { kind: "failed", message: result.message };
  };

  return {
    async step() {
      if (running) return { kind: "busy" };
      running = true;
      try {
        return await run();
      } catch (error) {
        const message = errorMessage(error);
        ports.onError(`The weekly read of the chances failed: ${message}`);
        return { kind: "failed", message };
      } finally {
        running = false;
      }
    },
  };
}

/** The input of one read in a child process. */
export interface ChancesChildInput {
  /** The private folder. */
  readonly home: string;
  /** The path of the live log. */
  readonly live: string;
  /** The id of the copy of the system. */
  readonly copy: string;
  readonly settings: ChancesSettings;
  readonly signal: AbortSignal;
}

/** This function gives the arguments of the script for one read in its mode `--live`. */
export function chancesChildArgs(input: Omit<ChancesChildInput, "signal">): readonly string[] {
  const { home, live, copy, settings } = input;
  return [CHANCES_SCRIPT, "--live", live, "--home", home, "--copy", copy, "--days", String(settings.days), ...(settings.joined === undefined ? [] : ["--joined", settings.joined])];
}

/**
 * This function does one read in a child process: the script `chances-read.ts` in its mode `--live`, through
 * `runCommand` with no shell. The abort of the signal stops the child, and so does the time `CHANCES_LIMIT`.
 */
export async function runChancesChild(input: ChancesChildInput): Promise<ChancesRun> {
  const result = await runCommand(process.execPath, {
    args: [...chancesChildArgs(input)],
    signal: input.signal,
    timeout: CHANCES_LIMIT,
    maxOutputBytes: CHANCES_OUTPUT_BYTES,
    keep: "tail",
  });
  if (result.exitCode === 0 && result.timedOut !== true && result.error === undefined) return { ok: true };
  if (result.timedOut === true) return { ok: false, message: `The read took more than ${String(CHANCES_LIMIT / 60_000)} minutes.` };
  const lines = `${result.stderr}\n${result.stdout}`.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  return { ok: false, message: result.error ?? lines[0] ?? `The child stopped with the code ${String(result.exitCode)}.` };
}

/** The input of `writeLiveChancesRead`. */
export interface LiveChancesInput {
  /** The path of the live log. The function opens it to read only, and it reads only its copy. */
  readonly live: string;
  /** The private folder. The copy and the file go into it. */
  readonly home: string;
  /** The id of the copy of the system. */
  readonly copy: string;
  /** The days of the window. */
  readonly days: number;
  /** The path of the joined stack. With no path, the file holds each measured part. */
  readonly joined?: string;
}

const exists = async (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    (error: unknown) => (error instanceof Error && "code" in error && error.code === "ENOENT" ? false : Promise.reject(error)),
  );

/**
 * This function does one read from the live log. The child process of the weekly read uses it.
 *
 * 1. It deletes a copy that a stopped read left in `<home>/chances-work`.
 * 2. It makes a copy of the live log in that folder (`VACUUM INTO`). The runtime continues to write during the copy.
 * 3. It reads the copy with `chancesFromLog`, and it writes `<home>/chances-read.json` in one step with the mode 0o600.
 * 4. It deletes the folder of the copy, and it makes sure that the folder is gone.
 *
 * @returns The path of the file and the read.
 * @throws Error when the joined stack is not good, when the log has no event, or when the copy is still there after the delete.
 */
export async function writeLiveChancesRead(input: LiveChancesInput): Promise<{ readonly path: string; readonly result: LogChances }> {
  const { live, home, copy, days, joined } = input;
  const work = join(home, CHANCES_WORK_FOLDER);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true, mode: 0o700 });
  let outcome: { readonly path: string; readonly result: LogChances } | undefined;
  let fault: unknown;
  try {
    const parts = joined === undefined ? undefined : joinedParts(await readFile(joined, "utf8"));
    if (joined !== undefined && parts === undefined) throw new Error(`The file ${joined} is not a joined stack with a list of parts.`);
    const log = join(work, "runtime.sqlite");
    const db = openDatabase(live, { readOnly: true, busyTimeoutMs: LIVE_BUSY_MS });
    try {
      snapshot(db, log);
    } finally {
      db.close();
    }
    const nwrPath = join(home, NWR_READS_FILE);
    const nwrText = (await exists(nwrPath)) ? await readFile(nwrPath, "utf8") : undefined;
    const nwr = nwrText === undefined ? undefined : parseNwrReads(nwrText);
    if (nwrText !== undefined && nwr === undefined) throw new Error(`The file ${NWR_READS_FILE} is not good.`);
    const result = chancesFromLog({ log, copy, days, parts, nwr });
    if (result === undefined) throw new Error(`The log ${live} has no event.`);
    const path = join(home, CHANCES_READ_FILE);
    await writeFileAtomic(path, chancesReadText(result.read), { mode: 0o600 });
    outcome = { path, result };
  } catch (error) {
    fault = error;
  }
  await rm(work, { recursive: true, force: true });
  if (await exists(work)) throw new Error(`The copy of the log in ${work} is still there after the delete.`);
  if (outcome === undefined) throw fault instanceof Error ? fault : new Error(errorMessage(fault));
  return outcome;
}
