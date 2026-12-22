/**
 * The read of the health from the alert runtime on this computer. The local page gives the fetch as a parameter, so
 * the tests give a fake fetch. The path has no host, so the read stays on the origin of the page.
 */

import { HEALTH_FORMAT, healthPayloadSchema, type HealthPayload } from "@mark1russell7/alerts";
import { readRoute, type Get, type RouteFacts, type RouteRead } from "./route-read.ts";

/** The path of the health route of the runtime. */
export const HEALTH_PATH = "/health";

/**
 * The result of one read: the health, no route, or the words of the failure. A runtime with no health function has no
 * health route. Then the page tells that this runtime gives no health.
 */
export type HealthRead = RouteRead<HealthPayload>;

const SOURCE_TEXT = "The panel of the sources reads the health from the alert runtime on this computer.";

/** The words of the page when the runtime gives a health of a different format. */
export const OTHER_HEALTH_TEXT = `${SOURCE_TEXT} The runtime has a different version of the health. Start the runtime of the version of this page.`;

const FACTS: RouteFacts<HealthPayload> = {
  source: SOURCE_TEXT,
  format: HEALTH_FORMAT,
  other: OTHER_HEALTH_TEXT,
  noun: "a health",
  check: (data) => {
    const result = healthPayloadSchema.safeParse(data);
    return result.success ? result.data : undefined;
  },
};

/**
 * This function reads the health from the runtime once. A status 404 tells that the runtime has no health route.
 * Each other failure gives a text for the reader. The schema of the core examines each part of the answer.
 */
export const readHealth = (get: Get): Promise<HealthRead> => readRoute(get, HEALTH_PATH, FACTS);
