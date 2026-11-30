/**
 * This module holds the swap back of the supervisor after a failed start of new code (AL-205). On 2026-11-23 a swap gave a
 * slot whose starts failed, and home was down 8.2 h, while the old slot stayed good.
 *
 * - Each swap of `deploy.ts` writes the swap record `host/swap.json`: the two slots, the time and the new event types.
 * - The supervisor reads each line of the log of its group (`supervisorEntry`). After a swap, `SWAP_BACK_STOPS` stops of
 *   the runtime with no ready start in `SWAP_BACK_SPAN` point the live path back at the old slot. Then the next start of the
 *   supervisor starts the old code.
 * - A stop with the code 0 does not count: it is a planned end of the runtime, for example a restart request.
 * - A stop after a ready start does not count. A runtime that was ready ran the new code, thus a swap back is a rollback,
 *   and a rollback is the call of the operator.
 * - New code with an event type that the old code does not know gets no swap back. The old code skips the events of
 *   such a type, and on 2026-11-18 such a rollback sent each live incident again. Then the supervisor writes one line.
 * - The swap back takes the deploy lock. A deploy that holds the lock makes the swap back wait for the next stop.
 * - The swap back writes the time `back` into the record. Thus it acts one time for each swap.
 * - The count of the stops is in the file `host/swap-count.json`, with the time of its swap (AL-246). On 2026-11-29 a stop
 *   of the unit made a new supervisor, and a count in memory started again. The deploy writes the swap record, and the
 *   watch writes only the count file. Thus a count does not write over a new swap record.
 * - The span holds the first counted stop, not each stop (AL-246). The ready window grows at each failed start, thus the
 *   third stop can come after the span. Each stop after the first counts until a ready start.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@procedures/fs/files";
import type { Duration } from "@mark1russell7/alerts";
import { errorMessage } from "@mark1russell7/text";
import type { LogFields, LogLevel } from "@mark1russell7/service";
import { supervisorEntry } from "./loop-notice.ts";
import { foreignLinks, readLive, readPackageLinks, SLOT_NAMES, swapLink, type SlotName, type Slots } from "./slots.ts";

/** The name of the swap record, in the folder of the host. */
export const SWAP_FILE = "swap.json";

/** The name of the count of the stops after the last swap, in the folder of the host (AL-246). */
export const SWAP_COUNT_FILE = "swap-count.json";

/** The count of stops with no ready start after a swap that swaps back. */
export const SWAP_BACK_STOPS = 3;

/** The time after a swap in which the first stop of a swap back comes. */
export const SWAP_BACK_SPAN: Duration = 60 * 60_000;

/** The file of the event types in a slot. */
export const EVENTS_FILE = "packages/runtime/src/events.ts";

/** The record of the last swap. */
export interface SwapRecord {
  readonly format: 1;
  /** The slot that was live before the swap. */
  readonly from: SlotName;
  /** The slot that the swap made live. */
  readonly to: SlotName;
  /** The time of the swap, as an ISO text. */
  readonly at: string;
  /** The event types of slot `to` that slot `from` does not know. The value `null` tells that a list did not read. */
  readonly newTypes: readonly string[] | null;
  /** The time of the swap back, as an ISO text. */
  readonly back?: string;
}

/** This function gives the text of a swap record. */
export const swapRecordText = (record: SwapRecord): string => `${JSON.stringify(record, null, 2)}\n`;

const isSlot = (value: unknown): value is SlotName => SLOT_NAMES.some((name) => name === value);

/** This function reads a swap record. No text, or a text with a bad form, gives undefined. */
export function parseSwapRecord(text: string | undefined): SwapRecord | undefined {
  if (text === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const { format, from, to, at, newTypes, back } = value as Record<string, unknown>;
  if (format !== 1 || !isSlot(from) || !isSlot(to) || from === to || typeof at !== "string" || Number.isNaN(Date.parse(at))) return undefined;
  const types = newTypes === null ? null : Array.isArray(newTypes) && newTypes.every((type): type is string => typeof type === "string") ? newTypes : undefined;
  if (types === undefined) return undefined;
  if (back !== undefined && (typeof back !== "string" || Number.isNaN(Date.parse(back)))) return undefined;
  return { format: 1, from, to, at, newTypes: types, ...(back === undefined ? {} : { back }) };
}

/**
 * This function reads the list `EVENT_TYPES` from the text of `events.ts`. A text with no such list gives undefined. A gate
 * test pins the read of the present file to the list itself.
 */
export function eventTypesOf(text: string | undefined): readonly string[] | undefined {
  if (text === undefined) return undefined;
  const match = /export const EVENT_TYPES\b[^=]*=\s*\[([^\]]*)\]/u.exec(text);
  if (match?.[1] === undefined) return undefined;
  const types = [...match[1].matchAll(/"([^"]+)"/gu)].map((each) => each[1] ?? "");
  return types.length === 0 ? undefined : types;
}

