/**
 * This module keeps the measured ages of the canary checks of each source (AL-207). The live limit of an age check reads them.
 * The ages are in a window of values (`openValueWindow`): a small file in the private folder keeps them across starts. A
 * write goes at most once in each `CANARY_AGES_SAVE_EVERY`, and at the close.
 */
import { CANARY_AGE_WINDOW, type Duration, type Instant, type SourceId } from "@mark1russell7/alerts";
import { z } from "zod";
import { openValueWindow, VALUE_WINDOW_SAVE_EVERY } from "./value-window.ts";

/** The name of the file of the ages in the private folder. */
export const CANARY_AGES_FILE = "canary-ages.json";

/** The format of the file of the ages. */
export const CANARY_AGES_FORMAT = "alerts-canary-ages/1";

/** The shortest time between two writes of the file. A crash loses the ages of this time at most. */
export const CANARY_AGES_SAVE_EVERY: Duration = VALUE_WINDOW_SAVE_EVERY;

/** The measured ages of the canary checks of each source. */
export interface CanaryAges {
  /** This function gives the ages of one source, the oldest first. */
  readonly ages: (source: SourceId) => readonly Duration[];
  /** This function adds the age of one check. Past the window, the oldest age goes out. */
  readonly note: (source: SourceId, age: Duration, at: Instant) => void;
  /** This function writes the file when it has new ages. */
  readonly close: () => void;
}

/** The options of `openCanaryAges`. */
export interface CanaryAgesOptions {
  /** The most ages of one source. The default is `CANARY_AGE_WINDOW`. */
  readonly window?: number;
  /** The shortest time between two writes. The default is `CANARY_AGES_SAVE_EVERY`. */
  readonly saveEvery?: Duration;
  /** The store gives each problem of the file to this function. Then the store starts empty, or it keeps the ages in memory. */
  readonly onBad?: (problem: string) => void;
}

/**
 * This function opens the ages of the file at `path`. A file that is not there gives no ages. A broken file gives no ages,
 * and the next write replaces it. Without a path, the store keeps the ages in memory only.
 */
export function openCanaryAges(path: string | undefined, options: CanaryAgesOptions = {}): CanaryAges {
  const { values, note, close } = openValueWindow(path, { file: CANARY_AGES_FILE, format: CANARY_AGES_FORMAT, field: "ages", value: z.number().nonnegative(), window: CANARY_AGE_WINDOW }, options);
  return { ages: values, note, close };
}
