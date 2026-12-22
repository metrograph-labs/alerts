/**
 * The check-ins of a person (AL-68). The person taps one check-in on a schedule. The interval follows the risk at the
 * places of the person. A missed check-in escalates in steps: the reminders of the person, then a cancel window. Then
 * each chosen contact gets one message with the time of the last check-in.
 *
 * - The schedule and the ladder are data with defaults. `checkInProblems` checks them.
 * - The reminders are an escalation of `escalate`, with the policy of the person for the subject `alerts.checkin`.
 * - A down check-in path is a different event. It gives a new due time to the person, and no message to a contact.
 * - A contact gets a message only after the contact agreed, with a record of the agreement.
 * - `CHECK_IN_MACHINE` is the machine document of one cycle, in the format of `@mark1russell7/algebra`.
 *
 * The functions are pure. They read no clock and no channel. The runtime gives the records, the spans and `now`.
 */
import type { Machine, Transition } from "@mark1russell7/algebra";
import { localTime, nextBoundary } from "@mark1russell7/algebra/clock";
import type { AddressValue, SecretRef } from "./secret-ref.ts";
import { LEVELS } from "./contracts.ts";
import type { ChannelDescriptor, ChannelId, Delivery, Duration, EscalationPolicy, Instant, Level, Message, MessagePress, PersonId, QuietWindow, ReportId } from "./contracts.ts";
import { policyFor } from "./delivery.ts";
import type { DrillConfig } from "./drill.ts";
import { escalate, inQuietWindow, type EscalationPlan, type EscalationSend } from "./escalation.ts";
import { checkInAnchor, messageKey } from "./ids.ts";
import { OPT_IN_WAYS, optInTime, type OptInWay } from "./opt-in.ts";

/**
 * The subject system of the reminder policies of the check-ins. A policy with this subject gives the reminder steps of a
 * check-in. No report has this subject, thus it is not in `REPORT_SYSTEMS`, and a watch of it matches nothing.
 */
export const CHECK_IN_SYSTEM = "alerts.checkin";

/** The versions of the consent words of a contact of a check-in. The site gives the words of each version. */
export const CHECK_IN_WORDS: readonly string[] = ["check-in-contact/1"];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The shortest interval of a schedule: 15 minutes. */
export const CHECK_IN_LEAST: Duration = 15 * MINUTE;

/** The longest interval of a schedule: 7 days. */
export const CHECK_IN_MOST: Duration = 7 * 24 * HOUR;

/**
 * The schedule of a check-in: the interval at each risk. The risk is the highest level of a live incident at the places
 * of the person. `calm` is the interval with no such incident. A level with no entry takes the interval of the level
 * below it, and `notice` takes `calm`.
 */
export interface CheckInSchedule {
  readonly calm: Duration;
  readonly notice?: Duration;
  readonly urgent?: Duration;
  readonly "life-safety"?: Duration;
}

/** The default schedule: each day when it is calm, each 3 hours under an urgent warning, and each hour in a life-safety event. */
export const DEFAULT_CHECK_IN_SCHEDULE: CheckInSchedule = { calm: 24 * HOUR, urgent: 3 * HOUR, "life-safety": HOUR };

/** The times of the ladder of a missed check-in. The steps of the reminders come from the policy of the person. */
export interface CheckInLadder {
  /**
   * The cancel window: the time after the last reminder step, and after the first accepted reminder. A check-in in
   * this time stops the messages to the contacts.
   */
  readonly grace: Duration;
  /** The time from the end of a down span of the check-in path to the new due time. */
  readonly resume: Duration;
}

/** The default ladder: a cancel window of 15 minutes, and 30 minutes after a down span. */
export const DEFAULT_CHECK_IN_LADDER: CheckInLadder = { grace: 15 * MINUTE, resume: 30 * MINUTE };

/** The record of the agreement of a contact. A contact with no valid record gets no message. */
export interface CheckInConsent {
  /** The date and the time of the agreement in UTC, as an ISO 8601 text with seconds: for example `2026-11-17T21:30:00Z`. */
  readonly at: string;
  /** `written` for an agreement in writing, or `spoken` for an agreement in speech. */
  readonly way: OptInWay;
  /** The version of the consent words that the contact agreed to: one of `CHECK_IN_WORDS`. */
  readonly words: string;
}

/** One chosen contact of a check-in. The contact is not a person of the configuration. */
export interface CheckInContactConfig {
  /** The id of the contact in the check-in: 1 to 32 lowercase letters, digits and hyphens. */
  readonly id: string;
  /** The channel of the messages to the contact. */
  readonly channel: ChannelId;
  /** The fields of the address that the channel reads, as the address of a contact of a person. */
  readonly address: Readonly<Record<string, AddressValue>>;
  /** The record of the agreement of the contact. Without it, the contact gets no message. */
  readonly agreed?: CheckInConsent;
}

/**
 * The duress check-in. The person enters the duress code in place of the usual code. The answer and the view are those of
 * a usual check-in. Each contact of the duress list gets a silent message at once.
 */
export interface CheckInDuress {
  /** The secret that holds the duress code. */
  readonly code: SecretRef;
  /** The ids of the contacts that get the duress message. Without the list, each contact gets it. */
  readonly contacts?: readonly string[];
}