/** This function gives the types of `to` that `from` does not have, or `null` when one of the two lists did not read. */
export function newEventTypes(from: readonly string[] | undefined, to: readonly string[] | undefined): readonly string[] | null {
  if (from === undefined || to === undefined) return null;
  return to.filter((type) => !from.includes(type));
}

/** One entry of the log of the group that the rule reads: a stop with its exit code, or a ready start. */
export type SwapBackEntry = { readonly kind: "stop"; readonly code: number | null } | { readonly kind: "ready" };

/** This function gives the entry of a line of the log of the group (`supervisorEntry`), or undefined for each other line. */
export function swapBackEntry(level: LogLevel, message: string, fields: LogFields): SwapBackEntry | undefined {
  const entry = supervisorEntry(level, message, fields, 0);
  if (entry === undefined) return undefined;
  if (entry.kind === "ready") return { kind: "ready" };
  const code = fields["code"];
  return { kind: "stop", code: typeof code === "number" ? code : null };
}

/** The count of the entries after a swap: the stops, a ready start, and the time of the first stop. */
export interface SwapCount {
  readonly stops: number;
  readonly ready: boolean;
  /** The time of the first counted stop, in milliseconds of the wall clock. */
  readonly firstStop?: number;
}

/** This function gives the text of the count file for the swap at `at`. */
export const swapCountText = (at: string, count: SwapCount): string => `${JSON.stringify({ format: 1, at, ...count }, null, 2)}\n`;

/** This function reads the count file. A text of another swap, no text, or a text with a bad form gives a count of 0. */
export function parseSwapCount(text: string | undefined, at: string): SwapCount {
  const none: SwapCount = { stops: 0, ready: false };
  if (text === undefined) return none;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return none;
  }
  if (typeof value !== "object" || value === null) return none;
  const { format, at: of, stops, ready, firstStop } = value as Record<string, unknown>;
  if (format !== 1 || of !== at || typeof stops !== "number" || !Number.isInteger(stops) || stops < 0 || typeof ready !== "boolean") return none;
  if (firstStop !== undefined && (typeof firstStop !== "number" || !Number.isFinite(firstStop))) return none;
  return { stops, ready, ...(firstStop === undefined ? {} : { firstStop }) };
}

/** The step of the rule after one entry: nothing, a swap back, or one line that tells why no swap back goes. */
export type SwapBackStep = { readonly kind: "none" } | { readonly kind: "back" } | { readonly kind: "refuse"; readonly reason: string };

/**
 * This function gives the step of the rule. Its inputs are a swap record, the count of the entries after the swap and the
 * time of the last entry. A swap back needs `SWAP_BACK_STOPS` stops, no ready start, a first stop in `SWAP_BACK_SPAN` and no
 * new event type. A count with no time of its first stop takes the time of the last entry.
 */
export function swapBackStep(record: SwapRecord | undefined, count: SwapCount, now: number): SwapBackStep {
  if (record === undefined || record.back !== undefined || count.ready || count.stops < SWAP_BACK_STOPS) return { kind: "none" };
  if ((count.firstStop ?? now) - Date.parse(record.at) > SWAP_BACK_SPAN) return { kind: "none" };
  if (record.newTypes === null) return { kind: "refuse", reason: "the event types of the two slots did not read" };
  if (record.newTypes.length > 0) return { kind: "refuse", reason: `slot ${record.to} adds the event types ${record.newTypes.join(", ")}, and the old code skips them` };
  return { kind: "back" };
}

/** The ports of the watch of the swap back. */
export interface SwapBackOptions {
  /** The folder of the host files. */
  readonly hostFolder: string;
  /** The live path and the slots. */
  readonly slots: Slots;
  /** The wall clock. */
  readonly wall: () => number;
  /** The output of one line of the supervisor. */
  readonly line: (text: string) => void;
  /** The deploy lock around the work. The default runs the work with no lock. */
  readonly locked?: (work: () => Promise<void>) => Promise<void>;
  /** The change of the live link. The default is `swapLink`. */
  readonly swap?: (live: string, target: string) => Promise<void>;
  /** The platform. The default is the platform of the process. */
  readonly platform?: NodeJS.Platform;
}

