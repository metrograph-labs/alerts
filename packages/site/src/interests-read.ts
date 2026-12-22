/**
 * The read of the interests from the alert runtime on this computer: the rows of the interest graph of each person.
 * The local page gives the fetch as a parameter, so the tests give a fake fetch. The path has no host, so the read
 * stays on the origin of the page.
 */

import { INTERESTS_FORMAT, interestsPayloadSchema, type InterestsPayload } from "@mark1russell7/alerts";
import { readRoute, type Get, type RouteFacts, type RouteRead } from "./route-read.ts";

/** The path of the interests route of the runtime. */
export const INTERESTS_PATH = "/interests";

/**
 * The result of one read: the interests, no route, or the words of the failure. A runtime of an older version has no
 * interests route. Then the page tells that this runtime gives no interests.
 */
export type InterestsRead = RouteRead<InterestsPayload>;

const SOURCE_TEXT = "The panel of the interests reads them from the alert runtime on this computer.";

/** The words of the page when the runtime gives interests of a different format. */
export const OTHER_INTERESTS_TEXT = `${SOURCE_TEXT} The runtime has a different version of the interests. Start the runtime of the version of this page.`;

const FACTS: RouteFacts<InterestsPayload> = {
  source: SOURCE_TEXT,
  format: INTERESTS_FORMAT,
  other: OTHER_INTERESTS_TEXT,
  noun: "a list of interests",
  check: (data) => {
    const result = interestsPayloadSchema.safeParse(data);
    return result.success ? result.data : undefined;
  },
};

/**
 * This function reads the interests from the runtime once. A status 404 tells that the runtime has no interests route.
 * Each other failure gives a text for the reader. The schema of the core examines each part of the answer.
 */
export const readInterests = (get: Get): Promise<InterestsRead> => readRoute(get, INTERESTS_PATH, FACTS);