/** One check-in of the configuration. */
export interface CheckInConfig {
  /** The id of the check-in: 1 to 32 lowercase letters, digits and hyphens. */
  readonly id: string;
  /** The person who checks in. */
  readonly person: PersonId;
  /** The name of the person in the messages to the contacts. */
  readonly name: string;
  /** The IANA name of the time zone of the times in the messages. */
  readonly zone: string;
  /**
   * True: the runtime sends the plans of the check-in. The default is false: the plan is dry, and the runtime sends
   * nothing. The person approves the design and each contact before a live check-in.
   */
  readonly live?: boolean;
  /**
   * True: the check-in is a drill of the full path, with a test contact who agreed. Each reminder and each message to a
   * contact tells that it is a drill, and the message to a contact asks for no action (AL-68-drill).
   */
  readonly drill?: boolean;
  /**
   * True: the message to a contact asks for an acknowledgment. Only a drill can have it. The message has the level
   * `life-safety`, and it expires after `CHECK_IN_RECEIPT_TIME`. Then the ledger gets the time of the acknowledgment.
   */
  readonly receipt?: boolean;
  /** The schedule. The default is `DEFAULT_CHECK_IN_SCHEDULE`. */
  readonly schedule?: CheckInSchedule;
  /** The times of the ladder. Each field that is absent keeps its default (`DEFAULT_CHECK_IN_LADDER`). */
  readonly ladder?: Partial<CheckInLadder>;
  /** The secret that holds the usual code. With a duress code, each check-in asks for a code, thus the two look the same. */
  readonly code?: SecretRef;
  /**
   * True: a reminder call asks for the code by the keys of the phone. The default is false: a check-in with a code asks for
   * no key, and the person uses the link. The code then goes through the provider of the call, thus each code is 4 to 10 digits.
   */
  readonly keypad?: boolean;
  readonly contacts: readonly CheckInContactConfig[];
  readonly duress?: CheckInDuress;
}

/** One check-in of the person. The log of each copy holds the records. */
export interface CheckInRecord {
  /** The id of the check-in in the configuration. */
  readonly checkIn: string;
  readonly at: Instant;
  /** The channel of the tap, or `ui` for the page. */
  readonly via: ChannelId | "ui";
  /** True: the person entered the duress code. Only the core and the log know it. */
  readonly duress?: true;
}

/** A span of the risk at the places of the person: the level of a live incident from its first route to its end. */
export interface RiskSpan {
  readonly level: Level;
  readonly from: Instant;
  /** The end of the span. Without it, the span is live. */
  readonly to?: Instant;
}

/**
 * A span in which the check-in path was down. Examples are a stopped copy, an intake that did not answer and a dark host.
 * A check-in in the span can be lost, thus no missed check-in comes from it.
 */
export interface DownSpan {
  readonly from: Instant;
  /** The end of the span. Without it, the path is down at this time. */
  readonly to?: Instant;
}

/**
 * The states of one cycle of a check-in.
 *
 * - `waiting`: the check-in is not due.
 * - `reminding`: the check-in is due, and the reminder steps go to the person.
 * - `grace`: each reminder step is due, and the cancel window runs.
 * - `held`: the check-in path is down, or no reminder reached the person. No contact gets a message.
 * - `told`: the contacts got the message of the missed check-in. The reminders continue.
 * - `closed`: a check-in ended the cycle.
 */
export type CheckInState = "waiting" | "reminding" | "grace" | "held" | "told" | "closed";

/** The events of the check-in machine. */
export const CHECK_IN_EVENTS: {
  readonly due: "timer.due";
  readonly last: "timer.last";
  readonly tell: "timer.tell";
  readonly reached: "app.reached";
  readonly down: "app.down";
  readonly up: "app.up";
  readonly checkIn: "app.checkin";
} = { due: "timer.due", last: "timer.last", tell: "timer.tell", reached: "app.reached", down: "app.down", up: "app.up", checkIn: "app.checkin" };

/** The machine document of one cycle of a check-in. `checkInPlan` makes only the transitions of this document. */
export const CHECK_IN_MACHINE: Machine = {
  format: "mark1russell7.machine/1",
  id: "alerts.checkin",
  title: "One cycle of a check-in, from the last check-in to the next check-in",
  layer: "self",
  version: "1",
  sources: [{ ref: "docs/CONTRACTS.md of the alerts repository: the section Check-ins (AL-68)", rung: "derived" }],
  states: {
    waiting: { initial: true, note: "the check-in is not due" },
    reminding: { note: "the check-in is due, and the reminder steps go to the person" },
    grace: { note: "each reminder step is due, and the cancel window runs" },
    held: { note: "the check-in path is down, or no reminder reached the person. No contact gets a message" },
    told: { note: "the contacts got the message of the missed check-in. The reminders continue" },
    closed: { final: true, note: "a check-in ended the cycle" },
  },
  events: {
    "timer.due": { kind: "timer", note: "the due time of the check-in" },
    "timer.last": { kind: "timer", note: "the time of the last reminder step" },
    "timer.tell": { kind: "timer", note: "the end of the cancel window" },
    "app.reached": { kind: "app", note: "the first accepted reminder after a hold" },
    "app.down": { kind: "app", note: "the start of a down span of the check-in path" },
    "app.up": { kind: "app", note: "the end of a down span. The due time moves to the end plus the resume time" },
    "app.checkin": { kind: "app", note: "a check-in of the person, usual or duress" },
  },
  knobs: {
    interval: { key: "CheckInSchedule at the risk level", scope: "check-in", unit: "ms", default: DEFAULT_CHECK_IN_SCHEDULE.calm, note: "the time from the start of the cycle to the due time" },
    last_step: { key: "the time of the last step of the reminder policy", scope: "policy", unit: "ms", default: null },
    grace: { key: "CheckInLadder.grace", scope: "check-in", unit: "ms", default: DEFAULT_CHECK_IN_LADDER.grace, note: "the cancel window" },
    resume: { key: "CheckInLadder.resume", scope: "check-in", unit: "ms", default: DEFAULT_CHECK_IN_LADDER.resume },
  },
  timers: {
    due: { duration: { knob: "interval", unit: "ms" }, arms: ["enter:waiting"], cancels: ["app.checkin", "app.down"], fires: "timer.due", note: "after a down span, the timer is the resume time" },
    last: { duration: { knob: "last_step", unit: "ms" }, arms: ["timer.due"], cancels: ["app.checkin", "app.down"], fires: "timer.last" },
    tell: { duration: { knob: "grace", unit: "ms" }, arms: ["timer.last", "app.reached"], cancels: ["app.checkin", "app.down"], fires: "timer.tell" },
  },
  transitions: [
    { id: "ci.due", from: "waiting", to: "reminding", on: "timer.due" },
    { id: "ci.last", from: "reminding", to: "grace", on: "timer.last" },
    { id: "ci.tell", from: "grace", to: "told", on: "timer.tell", note: "a reminder reached the person" },
    { id: "ci.hold", from: "grace", to: "held", on: "timer.tell", note: "no reminder reached the person" },
    { id: "ci.reached", from: "held", to: "grace", on: "app.reached", note: "the cancel window starts at the first accepted reminder" },
    { id: "ci.down", from: "*", to: "held", on: "app.down", note: "not from told: a told cycle stays told" },
    { id: "ci.up", from: "held", to: "waiting", on: "app.up" },
    { id: "ci.checkin", from: "*", to: "closed", on: "app.checkin" },
  ],
};