/** The watch of the swap back: it takes each entry of the log of the group, and it acts after the entry. */
export interface SwapBackWatch {
  entry(entry: SwapBackEntry): void;
  /** This promise ends after the work of each entry so far. */
  settled(): Promise<void>;
}

/**
 * The longest wait of a start of the runtime for the swap back (AL-252). The swap back waits for the lock of the deploys, and a
 * deploy holds that lock for minutes. After this time the start goes on, with the code that the link names at that time.
 */
export const SWAP_BACK_START_LIMIT = { value: 60, unit: "s" } as const;

/**
 * This function gives the hook before each start of the runtime (AL-252). The hook waits for the work of each entry of the
 * watch so far. On 2026-11-29 the next start came 2.5 s after the third stop, before the swap back, and it started the bad code.
 */
export function startAfterSwapBack(watch: () => SwapBackWatch | undefined): () => Promise<void> {
  return async () => {
    await watch()?.settled();
  };
}

/** This function makes the watch of the swap back. The work of the entries goes in sequence. */
export function swapBackWatch(options: SwapBackOptions): SwapBackWatch {
  const path = join(options.hostFolder, SWAP_FILE);
  const countPath = join(options.hostFolder, SWAP_COUNT_FILE);
  const platform = options.platform ?? process.platform;
  const locked = options.locked ?? ((work: () => Promise<void>) => work());
  const swap = options.swap ?? ((live: string, target: string) => swapLink(live, target, platform));
  // The line of a refusal goes one time for each swap in one supervisor.
  let refusedAt: string | undefined;
  let queue: Promise<void> = Promise.resolve();

  const readSwapFile = async (): Promise<SwapRecord | undefined> => parseSwapRecord(await readFile(path, "utf8").catch(() => undefined));

  const back = async (record: SwapRecord, count: SwapCount): Promise<void> => {
    await locked(async () => {
      // The record and the link read again in the lock. Another swap after the stops gives a new record.
      const now = await readSwapFile();
      if (now === undefined || now.at !== record.at || now.back !== undefined) return;
      const live = await readLive(options.slots, platform);
      if (live.kind !== "link" || live.slot !== record.to) {
        options.line(`The supervisor does not swap back: the live path does not name slot ${record.to} now.`);
        return;
      }
      const foreign = foreignLinks(options.slots[record.from], await readPackageLinks(options.slots[record.from]), platform);
      if (foreign.length > 0) {
        options.line(`The supervisor does not swap back: slot ${record.from} has ${String(foreign.length)} package links outside its folder.`);
        return;
      }
      await swap(options.slots.live, options.slots[record.from]);
      await writeFileAtomic(path, swapRecordText({ ...now, back: new Date(options.wall()).toISOString() }));
      options.line(
        `The runtime stopped ${String(count.stops)} times after the swap to slot ${record.to} at ${record.at}, with no ready start. ` +
          `The supervisor swapped the live path back to slot ${record.from}, thus the next start runs the old code. Read \`deploy.ts status\`.`,
      );
    });
  };

  const work = async (entry: SwapBackEntry, wall: number): Promise<void> => {
    const record = await readSwapFile();
    if (record === undefined || record.back !== undefined) return;
    if (wall < Date.parse(record.at) || (entry.kind === "stop" && entry.code === 0)) return;
    const before = parseSwapCount(await readFile(countPath, "utf8").catch(() => undefined), record.at);
    const count: SwapCount =
      entry.kind === "ready" ? { ...before, ready: true } : { ...before, stops: before.stops + 1, firstStop: before.firstStop ?? wall };
    await writeFileAtomic(countPath, swapCountText(record.at, count));
    const step = swapBackStep(record, count, wall);
    if (step.kind === "refuse" && refusedAt !== record.at) {
      refusedAt = record.at;
      options.line(`The runtime stopped ${String(count.stops)} times after the swap to slot ${record.to}, with no ready start. The supervisor does not swap back, because ${step.reason}. A swap back is a rollback: the call of the operator.`);
    }
    if (step.kind === "back") await back(record, count);
  };

  return {
    entry(entry) {
      const wall = options.wall();
      queue = queue.then(() => work(entry, wall)).catch((error: unknown) => {
        options.line(`The watch of the swap back failed: ${errorMessage(error)}`);
      });
    },
    settled: () => queue,
  };
}
