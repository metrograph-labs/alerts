/**
 * The hold times of the notices of the alert system itself, as data. In the first night with phone messages, each message told
 * of a short fault of a source or of the program. No message told of a danger. Messages with no use teach a person to ignore
 * the phone.
 *
 * Thus a notice of the system goes to the daily digest first. It goes to the phone when its fault holds for the time of its rule.
 * A notice that tells that a warning cannot go out has the hold time 0, thus it goes to the phone at once.
 *
 * The first rule with a prefix of the kind applies. The configuration can put its own rules before these rules.
 */
import { BALANCE_KIND, CHANNEL_KIND, CLOCK_KIND, COPY_KIND, DRILL_KIND, ESCALATION_KIND, HEALTH_KIND, LIMIT_KIND, LOG_KIND, LOOP_KIND, PLACE_KIND, QUOTA_KIND, REDUNDANCY_KIND, STATUS_KIND } from "./assess.ts";
import type { Duration } from "./contracts.ts";
import { hasKind } from "./kind-prefix.ts";

/** One rule of the hold times of the notices of the system. */
export interface SystemHold {
  /** The kinds of the rule, or their prefixes, for example `system.health`. */
  readonly kinds: readonly string[];
  /**
   * The time that the fault holds before its notice goes to the phone. Before it, the notice goes to the digest only. At 0,
   * the notice goes to the phone at once. With `digest`, the notice does not go to the phone at any time.
   */
  readonly hold: Duration | "digest";
}

/** The parameter of a report in its hold time. Its value is the start of the fault. The report goes to the digest only. */
export const HOLD_PARAMETER = "hold";

/** The hold time of a fault of the system that stops no warning: 1 hour. */
export const SYSTEM_HOLD: Duration = 60 * 60_000;

/** The hold time of a function of the alert chain that stops: 5 minutes, as the hold time of a loss of the coverage. */
export const FUNCTION_HOLD: Duration = 5 * 60_000;

/**
 * The sum of the blocks of the event loop in one hour that goes to the phone: 30 seconds. The supervisor can stop a runtime
 * that gives no answer for that time. A shorter block only delays a warning.
 */
export const BLOCKED_HOLD: Duration = 30_000;

/** The default rules of the hold times, in their order. */
export const DEFAULT_SYSTEM_HOLDS: readonly SystemHold[] = [
  // A warning cannot go out, or it did not reach its person.
  { kinds: [CHANNEL_KIND, `${QUOTA_KIND}.reserve`, `${QUOTA_KIND}.spent`, `${BALANCE_KIND}.empty`, LIMIT_KIND, ESCALATION_KIND], hold: 0 },
  // A person asked for these messages, or they tell of a real warning and not of a fault.
  { kinds: [DRILL_KIND, STATUS_KIND, PLACE_KIND, `${HEALTH_KIND}.observe-life-safety`], hold: 0 },
  { kinds: [`${REDUNDANCY_KIND}.stopped`], hold: FUNCTION_HOLD },
  { kinds: [LOOP_KIND], hold: BLOCKED_HOLD },
  // These notices tell of an event that is over. Thus no time can show that the fault holds.
  { kinds: [CLOCK_KIND, `${LOG_KIND}.recovered`, `${COPY_KIND}.oom`], hold: "digest" },
  { kinds: ["system"], hold: SYSTEM_HOLD },
];

/**
 * This function gives the hold time of a notice: the time of the first rule with a prefix of one of its kinds. With no such rule,
 * it gives 0.
 */
export function systemHoldOf(holds: readonly SystemHold[], ...kinds: readonly string[]): Duration | "digest" {
  return holds.find((rule) => kinds.some((kind) => hasKind(rule.kinds, kind)))?.hold ?? 0;
}