/** The input of `checkInPlan`. */
export interface CheckInInput {
  readonly config: CheckInConfig;
  /** The escalation policies of the person. The policy of the level with the subject `alerts.checkin` comes first. */
  readonly policies: readonly EscalationPolicy[];
  /** The start of the check-in: the first time that the copy started it. It is the start of the first cycle. */
  readonly since: Instant;
  /** The check-ins of the person. The function keeps the records of this check-in. */
  readonly checkIns: readonly CheckInRecord[];
  /** The spans of the risk at the places of the person. */
  readonly risk?: readonly RiskSpan[];
  /** The down spans of the check-in path. */
  readonly down?: readonly DownSpan[];
  /** The deliveries of the merge state: the reminders to the person and the messages to the contacts. */
  readonly deliveries: readonly Delivery[];
  /** The delivery keys that this copy cancelled. */
  readonly cancelled?: ReadonlySet<string>;
  /** The quiet window of the person. A due time below `life-safety` in it moves to its end. */
  readonly quiet?: QuietWindow;
  /** The rank of this copy, as in `escalate`. */
  readonly rank?: number;
  /** The wait of one rank, as in `escalate`. */
  readonly rankDelay?: Duration;
  /** The rank floor of each channel, as in `escalate`. */
  readonly floors?: ReadonlyMap<ChannelId, Duration>;
  readonly now: Instant;
}

/** The time to the expiry of a message that asks a contact for an acknowledgment in a drill: 5 minutes. Then its repeats stop. */
export const CHECK_IN_RECEIPT_TIME: Duration = 5 * MINUTE;

/** The kinds of a message to a contact: a missed check-in, a duress check-in, or the check-in after a missed one. */
export type CheckInContactKind = "missed" | "duress" | "clear";

/** One message to one contact that is due. The runtime makes the message with `contactMessage`. */
export interface CheckInContactSend {
  readonly contact: string;
  readonly channel: ChannelId;
  readonly kind: CheckInContactKind;
  /** The delivery key. */
  readonly key: string;
  /** The anchor of the cycle, or of the duress check-in. */
  readonly incident: ReportId;
  readonly level: Level;
  /** The id of the contact in the ledger (`contactPerson`). */
  readonly person: PersonId;
  /** 0 for `missed` and `duress`, 1 for `clear`. */
  readonly step: number;
  /** The wait of the rank of this copy before the send. */
  readonly wait: Duration;
  /** The time of the last usual check-in before the message, or the start of the check-in. */
  readonly last: Instant;
  /** The time of the event: the due time, the time of the duress check-in, or the time of the check-in after a miss. */
  readonly at: Instant;
  /** The expiry of a message that asks for an acknowledgment. Only a drill with `receipt` has it. */
  readonly expires?: Instant;
}

/** The current cycle of a plan. */
export interface CheckInCycle {
  /** The start: the time of the last check-in, or the start of the check-in. */
  readonly start: Instant;
  readonly anchor: ReportId;
  /** The count of the down spans that moved the due time of this cycle. */
  readonly episode: number;
  /** The level of the reminders and of the messages of the cycle: `life-safety` in a life-safety event, else `urgent`. */
  readonly level: Level;
  /** The risk level that gave the interval, or `calm`. */
  readonly risk: Level | "calm";
  readonly interval: Duration;
  /** The due time. It is absent while the check-in path is down. */
  readonly due?: Instant;
  /** Why the due time is where it is: the schedule, the end of the quiet window, or the end of a down span. */
  readonly cause: "schedule" | "quiet" | "down";
}

/** The output of `checkInPlan`. */
export interface CheckInPlan {
  /** The state of the current cycle. A duress check-in does not show in it. */
  readonly state: CheckInState;
  /** The reason of a hold. */
  readonly held?: "down" | "no-reminder";
  readonly cycle: CheckInCycle;
  /** The reminder sends that are due, from `escalate`. */
  readonly reminders: readonly EscalationSend[];
  /** The end of the cancel window, when the time is known. */
  readonly tellAt?: Instant;
  /** The messages to the contacts that are due. */
  readonly contacts: readonly CheckInContactSend[];
  /** The ids of the contacts with no valid agreement at `now`. They get no message. */
  readonly refused: readonly string[];
  /** The reminder deliveries to cancel: the deliveries of the ended cycle, and of each earlier episode. */
  readonly cancels: readonly Delivery[];
  /** The time of the next decision. */
  readonly wakeAt?: Instant;
  /** True: the check-in is not live. The runtime sends nothing and cancels nothing. */
  readonly dry: boolean;
  /** The transitions of the ended cycle and of the current cycle, as `CHECK_IN_MACHINE` permits them. */
  readonly transitions: readonly Transition[];
}

/** This function gives the id of a contact of a check-in in the ledger of the deliveries. */
export function contactPerson(checkIn: string, contact: string): PersonId {
  return `checkin:${checkIn}:${contact}` as PersonId;
}

/** This function gives the interval of a level in a schedule. A level with no entry takes the interval of the level below it. */
export function checkInInterval(schedule: CheckInSchedule, risk: Level | "calm"): Duration {
  if (risk === "calm" || risk === "digest") return schedule.calm;
  const order: readonly ("notice" | "urgent" | "life-safety")[] = ["notice", "urgent", "life-safety"];
  let interval = schedule.calm;
  for (const level of order.slice(0, order.indexOf(risk) + 1)) interval = schedule[level] ?? interval;
  return interval;
}

