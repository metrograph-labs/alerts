/**
 * The read of the history from the alert runtime on this computer, with `readRoute`. The page keeps the histories
 * between two reads.
 */

import { addHistory, HISTORY_FORMAT, NO_HISTORIES, type Histories, type HistoryPayload } from "@mark1russell7/alerts";
import { isIncidentPayload, readChanges, readRoute, sincePath, type Get, type KeptRead, type RouteFacts, type RouteRead } from "./route-read.ts";

/** The path of the history route of the runtime. */
export const HISTORY_PATH = "/history";

/** The result of one read. With no history route, the page shows the live map with no time scrubber. */
export type HistoryRead = RouteRead<HistoryPayload>;

const SOURCE_TEXT = "The time scrubber reads the history from the alert runtime on this computer.";

/** The words of the page when the runtime gives a history of a different format. */
export const OTHER_FORMAT_TEXT = `${SOURCE_TEXT} The runtime has a different version of the history. Start the runtime of the version of this page.`;

const FACTS: RouteFacts<HistoryPayload> = {
  source: SOURCE_TEXT,
  format: HISTORY_FORMAT,
  other: OTHER_FORMAT_TEXT,
  noun: "a history",
  check: (data) => (isIncidentPayload(data, ["codes", "shapes", "places"]) ? (data as unknown as HistoryPayload) : undefined),
};

/** This function gives the path of a read. The value `null` asks for each incident, and a time asks for the incidents with a change at that time or later. */
export const historyPath = (since: number | null): string => sincePath(HISTORY_PATH, since);

/** This function reads the history from the runtime once. */
export const readHistory = (get: Get, since: number | null): Promise<HistoryRead> => readRoute(get, historyPath(since), FACTS);

/** The time between two reads of the whole history, in milliseconds. A read of the whole history drops each incident that left the runtime. */
export const WHOLE_READ_EVERY_MS = 600_000;

/** The result of the reads of one refresh of the page. */
export type HistoriesRead = KeptRead<Histories>;

/** This function reads the changes of the history since the last read, and adds them to the histories of the page (`readChanges`). */
export const readHistories = (get: Get, kept: Histories, whole = false): Promise<HistoriesRead> => readChanges((since) => readHistory(get, since), addHistory, NO_HISTORIES, kept, whole);
