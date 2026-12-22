/**
 * This module keeps the last measured values of each source in a small file of the private folder: a window of values, the
 * oldest first. The values are not events of the log, thus the fold state and the snapshot key do not change. A write goes
 * at most once in each save time, and at the close.
 */
import { readFileSync } from "node:fs";
import type { Duration, Instant, SourceId } from "@mark1russell7/alerts";
import { writeFileAtomicSync } from "@procedures/fs/files";
import { z } from "zod";

/** The shortest time between two writes of the file. A crash loses the values of this time at most. */
export const VALUE_WINDOW_SAVE_EVERY: Duration = 10 * 60_000;

/** The windows of the values of each source. */
export interface ValueWindow<T> {
  /** This function gives the values of one source, the oldest first. */
  readonly values: (source: SourceId) => readonly T[];
  /** This function adds one value at an instant. Past the window, the oldest value goes out. A bad value is not added. */
  readonly note: (source: SourceId, value: T, at: Instant) => void;
  /** This function writes the file when it has new values. */
  readonly close: () => void;
}

/** The options of the windows that a caller can change. */
export interface ValueWindowOptions {
  /** The most values of one source. */
  readonly window?: number;
  /** The shortest time between two writes. The default is `VALUE_WINDOW_SAVE_EVERY`. */
  readonly saveEvery?: Duration;
  /** The store gives each problem of the file to this function. Then it starts empty, or it keeps the values in memory. */
  readonly onBad?: (problem: string) => void;
}

/** The shape of the file of one kind of value. */
export interface ValueWindowKind<T> {
  /** The name of the file, for the text of a problem. */
  readonly file: string;
  /** The value of the field `format` of the file. */
  readonly format: string;
  /** The field of the file that holds the values, for example `ages`. The text of a problem has this word too. */
  readonly field: string;
  /** The schema of one value. */
  readonly value: z.ZodType<T>;
  /** The most values of one source when the options give no window. */
  readonly window: number;
}

/**
 * This function opens the windows of the file at `path`. A file that is not there gives no values. A broken file gives no
 * values, and the next write replaces it. Without a path, the store keeps the values in memory only.
 */
export function openValueWindow<T>(path: string | undefined, kind: ValueWindowKind<T>, options: ValueWindowOptions = {}): ValueWindow<T> {
  const window = options.window ?? kind.window;
  const saveEvery = options.saveEvery ?? VALUE_WINDOW_SAVE_EVERY;
  const values = new Map<string, T[]>(Object.entries(path === undefined ? {} : readValues(path, kind, options.onBad)).map(([source, list]) => [source, list.slice(-window)]));
  let dirty = false;
  let savedAt: Instant | undefined;
  const save = (): void => {
    if (path === undefined || !dirty) return;
    dirty = false;
    try {
      writeFileAtomicSync(path, `${JSON.stringify({ format: kind.format, [kind.field]: Object.fromEntries(values) })}\n`, { mode: 0o600 });
    } catch (error) {
      options.onBad?.(`the file ${kind.file} cannot be written: ${(error as NodeJS.ErrnoException).code ?? "an error"}`);
    }
  };
  return {
    values: (source) => values.get(source) ?? [],
    note: (source, value, at) => {
      if (!kind.value.safeParse(value).success) return;
      const list = values.get(source) ?? [];
      list.push(value);
      if (list.length > window) list.splice(0, list.length - window);
      values.set(source, list);
      dirty = true;
      // The first note of a start sets the time, thus a start writes no file before `saveEvery`.
      savedAt ??= at;
      if (at - savedAt < saveEvery) return;
      savedAt = at;
      save();
    },
    close: save,
  };
}

// The values of the file, by source. A file that is not there or is broken gives no values.
function readValues<T>(path: string, kind: ValueWindowKind<T>, onBad: ValueWindowOptions["onBad"]): Readonly<Record<string, T[]>> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") onBad?.(`the file ${kind.file} cannot be read: ${(error as NodeJS.ErrnoException).code ?? "an error"}`);
    return {};
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    onBad?.(`the file ${kind.file} is not JSON`);
    return {};
  }
  const head = z.object({ format: z.literal(kind.format), [kind.field]: z.unknown() }).safeParse(value);
  const values = z.record(z.string(), z.array(kind.value)).safeParse(head.success ? head.data[kind.field] : undefined);
  if (!values.success) {
    onBad?.(`the file ${kind.file} is not a file of ${kind.field}`);
    return {};
  }
  return values.data;
}