// One episode of a cycle: the time from the start, or from the end of a down span, to the next down span.
interface Episode {
  readonly from: Instant;
  readonly due: Instant;
  readonly cause: CheckInCycle["cause"];
  /** The start of the down span that ended the episode. */
  readonly end?: Instant;
  /** The end of that span. Absent for a span that is still open. */
  readonly upAt?: Instant;
}

// The view of one cycle at a time: the episodes, the plan of the last episode, the state and the transitions.
interface CycleView {
  readonly start: Instant;
  readonly anchor: ReportId;
  readonly level: Level;
  readonly risk: Level | "calm";
  readonly interval: Duration;
  readonly episodes: readonly Episode[];
  /** True: the last episode ends in a span that is still open. */
  readonly open: boolean;
  readonly plan?: EscalationPlan;
  readonly state: CheckInState;
  readonly held?: "down" | "no-reminder";
  readonly tellAt?: Instant;
  readonly toldAt?: Instant;
  /** The reminder deliveries of the cycle. */
  readonly own: readonly Delivery[];
  /** The reminder deliveries of the last episode. */
  readonly current: readonly Delivery[];
  readonly transitions: readonly Transition[];
}

const finite = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);
const nonNegative = (value: number | undefined): number => (finite(value) && value > 0 ? value : 0);

/**
 * This function gives the plan of a check-in at `now`. It is pure and total: the same input gives the same plan, and it
 * does not throw. Two copies with the same records give the same plan, apart from the wait of their rank.
 *
 * - A cycle starts at the last check-in, or at `since`. The due time is the earliest of the start plus the calm interval,
 *   and of each risk span plus its interval. A span counts from the start of the cycle or later.
 * - Below `life-safety`, a due time in the quiet window of the person moves to the end of the window.
 * - At the due time, the reminders start: the steps of the policy of the person (`policyFor` with `alerts.checkin`).
 * - The cancel window ends `grace` after the last step, and `grace` after the first accepted reminder. Then each contact
 *   with a valid agreement gets the message of the missed check-in.
 * - With no accepted reminder, the cycle is `held`: a down channel of the person is not a missed check-in.
 * - A down span that starts before the contacts got the message moves the due time to its end plus `resume`. The
 *   reminders of the episode before it are cancels. While the span is open, the cycle is `held` and nothing goes.
 * - A check-in ends the cycle. Its reminders are cancels, and each contact who got the message gets the check-in.
 * - A duress check-in also ends the cycle, and it looks the same. Each contact of the duress list gets a silent
 *   message at once. No message of a later check-in follows it.
 */
export function checkInPlan(input: CheckInInput): CheckInPlan {
  const { config, now } = input;
  const since = finite(input.since) ? input.since : now;
  // One record for each time: two taps at one time are one check-in, and a duress tap in them makes it a duress check-in.
  const byTime = new Map<Instant, CheckInRecord>();
  for (const record of input.checkIns) {
    if (record.checkIn !== config.id || !finite(record.at) || record.at <= since || record.at > now) continue;
    if (byTime.get(record.at)?.duress !== true) byTime.set(record.at, record);
  }
  const after = [...byTime.values()].sort((a, b) => a.at - b.at);
  const last = after.at(-1);
  const start = last?.at ?? since;
  const cycle = cycleView(input, start, now);

  const transitions: Transition[] = [];
  const cancels: Delivery[] = [];
  const contacts: CheckInContactSend[] = [];
  const wakes: Instant[] = [];
  const seen = new Set<string>(input.cancelled ?? []);
  const cancel = (delivery: Delivery): void => {
    if (seen.has(delivery.key)) return;
    seen.add(delivery.key);
    cancels.push(delivery);
  };

  // The cycle that the last check-in ended: its reminders are cancels, and its told contacts get the check-in.
  if (last !== undefined) {
    const before = after.at(-2)?.at ?? since;
    const ended = cycleView(input, before, last.at);
    transitions.push(...ended.transitions, { machine: CHECK_IN_MACHINE.id, instance: instanceOf(config, before), from: ended.state, on: CHECK_IN_EVENTS.checkIn, to: "closed", at: last.at });
    for (const delivery of byTimeThenKey(ended.own)) cancel(delivery);
    if (last.duress !== true) {
      for (const told of input.deliveries.filter((delivery) => delivery.incident === ended.anchor && delivery.step === 0 && delivery.person !== config.person)) {
        const contact = config.contacts.find((entry) => contactPerson(config.id, entry.id) === told.person);
        if (contact === undefined) continue;
        contacts.push(contactSend(input, contact, "clear", ended.anchor, config.receipt === true ? "urgent" : told.level, 1, before, last.at));
      }
    }
  }

  transitions.push(...cycle.transitions);
  for (const delivery of byTimeThenKey(cycle.own.filter((delivery) => cycle.open || !cycle.current.includes(delivery)))) cancel(delivery);

  // The messages of the missed check-in. A contact can already have it from another copy.
  if (cycle.state === "told") {
    for (const contact of config.contacts) contacts.push(contactSend(input, contact, "missed", cycle.anchor, config.receipt === true ? "life-safety" : cycle.level, 0, start, cycle.episodes.at(-1)?.due ?? start));
  } else if (cycle.tellAt !== undefined && cycle.tellAt > now) wakes.push(cycle.tellAt);

  // The duress messages of each duress check-in. The cycle after it is a usual cycle.
  if (config.duress !== undefined) {
    const chosen = new Set(config.duress.contacts ?? config.contacts.map((contact) => contact.id));
    for (const record of after.filter((entry) => entry.duress === true)) {
      const anchor = checkInAnchor({ checkIn: config.id, at: record.at, kind: "duress" });
      const usual = after.filter((entry) => entry.at < record.at && entry.duress !== true).at(-1)?.at ?? since;
      for (const contact of config.contacts.filter((entry) => chosen.has(entry.id))) contacts.push(contactSend(input, contact, "duress", anchor, "life-safety", 0, usual, record.at));
    }
  }

  // A contact with no valid agreement gets nothing. A message that the ledger has, or that waits for its rank, does not go yet.
  const refused = config.contacts.filter((contact) => !agreedAt(contact, now)).map((contact) => contact.id);
  const delivered = new Set(input.deliveries.map((delivery) => `${delivery.incident} ${delivery.person} ${String(delivery.step)}`));
  const due: CheckInContactSend[] = [];
  for (const send of contacts) {
    if (refused.includes(send.contact) || delivered.has(`${send.incident} ${send.person} ${String(send.step)}`)) continue;
    const ready = (send.kind === "missed" ? (cycle.tellAt ?? cycle.toldAt ?? now) : send.at) + send.wait;
    if (ready <= now) due.push(send);
    else wakes.push(ready);
  }

  if (cycle.plan?.wakeAt !== undefined && !cycle.open) wakes.push(cycle.plan.wakeAt);
  const reminders = cycle.open ? [] : (cycle.plan?.sends ?? []);
  const lastEpisode = cycle.episodes.at(-1);
  const wakeAt = wakes.filter((time) => time > now).sort((a, b) => a - b)[0];
  return {
    state: cycle.state,
    ...(cycle.held === undefined ? {} : { held: cycle.held }),
    cycle: {
      start,
      anchor: cycle.anchor,
      episode: cycle.episodes.length - 1,
      level: cycle.level,
      risk: cycle.risk,
      interval: cycle.interval,
      ...(cycle.open || lastEpisode === undefined ? {} : { due: lastEpisode.due }),
      cause: lastEpisode?.cause ?? "schedule",
    },
    reminders,
    ...(cycle.tellAt === undefined ? {} : { tellAt: cycle.tellAt }),
    contacts: due,
    refused,
    cancels,
    ...(wakeAt === undefined ? {} : { wakeAt }),
    dry: config.live !== true,
    transitions,
  };
}

