/**
 * The time limit of the requests of a source from its measured request times. A hand limit is one number for all days. A
 * source with a long tail of answer times then fails on each slow day, and no fault is there.
 *
 * The limit is the upper bound of a high quantile of the measured times. The hand limit is the floor, and a multiple of
 * the hand limit is the ceiling. The functions are pure: the same times give the same limit.
 */

import type { Duration, SourceId } from "@mark1russell7/alerts";
import { quantileInterval, quantileSamples } from "@mark1russell7/rigor-statistics";

/** The time of one request. */
export interface RequestTime {
  /** The time from the send to the answer, or to the time limit, in milliseconds. */
  readonly ms: Duration;
  /** The value is `false` when no answer came in the limit. The true time is then longer than `ms`, and it is not known. */
  readonly answered: boolean;
}

/** The measured time of an answer. The value `null` is a request with no answer in its limit. */
export type MeasuredTime = Duration | null;

/** The limits of the requests of all sources. A requester asks for the limit of each request, and gives its time back. */
export interface RequestLimits {
  /** This function gives the limit of the next request of a source. The hand limit is the limit that the source gives. */
  readonly limit: (source: SourceId, hand: Duration) => Duration;
  /** This function takes the time of one request of a source. */
  readonly note: (source: SourceId, time: RequestTime) => void;
}

/** The options of `liveRequestLimit`. */
export interface RequestLimitOptions {
  /** The quantile of the times. The default is the quantile of `REQUEST_LIMITS`. */
  readonly quantile?: number | undefined;
  /** The level of confidence of the upper bound. The default is the level of `REQUEST_LIMITS`. */
  readonly level?: number | undefined;
  /** The longest limit that the caller can use. A hand limit above it stays the limit. The default is no such limit. */
  readonly most?: Duration | undefined;
}

/**
 * The default quantile and level: the upper bound of the 99th percentile of the times, at the level 0.95. The level is exact only for
 * times that do not depend on each other. The times of one server do: a slow hour gives many slow answers. The true level is then
 * lower, and the limit is an estimate with no guarantee. The floor and the ceiling of `liveRequestLimit` hold in each case.
 */
export const REQUEST_LIMITS: { readonly quantile: number; readonly level: number } = { quantile: 0.99, level: 0.95 };

/** The fewest times that give an upper bound at `REQUEST_LIMITS`. */
export const REQUEST_TIMES_NEEDED: number = quantileSamples(REQUEST_LIMITS.quantile, REQUEST_LIMITS.level);

/**
 * The most times of one source that a store keeps. This count is four times `REQUEST_TIMES_NEEDED`. Thus the rank of
 * the bound is below the longest time, and one long time does not set the limit.
 */
export const REQUEST_TIME_WINDOW: number = 4 * REQUEST_TIMES_NEEDED;

/** The longest limit as a multiple of the hand limit. Thus a source that is down does not hold a pass for a long time. */
export const REQUEST_LIMIT_CEILING = 2;

/**
 * This function gives the time limit of the requests of a source from its measured times. The limit is the upper bound of
 * the quantile of the times. With too few times for an upper bound, the limit is the hand limit.
 *
 * - The hand limit is the floor. Thus a measured limit does not add a timeout at any time.
 * - The ceiling is `REQUEST_LIMIT_CEILING` times the hand limit, or `most` when `most` is shorter.
 * - A request with no answer counts as a time above each limit. A limit cuts the tail of the times, and the times below it
 *   do not show the cut. When the bound falls on such a request, the limit is the ceiling.
 * - The limit is a whole number of milliseconds, because a timer takes no fraction. A hand limit with a fraction goes up.
 *
 * @throws RangeError for a hand limit that is not a finite time above 0, and for a `most` that is not a time.
 */
export function liveRequestLimit(times: readonly MeasuredTime[], hand: Duration, options: RequestLimitOptions = {}): Duration {
  const { quantile = REQUEST_LIMITS.quantile, level = REQUEST_LIMITS.level, most = Number.POSITIVE_INFINITY } = options;
  if (!(hand > 0 && hand < Number.POSITIVE_INFINITY)) throw new RangeError(`the hand limit is ${String(hand)}, not a time above 0`);
  if (!(most >= 0)) throw new RangeError(`most is ${String(most)}, not a time`);
  const floor = Math.ceil(hand);
  if (times.length < quantileSamples(quantile, level)) return floor;
  const bound = quantileInterval(times.map((time) => time ?? Number.POSITIVE_INFINITY), quantile, level).high;
  const ceiling = Math.max(floor, Math.floor(Math.min(REQUEST_LIMIT_CEILING * hand, most)));
  return Math.min(Math.max(Math.ceil(bound), floor), ceiling);
}
