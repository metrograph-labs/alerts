import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { jointDownTime, uptimeEvents, uptimeRead, JOINT_LIMIT, type Flip } from "./joint.ts";
import { UPTIME_FLIP_EVENT, uptimeLogRecords } from "./telemetry.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// A made-up day. No real check or time of an outage.
const T0 = Date.UTC(2026, 5, 2, 0);
const WINDOW = DAY;

/** One state record of the sink: the state of the check from its time to the next record. */
interface State {
  readonly timeMs: number;
  readonly up: boolean;
}

/**
 * The down time of a check in the window from `startMs` to `endMs`, from the state records in the order of their times. It
 * has the rule of `measureStates` of `@mark1russell7/otel-sink`, with no limit of the gap. This package does not depend on the sink.
 */
function measureStates(records: readonly State[], startMs: number, endMs: number): number {
  const before = records.filter((record) => record.timeMs < endMs);
  let bad = 0;
  for (const [index, record] of before.entries()) {
    const from = Math.max(record.timeMs, startMs);
    const to = Math.min(before[index + 1]?.timeMs ?? endMs, endMs);
    if (to > from && !record.up) bad += to - from;
  }
  return bad;
}

/**
 * The runtime reads the flips each hour. Each read writes the events of the new flips and the event of the shares, as
 * `followUptime` of the runtime. The sink keeps the flip records in the order of their times. The order of the writes breaks a tie.
 * At each read, the down time of the sink over the window of the read must be the down time of the runtime.
 */
function compareEachRead(flips: readonly Flip[], lag: number, reads: readonly number[]): void {
  const written = new Set<string>();
  const records: State[] = [];
  for (const at of reads) {
    const known = flips.filter((flip) => flip.at <= at);
    const last = known[known.length - 1];
    const input = { flips: known, status: last === undefined || last.up ? "up" : "down", lag, at, window: WINDOW };
    const read = uptimeRead(input);
    const events = uptimeEvents({ ...read, at, limit: JOINT_LIMIT }, at, "").filter((event) => !written.has(event.id));
    for (const event of events) written.add(event.id);
    for (const record of uptimeLogRecords(events)) {
      if (record.eventName !== UPTIME_FLIP_EVENT) continue;
      records.push({ timeMs: Number(record.timestamp), up: record.attributes?.["alerts.uptime.state"] === "up" });
    }
    const sorted = records.map((record, index) => ({ record, index })).sort((a, b) => a.record.timeMs - b.record.timeMs || a.index - b.index).map(({ record }) => record);
    expect(measureStates(sorted, at - WINDOW, at), `the read at ${new Date(at).toISOString()}`).toBe(jointDownTime(input).down);
  }
}

// The hours of the reads: one day before the flips, so that the window start of each read passes over the day of the flips.
const READS = Array.from({ length: 2 * 24 }, (_, index) => T0 + (index + 1) * HOUR);

describe("the down time of the flip records in the sink", () => {
  it("is the down time of the runtime: the down record starts at the last ping, not at the flip", () => {
    // The check misses its pings from 10:00. With a period and a grace of 15 minutes, it goes down at 10:15. It comes up at 11:00.
    const flips = [{ at: T0 + 10 * HOUR + 15 * MINUTE, up: false }, { at: T0 + 11 * HOUR, up: true }];
    compareEachRead(flips, 15 * MINUTE, READS);
    const read = uptimeRead({ flips, status: "up", lag: 15 * MINUTE, at: T0 + 12 * HOUR, window: WINDOW });
    expect(read.down).toBe(HOUR);
  });

  it("gives the state of the window start by the span of the runtime, also in the lag before a down flip", () => {
    // The window start of the read at 10:05 on the next day is 10:05, in the lag before the down flip at 10:15.
    const flips = [{ at: T0 + 10 * HOUR + 15 * MINUTE, up: false }, { at: T0 + 11 * HOUR, up: true }];
    const at = T0 + DAY + 10 * HOUR + 5 * MINUTE;
    expect(uptimeRead({ flips, status: "up", lag: 15 * MINUTE, at, window: WINDOW }).windowStart).toEqual({ at: at - WINDOW, up: false });
    compareEachRead(flips, 15 * MINUTE, [...READS.slice(0, 24), at, T0 + 2 * DAY]);
  });

  it("is the down time of the runtime for each day of flips, lag and hour of the reads", () => {
    const day = fc
      .uniqueArray(fc.integer({ min: 0, max: 24 * 60 - 1 }), { maxLength: 10 })
      .chain((minutes) => fc.tuple(fc.constant([...minutes].sort((a, b) => a - b)), fc.array(fc.boolean(), { minLength: minutes.length, maxLength: minutes.length })));
    fc.assert(
      fc.property(day, fc.integer({ min: 0, max: 120 }), fc.integer({ min: 0, max: 59 }), ([minutes, ups], lag, offset) => {
        const flips = minutes.map((minute, index) => ({ at: T0 + minute * MINUTE, up: ups[index] ?? true }));
        compareEachRead(flips, lag * MINUTE, READS.map((at) => at + offset * MINUTE));
      }),
    );
  });
});