// The view of the cycle that starts at `start`, at the time `until`. A cycle that a check-in ended has `until` at that check-in.
function cycleView(input: CheckInInput, start: Instant, until: Instant): CycleView {
  const { config } = input;
  const schedule = config.schedule ?? DEFAULT_CHECK_IN_SCHEDULE;
  const ladder = { ...DEFAULT_CHECK_IN_LADDER, ...config.ladder };
  const resume = nonNegative(ladder.resume);
  const grace = nonNegative(ladder.grace);
  const anchor = checkInAnchor({ checkIn: config.id, at: start, kind: "cycle" });
  const person = config.person;
  const known = (delivery: Delivery): boolean => delivery.incident === anchor && finite(delivery.at) && delivery.at <= until;
  const own = input.deliveries.filter((delivery) => known(delivery) && delivery.person === person);
  const toldTimes = input.deliveries.filter((delivery) => known(delivery) && delivery.person !== person && delivery.step === 0).map((delivery) => delivery.at);
  const toldAt = toldTimes.length === 0 ? undefined : Math.min(...toldTimes);

  // The due time from the schedule: the earliest of the calm interval and of each risk span from the start of the cycle.
  let risk: Level | "calm" = "calm";
  let interval = checkInInterval(schedule, "calm");
  let due = start + interval;
  for (const span of input.risk ?? []) {
    if (!finite(span.from) || span.from > until || (finite(span.to) && span.to <= start)) continue;
    const each = checkInInterval(schedule, span.level);
    const at = Math.max(start, span.from) + each;
    if (at < due || (at === due && rankOf(span.level) > rankOf(risk))) {
      due = at;
      risk = span.level;
      interval = each;
    }
  }
  const level: Level = risk === "life-safety" ? "life-safety" : "urgent";
  const shift = (at: Instant): { readonly at: Instant; readonly quiet: boolean } => {
    if (level === "life-safety" || input.quiet === undefined || !inQuietWindow(input.quiet, at)) return { at, quiet: false };
    const end = nextBoundary(at, input.quiet);
    return end === undefined ? { at, quiet: false } : { at: end.at, quiet: true };
  };
  const first = shift(due);

  // The episodes: each down span before the message to the contacts moves the due time to its end plus `resume`.
  const episodes: Episode[] = [];
  let episode: Episode = { from: start, due: first.at, cause: first.quiet ? "quiet" : "schedule" };
  let open = false;
  const spans = (input.down ?? []).filter((span) => finite(span.from) && span.from <= until).sort((a, b) => a.from - b.from);
  for (const span of spans) {
    const ends = finite(span.to) ? span.to : undefined;
    if (ends !== undefined && ends <= episode.from) continue;
    if (toldAt !== undefined && span.from >= toldAt) continue;
    if (ends !== undefined && ends + resume <= episode.due) continue;
    const downAt = Math.max(span.from, episode.from);
    if (ends === undefined || ends > until) {
      episodes.push({ ...episode, end: downAt });
      open = true;
      break;
    }
    episodes.push({ ...episode, end: downAt, upAt: ends });
    const moved = shift(ends + resume);
    episode = { from: ends, due: moved.at, cause: "down" };
  }
  if (!open) episodes.push(episode);

  const instance = instanceOf(config, start);
  const transitions: Transition[] = [];
  let state = "waiting" as CheckInState;
  let held: CycleView["held"];
  const move = (on: (typeof CHECK_IN_EVENTS)[keyof typeof CHECK_IN_EVENTS], to: CheckInState, at: Instant): void => {
    transitions.push({ machine: CHECK_IN_MACHINE.id, instance, from: state, on, to, at });
    state = to;
  };
  // The state after each move. A closure changes it, thus the narrowing of a test does not hold.
  const stateOf = (): CheckInState => state;
  const policy = reminderPolicy(input.policies, config, level);
  const steps = policy?.steps ?? [];
  let plan: EscalationPlan | undefined;
  let tellAt: Instant | undefined;
  let current: readonly Delivery[] = [];

  episodes.forEach((part, index) => {
    const stop = part.end ?? until;
    const ofPart = own.filter((delivery) => delivery.at >= part.from && delivery.at < (part.end ?? Number.POSITIVE_INFINITY));
    const escalation = {
      policy: { level, steps, exhaustedAfter: grace },
      person,
      incident: { anchor, reports: [anchor] },
      since: part.due,
      deliveries: ofPart,
      acknowledgments: [],
      cancelled: input.cancelled,
      rank: input.rank,
      rankDelay: input.rankDelay,
      floors: input.floors,
      quiet: input.quiet,
      episode: index,
    };
    const view = escalate({ ...escalation, now: stop });
    // The full run of the escalation with no end gives the times of the last step and of the end of the cancel window.
    // It has no rank, thus each copy gets the same times. A copy waits for its rank only before a message to a contact.
    const full = escalate({ ...escalation, rank: 0, now: Number.MAX_SAFE_INTEGER });
    const lastAt = full.transitions.find((transition) => transition.to === "last")?.at ?? part.due;
    const exhaustedAt = full.exhaustedAt;
    const reached = ofPart.length === 0 ? undefined : Math.min(...ofPart.map((delivery) => delivery.at));
    const tell = reached === undefined || exhaustedAt === undefined ? undefined : Math.max(exhaustedAt, reached + grace);
    if (part.due <= stop) move(CHECK_IN_EVENTS.due, "reminding", part.due);
    if (lastAt <= stop && state === "reminding") move(CHECK_IN_EVENTS.last, "grace", lastAt);
    if (exhaustedAt !== undefined && exhaustedAt <= stop && state === "grace") {
      if (reached !== undefined && reached <= exhaustedAt) {
        if (tell !== undefined && tell <= stop) move(CHECK_IN_EVENTS.tell, "told", tell);
      } else {
        move(CHECK_IN_EVENTS.tell, "held", exhaustedAt);
        held = "no-reminder";
        if (reached !== undefined) {
          move(CHECK_IN_EVENTS.reached, "grace", reached);
          held = undefined;
          if (tell !== undefined && tell <= stop) move(CHECK_IN_EVENTS.tell, "told", tell);
        }
      }
    }
    // Another copy told the contacts first: the ledger is the fact, also when the clock of this copy is behind.
    if (toldAt !== undefined && index === episodes.length - 1 && state !== "told" && toldAt <= stop) {
      // Each pass moves one state up, thus 4 passes reach told from each state.
      for (let pass = 0; pass < 4 && stateOf() !== "told"; pass += 1) {
        if (state === "waiting") move(CHECK_IN_EVENTS.due, "reminding", toldAt);
        else if (state === "reminding") move(CHECK_IN_EVENTS.last, "grace", toldAt);
        else if (state === "held") move(CHECK_IN_EVENTS.reached, "grace", toldAt);
        else move(CHECK_IN_EVENTS.tell, "told", toldAt);
      }
      held = undefined;
    }
    if (part.end !== undefined) {
      move(CHECK_IN_EVENTS.down, "held", part.end);
      held = "down";
      if (part.upAt !== undefined) {
        move(CHECK_IN_EVENTS.up, "waiting", part.upAt);
        held = undefined;
      }
    }
    if (index === episodes.length - 1) {
      plan = view;
      tellAt = state === "told" ? (tell ?? toldAt) : tell;
      current = ofPart;
    }
  });

  return {
    start,
    anchor,
    level,
    risk,
    interval,
    episodes,
    open,
    ...(plan === undefined ? {} : { plan }),
    state,
    ...(held === undefined ? {} : { held }),
    ...(tellAt === undefined ? {} : { tellAt }),
    ...(toldAt === undefined ? {} : { toldAt }),
    own,
    current,
    transitions,
  };
}

