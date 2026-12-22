/**
 * This module keeps a standby of the host out of the liveness probe of the runtime. In a standby, the runtime gets no
 * processor time, thus it does not answer. Such a runtime does not hang, and a restart costs a slow start at the wake.
 *
 * The supervisor sleeps with the runtime. Thus the time between two of its probes tells the standby:
 * - On Windows, the monotonic clock continues in a standby. The next probe then ends much later than its interval.
 * - On Linux and macOS, the monotonic clock stops in a sleep. The wall clock then moves past the monotonic clock.
 *
 * A late probe with no step of the wall clock on Linux is a stall of the host, not a sleep. The stall excuse of the
 * liveness probe (`host.ts`) handles it, with a limit on the excused failures.
 */
import { valueIn, type Quantity } from "@mark1russell7/quantity";
import type { HostPorts, NetPort } from "@mark1russell7/service/host";

/** A span between two probes that is longer than the plan by more than this time is a standby, in milliseconds. */
export const STANDBY_ABOVE_MS = 10_000;

/** After a wake, the runtime reads its memory back from the disk. A failure in this time after the wake does not count, in milliseconds. */
export const WAKE_GRACE_MS = 60_000;

/** The options of the net port that knows a standby. */
export interface StandbyOptions {
  /** This text is the platform, as `process.platform` gives it. */
  readonly platform: string;
  /** This function gives the monotonic time in milliseconds. */
  readonly mono: () => number;
  /** This function gives the time of the wall clock in milliseconds. */
  readonly wall: () => number;
  /** This text is the address of the liveness probe. Only its failures get the excuse. */
  readonly liveness: string;
  /** This time is the interval of the liveness probe, in milliseconds. */
  readonly interval: number;
  /** This function writes one line to the log of the supervisor. */
  readonly line: (text: string) => void;
}

/** The two clocks at the end of a probe. */
interface Mark {
  readonly mono: number;
  readonly wall: number;
}

/**
 * This function gives the length of the standby between two marks in milliseconds, or 0 when there was none. `plan` is the
 * longest time between the two marks on a host that does not sleep.
 */
export function standbyBetween(before: Mark, after: Mark, plan: number, platform: string): number {
  const span = after.mono - before.mono;
  // A backward step of the wall clock is a correction of the clock, not a sleep.
  const step = after.wall - before.wall - span;
  const late = platform === "win32" ? span - plan : 0;
  const longest = Math.max(step, late);
  return longest > STANDBY_ABOVE_MS ? longest : 0;
}

/**
 * This function gives a net port that excuses each failed liveness probe across a standby, and each one in the
 * `WAKE_GRACE_MS` after it. The port answers 200 for such a probe, thus the failures before the standby do not count
 * either. A runtime that hangs fails again after the grace, and the supervisor then stops it.
 *
 * The first excused failure of a standby writes a line. The first probe that counts again writes a line with the number
 * of the excused failures. Thus a night of short wakes does not fill the log.
 */
export function standbyNet(net: NetPort, options: StandbyOptions): NetPort {
  const { platform, mono, wall, liveness, interval, line } = options;
  let mark: Mark | undefined;
  let graceEnd = Number.NEGATIVE_INFINITY;
  let excused = 0;
  return {
    ...net,
    httpStatus: async (url, timeout) => {
      const status = await net.httpStatus(url, timeout);
      const before = mark;
      const now: Mark = { mono: mono(), wall: wall() };
      mark = now;
      // The time before a readiness probe can be a restart or a hold. Thus only a liveness probe measures a standby.
      if (url !== liveness) return status;
      const slept = before === undefined ? 0 : standbyBetween(before, now, interval + timeout, platform);
      if (slept > 0) graceEnd = now.mono + WAKE_GRACE_MS;
      if (status !== 200 && now.mono < graceEnd) {
        excused += 1;
        if (excused === 1) line(`The runtime did not answer its liveness probe across a standby of the host${slept > 0 ? ` of ${String(Math.round(slept / 1000))} s` : ""}. The failure does not count.`);
        return 200;
      }
      if (excused > 0 && now.mono >= graceEnd) {
        line(`The standby of the host ended. ${String(excused)} failed liveness ${excused === 1 ? "probe" : "probes"} of the runtime did not count.`);
        excused = 0;
      }
      return status;
    },
  };
}

/**
 * This function gives the ports of the supervisor with the net port that knows a standby. `liveness` is the liveness probe
 * of `hostGroup`: its address and its interval. The caller gives it, thus this module imports no code of the supervisor.
 */
export const standbyPorts = (ports: HostPorts, liveness: { readonly url: string; readonly interval: Quantity }, line: (text: string) => void): HostPorts => ({
  ...ports,
  net: standbyNet(ports.net, {
    platform: ports.platform,
    mono: () => ports.clock.now(),
    wall: ports.wall,
    liveness: liveness.url,
    interval: valueIn(liveness.interval, "ms"),
    line,
  }),
});
