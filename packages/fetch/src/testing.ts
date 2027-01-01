/** The pace of a test of a source: one host scheduler on a clock that moves at once. Only tests import this entry. */

import type { Instant } from "@mark1russell7/alerts";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { HostScheduler } from "polite-crawler/politeness";

import type { RequestPace } from "./pace.ts";

/** The pace of a test and its clock. */
export interface TestPace {
  readonly pace: RequestPace;
  readonly now: () => Instant;
  /** This function moves the clock forward, for example for the time of an answer. */
  readonly move: (ms: number) => void;
}

/** This function makes the pace of a test for one host. Each wait of the scheduler moves the clock at once, so no test waits. */
export function testPace(start: Instant): TestPace {
  const clock = fakeWallClock(start);
  const now = (): Instant => clock.now();
  const scheduler = new HostScheduler({ now, sleep: async (ms) => clock.block(ms) }, 1);
  return { pace: { scheduler, now }, now, move: (ms) => clock.block(ms) };
}