/**
 * This function gives the reminder policy of a check-in at a level. It is the policy of the person for the subject
 * `alerts.checkin` with the id of the check-in. Without it, it is the policy of the level.
 */
export function reminderPolicy(policies: readonly EscalationPolicy[], config: Pick<CheckInConfig, "id">, level: Level): EscalationPolicy | undefined {
  return policyFor(policies, level, { status: "system", about: [{ system: CHECK_IN_SYSTEM, id: config.id }] });
}

// The rank of a risk: calm is below each level.
const rankOf = (risk: Level | "calm"): number => (risk === "calm" ? -1 : LEVELS.indexOf(risk));

const instanceOf = (config: CheckInConfig, start: Instant): string => `${config.id} ${String(start)}`;

function byTimeThenKey(deliveries: readonly Delivery[]): Delivery[] {
  return [...deliveries].sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function contactSend(input: CheckInInput, contact: CheckInContactConfig, kind: CheckInContactKind, incident: ReportId, level: Level, step: number, last: Instant, at: Instant): CheckInContactSend {
  const person = contactPerson(input.config.id, contact.id);
  const wait = nonNegative(input.rank) * Math.max(nonNegative(input.rankDelay), nonNegative(input.floors?.get(contact.channel)));
  return { contact: contact.id, channel: contact.channel, kind, key: messageKey({ incident, level, person, step }), incident, level, person, step, wait, last, at, ...(input.config.receipt === true && kind !== "clear" ? { expires: input.now + CHECK_IN_RECEIPT_TIME } : {}) };
}

/** This function tells if a contact has a valid agreement at the time `at`: a record with a good form, at or before `at`. */
export function agreedAt(contact: Pick<CheckInContactConfig, "agreed">, at: Instant): boolean {
  const agreed = contact.agreed;
  if (agreed === undefined || consentProblems(agreed).length > 0) return false;
  const time = optInTime(agreed);
  return time !== undefined && time <= at;
}

/** This function gives the problems of the record of an agreement: the time, the way and the version of the words. */
export function consentProblems(agreed: CheckInConsent): string[] {
  const problems: string[] = [];
  if (optInTime(agreed) === undefined) problems.push("The time of the agreement is not a time in UTC with seconds, as 2026-11-17T21:30:00Z.");
  if (!OPT_IN_WAYS.includes(agreed.way)) problems.push("The way of the agreement is not written or spoken.");
  if (!CHECK_IN_WORDS.includes(agreed.words)) problems.push("The agreement names consent words of an unknown version.");
  return problems;
}

/** This function gives the problems of a schedule: each interval is from 15 minutes to 7 days, and a higher level has no longer interval. */
export function scheduleProblems(schedule: CheckInSchedule): string[] {
  const problems: string[] = [];
  const entries: readonly (readonly [string, Duration | undefined])[] = [
    ["calm", schedule.calm],
    ["notice", schedule.notice],
    ["urgent", schedule.urgent],
    ["life-safety", schedule["life-safety"]],
  ];
  for (const [name, value] of entries) {
    if (value === undefined) continue;
    if (!finite(value) || value < CHECK_IN_LEAST || value > CHECK_IN_MOST) problems.push(`The interval ${name} is not from ${CHECK_IN_LEAST} to ${CHECK_IN_MOST} milliseconds.`);
  }
  const levels: readonly ("notice" | "urgent" | "life-safety")[] = ["notice", "urgent", "life-safety"];
  let below = { name: "calm", value: schedule.calm };
  for (const level of levels) {
    const value = schedule[level];
    if (value === undefined) continue;
    if (value > below.value) problems.push(`The interval ${level} is longer than the interval ${below.name}. A higher risk has a shorter interval.`);
    below = { name: level, value };
  }
  return problems;
}

/** The facts of the configuration that `checkInProblems` reads. */
export interface CheckInContext {
  readonly channels: readonly ChannelDescriptor[];
  /** The policies of the person, or `undefined` when the configuration has no such person. */
  readonly policies: readonly EscalationPolicy[] | undefined;
  /** The channels on which the person has a contact. */
  readonly personChannels: ReadonlySet<string>;
}

// True for a channel that asks for an acknowledgment at the level `life-safety`. A channel with no `ackLevels` asks at each level.
const asksAck = (channel: ChannelDescriptor): boolean => channel.ack !== "none" && (channel.ackLevels === undefined || channel.ackLevels.includes("life-safety"));

/** The form of an id of a check-in or of a contact: 1 to 32 lowercase letters, digits and hyphens. */
export const CHECK_IN_ID: RegExp = /^[a-z0-9][a-z0-9-]{0,31}$/u;

/**
 * This function gives the problems of one check-in that a schema cannot find. `loadConfig` also checks the addresses of
 * the contacts and the opt-in list. A problem names ids, and no address, no name and no code.
 *
 * - The person exists, and the time zone is an IANA name. The schedule and the ladder have good times.
 * - The person has a reminder policy with one step or more at `urgent` and at `life-safety`, on channels with a contact.
 * - Each contact has a unique id and a known channel. A record of an agreement has a good form.
 * - A live check-in has one contact or more with an agreement. A contact with no agreement is not a problem: it gets nothing.
 * - A duress check-in needs the usual code too, thus the two look the same. The duress list names known contacts.
 * - A check-in with `keypad` needs the usual code.
 * - Only a drill has `receipt`, and one of its contacts uses a channel that asks for an acknowledgment at `life-safety`.
 */
export function checkInProblems(config: CheckInConfig, context: CheckInContext): string[] {
  const problems: string[] = [];
  const name = `The check-in ${config.id}`;
  if (localTime(0, config.zone) === undefined) problems.push(`${name} has a time zone that is not an IANA name.`);
  for (const problem of scheduleProblems(config.schedule ?? DEFAULT_CHECK_IN_SCHEDULE)) problems.push(`${name}: ${problem}`);
  const ladder = { ...DEFAULT_CHECK_IN_LADDER, ...config.ladder };
  if (!finite(ladder.grace) || ladder.grace < MINUTE || ladder.grace > 24 * HOUR) problems.push(`${name} has a cancel window that is not from 1 minute to 1 day.`);
  if (!finite(ladder.resume) || ladder.resume < 0 || ladder.resume > 24 * HOUR) problems.push(`${name} has a resume time that is not from 0 to 1 day.`);
  if (context.policies === undefined) problems.push(`${name} is for the person ${config.person}, and the configuration has no such person.`);
  else {
    for (const level of ["urgent", "life-safety"] as const) {
      const policy = reminderPolicy(context.policies, config, level);
      if (policy === undefined || policy.steps.length === 0) {
        problems.push(`${name} has no reminder step at the level ${level}: the person ${config.person} has no policy of it with a step. No reminder reaches the person.`);
        continue;
      }
      for (const channel of new Set(policy.steps.map((step) => step.channel))) {
        if (!context.personChannels.has(channel)) problems.push(`${name} reminds on the channel ${channel} at the level ${level}, and the person ${config.person} has no contact on it.`);
      }
    }
  }
  const ids = new Set<string>();
  for (const contact of config.contacts) {
    if (ids.has(contact.id)) problems.push(`${name} has two contacts with the id ${contact.id}.`);
    ids.add(contact.id);
    if (!context.channels.some((channel) => channel.id === contact.channel)) problems.push(`${name}: the contact ${contact.id} uses the channel ${contact.channel}, and the instance has no such channel.`);
    if (contact.agreed !== undefined) for (const problem of consentProblems(contact.agreed)) problems.push(`${name}: the contact ${contact.id}: ${problem}`);
  }
  if (config.live === true && !config.contacts.some((contact) => contact.agreed !== undefined && consentProblems(contact.agreed).length === 0)) {
    problems.push(`${name} is live, and no contact has an agreement. A missed check-in tells nobody.`);
  }
  if (config.keypad === true && config.code === undefined) problems.push(`${name} asks for a code by the keys of the phone, and it has no usual code.`);
  if (config.receipt === true) {
    if (config.drill !== true) problems.push(`${name} asks its contacts for an acknowledgment, and it is not a drill. Only a drill can have the field receipt.`);
    if (!config.contacts.some((contact) => context.channels.some((channel) => channel.id === contact.channel && asksAck(channel)))) {
      problems.push(`${name} asks its contacts for an acknowledgment, and no contact uses a channel that gives one.`);
    }
  }
  if (config.duress !== undefined) {
    if (config.code === undefined) problems.push(`${name} has a duress code and no usual code. The two check-ins then look different.`);
    else if (config.code.secret === config.duress.code.secret) problems.push(`${name} has the same secret for the usual code and the duress code.`);
    for (const id of config.duress.contacts ?? []) if (!ids.has(id)) problems.push(`${name}: the duress list names the contact ${id}, and the check-in has no such contact.`);
    if (config.duress.contacts !== undefined && config.duress.contacts.length === 0) problems.push(`${name} has an empty duress list. A duress check-in tells nobody.`);
  }
  return problems;
}

/**
 * This function gives the channels of the reminder policies of a check-in with no drill of the person. Only a drill tests
 * the live path of a reminder (AL-43). A gap is not a problem of the load: a view shows it.
 */
export function checkInDrillGaps(config: CheckInConfig, policies: readonly EscalationPolicy[], drills: readonly DrillConfig[]): ChannelId[] {
  const drilled = new Set(drills.filter((drill) => drill.person === config.person).map((drill) => drill.path.channel as string));
  const channels = (["urgent", "life-safety"] as const).flatMap((level) => reminderPolicy(policies, config, level)?.steps.map((step) => step.channel) ?? []);
  return [...new Set(channels)].filter((channel) => !drilled.has(channel)).sort();
}

// The text of a time in the zone of the check-in, for example `28 Nov 2026, 14:05 EST`. A bad zone gives the time in UTC.
function timeText(at: Instant, zone: string): string {
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" };
  try {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: zone }).format(at);
  } catch {
    return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(at);
  }
}

