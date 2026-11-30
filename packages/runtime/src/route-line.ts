/**
 * The route line of a copy from the heap limit of its process (AL-249).
 *
 * A route is one live incident for one person. The heap of a start grows with the count of the routes, and a start fails all
 * at once at the heap limit. Thus the line of a copy is a step function of its heap limit, with no slope between two points.
 */
import { getHeapStatistics } from "node:v8";
import { ROUTE_LIMIT } from "./runtime.ts";

/** One measured point of the route line (format `capacity-line/1`). */
export interface RoutePoint {
  /** The heap limit of the measured process, in bytes. */
  readonly ceiling: number;
  /** The largest count of routes that started with each heap peak at 0.8 of the limit or less. */
  readonly hold: number;
  /** The first count of routes with a failed start. */
  readonly fail: number;
}

/**
 * The measured points of the route line, in the order of their `ceiling`. The capacity project measured them.
 *
 * The points come from the repository `metrograph-labs/capacity`, the file `packages/capacity/limits/alerts-routes.line.json`,
 * the commit `9fda98f0b9dfeb5cc99b4922064a3c11632bf4be`, the format `capacity-line/1`. The capacity package is not on npm.
 * The capacity package is private. The item CAP-116 of the capacity project gives the end of this copy: a published form of
 * the line, or a check that compares this copy with the file. Until then, capacity sends each new line to the owner.
 */
export const ROUTE_POINTS: readonly RoutePoint[] = [
  { ceiling: 556_269_568, hold: 60_480, fail: 68_000 },
  { ceiling: 1_174_405_120, hold: 183_000, fail: 201_600 },
  { ceiling: 2_348_810_240, hold: 408_000, fail: 458_000 },
];

/** The route line of one copy. */
export interface RouteLine {
  /** The heap limit of the process of the copy, in bytes. */
  readonly heapLimit: number;
  /** The count of the routes at which the view opens the line `system.store.routes`. */
  readonly limit: number;
  /** The measured point of the limit. A heap limit below the lowest `ceiling` has no point, and its limit is `ROUTE_LIMIT`. */
  readonly point?: RoutePoint;
}

/**
 * This function gives the route line of a heap limit in bytes. The line is the `hold` of the highest point with a `ceiling` at
 * the heap limit or less. A heap limit below the lowest `ceiling` keeps the fixed line `ROUTE_LIMIT`, and the start continues.
 */
export function routeLine(heapLimit: number, points: readonly RoutePoint[] = ROUTE_POINTS): RouteLine {
  let point: RoutePoint | undefined;
  for (const candidate of points) if (candidate.ceiling <= heapLimit && (point === undefined || candidate.ceiling > point.ceiling)) point = candidate;
  return point === undefined ? { heapLimit, limit: ROUTE_LIMIT } : { heapLimit, limit: point.hold, point };
}

/**
 * This function gives the line of the start log for a route line. The owner of the copy sends the bytes to the capacity project.
 * A route line with no measured point is a warning: no run measured a route count at that heap limit.
 */
export function routeLineText(line: RouteLine): { readonly warn: boolean; readonly text: string } {
  const heap = `The heap limit of this process is ${String(line.heapLimit)} bytes`;
  if (line.point === undefined) {
    return { warn: true, text: `${heap}, and the capacity line has no point for it. The route line of this copy stays at ${String(line.limit)} routes, with no measurement.` };
  }
  return { warn: false, text: `${heap}. The route line of this copy is ${String(line.limit)} routes, from the point at ${String(line.point.ceiling)} bytes.` };
}

/** This function gives the heap limit of this process in bytes, from `heap_size_limit` of V8. */
export function processHeapLimit(): number {
  return getHeapStatistics().heap_size_limit;
}
