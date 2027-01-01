/**
 * The map function of the source of Wikimedia. One observation is the result of one read of the stream. It gives the rate of all the
 * human edits, and one reading for each burst. It gives no report: attention tells that people look at a subject, and not what occurred.
 */

import type { MapResult, Observation, Reading, SourceId } from "@mark1russell7/alerts";
import { arrayOf, numberOf, textOf } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";

/** The id of the source. */
export const SOURCE_ID = "wikimedia-edits" as SourceId;

/** The measure of all the human edits. */
export const EDITS_MEASURE = "human-edits";

/** The series of the measure `human-edits`. */
export const EDITS_SERIES = "wikipedia";

/** The measure of the bursts. Each series is an item of Wikidata. */
export const BURST_MEASURE = "edit-burst";

/** One burst in an observation. The rates are in edits for each hour. */
export interface Burst {
  readonly item: string;
  readonly label: string;
  readonly edits: number;
  readonly editors: number;
  readonly languages: number;
  readonly perHour: number;
  readonly normal: number;
}

/** The body of one observation. It holds no name of an editor. */
export interface ReadBody {
  /** The time of the last event of the read. */
  readonly at: number;
  /** The time that the read covers, in minutes. */
  readonly minutes: number;
  /** The count of the human edits of articles in the read. */
  readonly edits: number;
  /** The count of all the events of the read. */
  readonly events: number;
  /** The bytes of the read, after the content coding. */
  readonly bytes: number;
  /** Why the read ended. The value `taken` tells that the read reached the present. */
  readonly end: string;
  /** The error that ended the read, when one did. */
  readonly cause?: string;
  readonly bursts: readonly Burst[];
}

/** This function reads one burst. */
function readBurst(value: unknown): Burst | undefined {
  const [item, label] = [textOf(value, "item"), textOf(value, "label")];
  const [edits, editors, languages, perHour, normal] = [numberOf(value, "edits"), numberOf(value, "editors"), numberOf(value, "languages"), numberOf(value, "perHour"), numberOf(value, "normal")];
  if (item === undefined || label === undefined || edits === undefined || editors === undefined || languages === undefined || perHour === undefined || normal === undefined) return undefined;
  return { item, label, edits, editors, languages, perHour, normal };
}

/** This function maps one observation. It does not throw. A body that it does not understand gives a fatal problem. */
export function mapObservation(observation: Observation): MapResult {
  let body: unknown;
  try {
    body = JSON.parse(observation.body);
  } catch (error) {
    return { reports: [], problems: [{ path: "", message: `the body is not JSON: ${errorMessage(error)}`, fatal: true }] };
  }
  const [at, minutes, edits, bursts] = [numberOf(body, "at"), numberOf(body, "minutes"), numberOf(body, "edits"), arrayOf(body, "bursts", (value) => value)];
  if (at === undefined || minutes === undefined || minutes <= 0 || edits === undefined || bursts === undefined) {
    return { reports: [], problems: [{ path: "", message: "the observation is not one read of the stream: the format changed", fatal: true }] };
  }
  const base = { source: SOURCE_ID, at, area: { type: "world" }, observation: observation.id } as const;
  const readings: Reading[] = [{ ...base, measure: EDITS_MEASURE, series: EDITS_SERIES, value: edits / minutes }];
  const problems = bursts.flatMap((value, index) => {
    const burst = readBurst(value);
    if (burst === undefined) return [{ path: `bursts/${String(index)}`, message: "the entry is not one burst", fatal: false }];
    readings.push({ ...base, measure: BURST_MEASURE, series: burst.item, value: burst.perHour, expected: burst.normal });
    return [];
  });
  return { reports: [], readings, problems };
}