/** The first words of each message of a drill check-in. */
const DRILL_TEXT = "This is a drill of the check-in service. ";

/** The text of the check-in link of a reminder (AL-273). A channel with a button for a link shows it. */
export const CHECK_IN_LINK_TITLE = "Check in";

/** The text of a reminder call that asks for the key 1 (AL-273). */
export const CHECK_IN_PRESS_TEXT = "Press 1 to check in.";

/** The text of a reminder call that asks for the code of the check-in. It is the same for the usual code and the duress code. */
export const CHECK_IN_CODE_TEXT = "Enter your code and press the hash key to check in.";

/** The form of a code that a person enters by the keys of the phone: 4 to 10 digits. */
export const CHECK_IN_KEYPAD_CODE: RegExp = /^\d{4,10}$/u;

// The press of a reminder: the key 1, the code by the keys, or none for a check-in with a code and no `keypad`.
function pressOf(config: CheckInConfig): { press?: MessagePress } {
  const about = { system: CHECK_IN_SYSTEM, id: config.id };
  if (config.code === undefined && config.duress === undefined) return { press: { text: CHECK_IN_PRESS_TEXT, about } };
  return config.keypad === true ? { press: { text: CHECK_IN_CODE_TEXT, about, code: true } } : {};
}

/**
 * This function gives the message of a reminder send to the person. The text tells the due time and the end of the cancel
 * window. With `link`, the message holds the check-in link, thus the person checks in from the reminder (AL-273).
 *
 * A check-in with no code and no duress code also gets the press of the key 1 (AL-273). A call channel with keys asks for it.
 * A check-in with a code gets no press, because one key does not tell the usual code from the duress code. With `keypad`,
 * its press asks for the code.
 */
export function reminderMessage(config: CheckInConfig, plan: Pick<CheckInPlan, "cycle" | "tellAt">, send: EscalationSend, link?: string): Message {
  const due = plan.cycle.due ?? send.due;
  const cause = plan.cycle.cause === "down" ? " The check-in service was down. A check-in in that time can be lost." : "";
  const tell = plan.tellAt === undefined ? "" : ` At ${timeText(plan.tellAt, config.zone)}, your contacts get a message.`;
  const drill = config.drill === true ? DRILL_TEXT : "";
  return {
    key: messageKey(send),
    person: config.person,
    level: send.level,
    title: config.drill === true ? "Drill: check in now" : "Check in now",
    body: `${drill}Your check-in was due at ${timeText(due, config.zone)}.${cause}${tell} Check in to stop the reminders.${link === undefined ? "" : " Open the link to check in."}`,
    ...(link === undefined ? {} : { url: link, urlTitle: CHECK_IN_LINK_TITLE }),
    ...pressOf(config),
    incident: send.incident,
    quiet: send.quiet,
  };
}

/**
 * This function gives the message to a contact. A message tells the name of the person and the time of the last check-in.
 * A duress message tells the contact not to reply to the person, because the reply can tell the person's attacker.
 */
export function contactMessage(config: CheckInConfig, send: CheckInContactSend): Message {
  const last = timeText(send.last, config.zone);
  const at = timeText(send.at, config.zone);
  const sign = "This is an automatic message of a check-in service. You agreed to get it.";
  const drill = config.drill === true;
  // Only a message that expires asks for an acknowledgment.
  const none = send.expires === undefined ? "No action is needed." : "Acknowledge this message. No other action is needed.";
  const text: Record<CheckInContactKind, { readonly title: string; readonly body: string }> = {
    missed: { title: "Missed check-in", body: `${config.name} did not check in. The check-in was due at ${at}. The last check-in was at ${last}. ${drill ? none : `Try to call ${config.name}.`} ${sign}` },
    duress: { title: "Silent alarm", body: `${config.name} sent a silent alarm at ${at}. Do not reply to ${config.name} about this message. ${drill ? none : "Get help."} ${sign}` },
    clear: { title: "Check-in received", body: `${config.name} checked in at ${at}. The missed check-in is over. ${sign}` },
  };
  const { title, body } = text[send.kind];
  const marked = drill ? { title: `Drill: ${title}`, body: `${DRILL_TEXT}${body}` } : { title, body };
  return { key: send.key, person: send.person, level: send.level, ...marked, incident: send.incident, quiet: false, ...(send.expires === undefined ? {} : { expires: send.expires }) };
}
