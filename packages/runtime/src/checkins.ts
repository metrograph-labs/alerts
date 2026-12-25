/**
 * This module holds the check-ins of this copy (AL-68). The core decides each plan (`checkInPlan`). This module gives the
 * inputs of the plan from the state. It sends the reminders and the messages of the plan through the channels. It writes
 * each result to the log after the call.
 *
 * - The risk spans come from the routes of the person: a live incident of the level `urgent` or `life-safety`.
 * - The down spans come from the dark spans of this copy (`darkSpans`): the gaps of the fetch rounds and the sleeps of the host.
 * - Each accepted send writes a delivery event with the id `delivery:<key>`, as the delivery step does. The plan reads the
 *   ledger of the deliveries, thus a restart sends no key two times.
 * - The copies share the starts and the taps (AL-68-runtime-2). The plan reads the record of this copy and the record of the
 *   other copies (`checkInTrack`). Thus a tap on one copy ends the cycle on each copy.
 * - A copy with a rank above 0 waits its rank before each send (`rank`, `rankDelay` and `floors`). In that wait, the
 *   delivery of the copy of rank 0 comes by the exchange, thus the ledger has it and no second send goes.
 * - A drill with `receipt` asks each contact for an acknowledgment. The step reads the receipt of each such message, and it
 *   writes the acknowledgment to the log (`CHECK_IN_RECEIPT_POLL`).
 * - A dry plan (`live` is not true) sends nothing and cancels nothing. The step gives the plan to the view only.
 * - The check of a code compares the hashes of the two texts in a constant time. A tap with the duress code gives the same answer.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import type { WallClock } from "@mark1russell7/algebra/clock";
import {
  ackPress,
  acknowledgmentOf,
  checkInPlan,
  contactMessage,
  contactPerson,
  darkSpans,
  reminderMessage,
  takesAckPress,
  type Acknowledgment,
  type Address,
  type ChannelId,
  type ChannelProcedures,
  type CheckInConfig,
  type CheckInPlan,
  type Delivery,
  type DeliveryStatus,
  type DownSpan,
  type Duration,
  type Instant,
  type Message,
  type PersonId,
  type Recipient,
  type RiskSpan,
  type Route,
  type SecretLookup,
  type SendOutcome,
} from "@mark1russell7/alerts";
import { errorMessage } from "@mark1russell7/text";
import { envelope, frameTag, type CheckInEvent, type RuntimeEvent } from "./events.ts";
import { limited } from "./limit.ts";
import { cancelledKeys, type CheckInTrack, type RuntimeState } from "./state.ts";
import { earliest } from "./view.ts";

/** The wait before a new try of a failed send or cancel of a check-in, when the channel gives no wait. */
export const CHECK_IN_RETRY: Duration = 5 * 60_000;

/** The time between two reads of the receipt of a message to a contact. */
export const CHECK_IN_RECEIPT_POLL: Duration = 30_000;

/**
 * The time from a delivery to the last read of its receipt. It is longer than the repeats of a message (`CHECK_IN_RECEIPT_TIME`).
 * Thus a restart does not read an old receipt again.
 */
export const CHECK_IN_RECEIPT_READS: Duration = 15 * 60_000;

/** The options of the check-ins of a runtime. With no check-in in the configuration, the runtime has no such options. */
export interface CheckInOptions {
  /** The check-ins of the configuration. */
  readonly checkIns: readonly CheckInConfig[];
  /** The recipients of the configuration: the policies, the quiet window and the addresses of each person. */
  readonly recipients: readonly Recipient[];
  /** The address of each contact of each check-in: check-in id, then contact id (`LoadedConfig.checkIns`). */
  readonly contacts: ReadonlyMap<string, ReadonlyMap<string, Address>>;
  /** The channels of the delivery. */
  readonly channels: readonly ChannelProcedures[];
  /** The time limit of one call of a channel. */
  readonly callLimit: Duration;
  /** The wait before a new try of a failed call, when the channel gives no wait. The default is `CHECK_IN_RETRY`. */
  readonly retry?: Duration;
  /** The rank of this copy, as in `escalate`. */
  readonly rank?: number;
  /** The wait of one rank, as in `escalate`. */
  readonly rankDelay?: Duration;
  /** The rank floor of each channel, as in `escalate`. */
  readonly floors?: ReadonlyMap<ChannelId, Duration>;
  /**
   * The channels that this copy leaves to the other copies (`CopySettings.leaveChannels`), as in the delivery step. The
   * step sends and cancels nothing on them. Thus they get no failure of this copy.
   */
  readonly leaveChannels?: readonly ChannelId[];
  /**
   * This function gives the check-in link of a check-in, or undefined (AL-273). Each reminder holds the link, thus the
   * person checks in from the reminder. Without it, a reminder has no link.
   */
  readonly link?: (checkIn: string) => string | undefined;
}

/** The parts of the runtime that the check-ins use. */
export interface CheckInContext {
  readonly clock: WallClock;
  /** The id of the run of the process. The copy id of each send starts with it. */
  readonly run: string;
  /** The poll period of the sources (`pollPeriod`). The dark spans of the fetch rounds use it. */
  readonly period: Duration | undefined;
  state(): RuntimeState;
  /** This function writes events to the log. It gives the ids of the events that the log has with another content. */
  append(events: readonly RuntimeEvent[]): readonly string[];
  /** This function starts the next pass at once. A send that ends after its time limit uses it. */
  readonly wake?: (() => void) | undefined;
}

/** The plan of one check-in at the time of a step. */
export interface CheckInView {
  readonly checkIn: string;
  readonly plan: CheckInPlan;
}

/** One failed call of a check-in step. The message holds no address and no secret. */
export interface CheckInFailure {
  readonly key: string;
  readonly channel: ChannelId;
  readonly message: string;
}

/** The result of one check-in step. */
export interface CheckInStep {
  readonly plans: readonly CheckInView[];
  /** The deliveries that the step wrote. */
  readonly sent: readonly Delivery[];
  /** The delivery keys that the step cancelled. */
  readonly cancelled: readonly string[];
  /** The acknowledgments of the contacts that the step wrote. Only a drill with `receipt` has them. */
  readonly acknowledged: readonly Acknowledgment[];
  readonly failures: readonly CheckInFailure[];
  /** The ids of the events that the log has with another content. */
  readonly conflicts: readonly string[];
  /** The time of the next decision of a check-in, or of the next try of a failed call. */
  readonly wakeAt?: Instant;
}

/** The check-ins of a runtime: one step for each pass. */
export interface CheckIns {
  /** This function does the check-in step at `at`, with the routes of the delivery step of the pass. */
  step(at: Instant, routes: readonly Route[]): Promise<CheckInStep>;
}

/**
 * This function gives the risk spans of a person from the routes of the delivery step. Each route of a real incident of the
 * level `urgent` or `life-safety` gives a span from the start of its escalation. The span ends at the end of the escalation.
 * An incident that is not live and has no end gives a span that ends at its expiry, or at its start.
 */
export function riskSpans(routes: readonly Pick<Route, "incident" | "person" | "start" | "end">[], person: PersonId): RiskSpan[] {
  return routes.flatMap((route): RiskSpan[] => {
    if (route.person !== person || route.incident.status !== "actual") return [];
    const level = route.start.level;
    if (level !== "urgent" && level !== "life-safety") return [];
    const to = route.end?.at ?? (route.incident.live ? undefined : (route.incident.expires ?? route.start.at));
    return [to === undefined ? { level, from: route.start.at } : { level, from: route.start.at, to: Math.max(to, route.start.at) }];
  });
}

/** This function gives the down spans of the check-in path at `at`: the dark spans of this copy (`darkSpans`). */
export function downSpans(state: Pick<RuntimeState, "gaps" | "steps" | "blocks">, period: Duration | undefined, at: Instant): DownSpan[] {
  return darkSpans({ gaps: state.gaps ?? [], steps: state.steps, blocks: state.blocks, period }, at).map((span) => ({ from: span.at, to: span.at + span.size }));
}

/**
 * This function gives the facts of one check-in for its plan (AL-68-runtime-2). They are the earliest start, and the taps of
 * this copy and of the other copies. It gives undefined for a check-in with no start and no tap. The plan keeps one record for each time.
 */
export function checkInTrack(state: Pick<RuntimeState, "checkIns" | "importedCheckIns">, checkIn: string): CheckInTrack | undefined {
  const own = state.checkIns?.[checkIn];
  const imported = state.importedCheckIns?.[checkIn];
  if (own === undefined || imported === undefined) return own ?? imported;
  return { since: Math.min(own.since, imported.since), taps: [...own.taps, ...imported.taps] };
}

/** The result of the check of a code: a usual tap, a duress tap, or a refusal. */
export type CodeCheck = "usual" | "duress" | "refused";

// The comparison of a sent code with a secret in a constant time. The hashes have the same length, thus the length of the code does not show.
function sameCode(sent: string, secret: string | undefined): boolean {
  if (secret === undefined || secret === "") return false;
  const a = createHash("sha256").update(sent, "utf8").digest();
  const b = createHash("sha256").update(secret, "utf8").digest();
  return timingSafeEqual(a, b);
}

/**
 * This function checks the code of a tap. A check-in with a usual code or a duress code needs a code. The duress code gives
 * `duress`. A check-in with no code takes each tap. The function compares the two codes each time, thus the time of the
 * check does not tell which code matched.
 */
export function checkCode(config: Pick<CheckInConfig, "code" | "duress">, code: string | undefined, secret: SecretLookup): CodeCheck {
  if (config.code === undefined && config.duress === undefined) return "usual";
  const sent = code ?? "";
  const usual = config.code === undefined ? false : sameCode(sent, secret(config.code.secret));
  const duress = config.duress === undefined ? false : sameCode(sent, secret(config.duress.code.secret));
  if (duress) return "duress";
  return usual ? "usual" : "refused";
}

/**
 * This function gives the event of one tap. The id holds the check-in, the time and the frame tag. Thus a write that repeats
 * changes nothing, and a time that comes again after a step back of the clock gives a new id.
 */
export function tapEvent(checkIn: string, via: ChannelId | "ui", duress: boolean, at: Instant, steps: number): CheckInEvent {
  return { ...envelope("checkin", `checkin:${checkIn}:${String(at)}${frameTag(steps)}${duress ? ":d" : ""}`, at), checkIn, kind: "tap", via, ...(duress ? { duress: true as const } : {}) };
}

/** This function gives the event of the first start of a check-in in this copy. Its id holds only the check-in, thus the first start stays. */
export function startEvent(checkIn: string, at: Instant): CheckInEvent {
  return { ...envelope("checkin", `checkin:start:${checkIn}`, at), checkIn, kind: "start" };
}

// One send of a plan: its key, its channel, its message, its address and the delivery of an accepted send.
interface PlannedSend {
  readonly key: string;
  readonly channel: ChannelId;
  readonly message: Message;
  readonly address: Address | undefined;
  readonly delivery: (accepted: Extract<SendOutcome, { ok: true }>) => Delivery;
}

/**
 * This function gives the check-ins of a runtime. Each step makes the plan of each check-in. A plan that is not dry gets its
 * sends and its cancels. A send stays in flight until it ends, also after the time limit of the step. Thus no second send of
 * its key starts. A send that the channel accepts after the limit writes its delivery at the next step.
 */
export function createCheckIns(options: CheckInOptions, context: CheckInContext): CheckIns {
  const { clock } = context;
  const retry = options.retry !== undefined && options.retry > 0 ? options.retry : CHECK_IN_RETRY;
  const byId = new Map(options.channels.map((channel) => [channel.describe().id as string, channel] as const));
  const pressing = new Set<string>([...byId].flatMap(([id, channel]) => (takesAckPress(channel.describe()) ? [id] : [])));
  const left = new Set<string>(options.leaveChannels ?? []);
  const byPerson = new Map(options.recipients.map((recipient) => [recipient.watch.person as string, recipient] as const));
  const flying = new Set<string>();
  const retryAt = new Map<string, Instant>();
  const landed: Delivery[] = [];
  // The time of the last read of each receipt, and the keys of the receipts that ended.
  const readAt = new Map<string, Instant>();
  const settled = new Set<string>();
  let copies = 0;

  const deliveryEvent = (delivery: Delivery, time: Instant): RuntimeEvent => ({ ...envelope("delivery", `delivery:${delivery.key}`, time), delivery });

  const plannedOf = (config: CheckInConfig, plan: CheckInPlan): PlannedSend[] => {
    const recipient = byPerson.get(config.person);
    const reminders = plan.reminders.map((send): PlannedSend => {
      const message = reminderMessage(config, plan, send, options.link?.(config.id));
      return {
        key: message.key,
        channel: send.channel,
        message,
        address: recipient?.addresses[send.channel],
        delivery: (accepted) => ({ key: message.key, incident: send.incident, level: send.level, person: send.person, channel: send.channel, step: send.step, at: accepted.accepted, receipt: accepted.receipt }),
      };
    });
    const contacts = plan.contacts.map((send): PlannedSend => ({
      key: send.key,
      channel: send.channel,
      // Only a message that expires asks its contact for an acknowledgment. In a call, the key 1 gives it.
      message: { ...contactMessage(config, send), ...(send.expires !== undefined && pressing.has(send.channel) ? { press: ackPress(send.key) } : {}) },
      address: options.contacts.get(config.id)?.get(send.contact),
      delivery: (accepted) => ({ key: send.key, incident: send.incident, level: send.level, person: send.person, channel: send.channel, step: send.step, at: accepted.accepted, receipt: accepted.receipt }),
    }));
    return [...reminders, ...contacts];
  };

  // The deliveries of a drill whose receipt is open: a contact has the message, and the ledger has no acknowledgment of it.
  const openReceipts = (config: CheckInConfig, at: Instant): Delivery[] => {
    if (config.receipt !== true || config.live !== true) return [];
    const persons = new Set<string>(config.contacts.map((contact) => contactPerson(config.id, contact.id)));
    const { deliveries, acks } = context.state().merge;
    return deliveries.filter(
      (delivery) =>
        delivery.receipt !== undefined &&
        delivery.level === "life-safety" &&
        persons.has(delivery.person) &&
        at - delivery.at <= CHECK_IN_RECEIPT_READS &&
        !left.has(delivery.channel) &&
        !settled.has(delivery.key) &&
        !acks.some((ack) => ack.person === delivery.person && ack.incident === delivery.incident && ack.at >= delivery.at),
    );
  };
  const nextRead = (delivery: Delivery): Instant => (readAt.get(delivery.key) ?? delivery.at) + CHECK_IN_RECEIPT_POLL;

  return {
    async step(at, routes) {
      const conflicts: string[] = [];
      const sent: Delivery[] = [];
      const cancelled: string[] = [];
      const acknowledged: Acknowledgment[] = [];
      const failures: CheckInFailure[] = [];
      const plans: CheckInView[] = [];
      const fail = (key: string, channel: ChannelId, message: string, wait?: Duration): void => {
        failures.push({ key, channel, message });
        retryAt.set(key, clock.now() + (wait !== undefined && wait > 0 ? wait : retry));
      };
      // A send that the channel accepted after its time limit writes its delivery first. Thus the plan sees it.
      if (landed.length > 0) {
        const late = landed.splice(0);
        conflicts.push(...context.append(late.map((delivery) => deliveryEvent(delivery, clock.now()))));
        sent.push(...late);
      }
      const work: Promise<void>[] = [];
      for (const config of options.checkIns) {
        if (context.state().checkIns?.[config.id] === undefined) conflicts.push(...context.append([startEvent(config.id, at)]));
        const state = context.state();
        const track = checkInTrack(state, config.id);
        const recipient = byPerson.get(config.person);
        const plan = checkInPlan({
          config,
          policies: recipient?.policies ?? [],
          since: track?.since ?? at,
          checkIns: track?.taps ?? [],
          risk: riskSpans(routes, config.person),
          down: downSpans(state, context.period, at),
          deliveries: state.merge.deliveries,
          cancelled: cancelledKeys(state),
          ...(recipient?.watch.quiet === undefined ? {} : { quiet: recipient.watch.quiet }),
          ...(options.rank === undefined ? {} : { rank: options.rank }),
          ...(options.rankDelay === undefined ? {} : { rankDelay: options.rankDelay }),
          ...(options.floors === undefined ? {} : { floors: options.floors }),
          now: at,
        });
        plans.push({ checkIn: config.id, plan });
        if (plan.dry) continue;
        for (const planned of plannedOf(config, plan)) {
          const { key } = planned;
          if (left.has(planned.channel)) continue;
          if (flying.has(key) || (retryAt.get(key) ?? -Infinity) > at) continue;
          const channel = byId.get(planned.channel);
          if (channel === undefined || planned.address === undefined) {
            fail(key, planned.channel, channel === undefined ? `The system has no channel ${planned.channel}.` : `The check-in ${config.id} has no address on the channel ${planned.channel}.`);
            continue;
          }
          const address = planned.address;
          copies += 1;
          const copy = `${context.run}-c${String(copies)}`;
          flying.add(key);
          work.push(
            (async () => {
              let late = false;
              const call = Promise.resolve()
                .then(() => channel.send({ message: planned.message, address, copy }))
                .then(
                  (result) => result,
                  (error: unknown): SendOutcome => ({ ok: false, kind: "network", message: `The send threw: ${errorMessage(error)}` }),
                );
              void call.then((result) => {
                flying.delete(key);
                if (!late) return;
                if (result.ok) {
                  landed.push(planned.delivery(result));
                  context.wake?.();
                } else fail(key, planned.channel, result.message, result.retryAfter);
              });
              const outcome = await limited<SendOutcome>(
                call,
                options.callLimit,
                clock,
                () => {
                  late = true;
                  return { ok: false, kind: "timeout", message: `The send took longer than ${String(options.callLimit)} ms. It stays in flight.` };
                },
                (error) => ({ ok: false, kind: "network", message: `The send threw: ${errorMessage(error)}` }),
              );
              if (late) {
                failures.push({ key, channel: planned.channel, message: outcome.ok ? "" : outcome.message });
                return;
              }
              if (!outcome.ok) {
                fail(key, planned.channel, outcome.message, outcome.retryAfter);
                return;
              }
              retryAt.delete(key);
              const delivery = planned.delivery(outcome);
              try {
                conflicts.push(...context.append([deliveryEvent(delivery, clock.now())]));
              } catch (error) {
                // The channel has the message, and the log does not. The next step writes the delivery first, thus no second send goes.
                landed.push(delivery);
                throw error;
              }
              sent.push(delivery);
            })(),
          );
        }
        for (const delivery of openReceipts(config, at)) {
          const { key, receipt } = delivery;
          const channel = byId.get(delivery.channel);
          if (nextRead(delivery) > at || receipt === undefined || channel === undefined) continue;
          readAt.set(key, at);
          work.push(
            (async () => {
              const read = await limited<{ readonly ok: true; readonly status: DeliveryStatus } | { readonly ok: false; readonly message: string }>(
                channel.status({ receipt }).then((status) => ({ ok: true, status })),
                options.callLimit,
                clock,
                () => ({ ok: false, message: `The status took longer than ${String(options.callLimit)} ms.` }),
                (error) => ({ ok: false, message: `The status threw: ${errorMessage(error)}` }),
              );
              if (!read.ok) {
                // The next read is after the usual time, thus the failure needs no other wait.
                failures.push({ key: `status:${key}`, channel: delivery.channel, message: read.message });
                return;
              }
              const acknowledgment = acknowledgmentOf(delivery, read.status);
              if (acknowledgment !== undefined) {
                conflicts.push(...context.append([{ ...envelope("acknowledgment", `ack:${key}`, clock.now()), acknowledgment }]));
                acknowledged.push(acknowledgment);
              }
              if (acknowledgment !== undefined || read.status.state === "expired") settled.add(key);
            })(),
          );
        }
        const done = cancelledKeys(context.state());
        for (const delivery of plan.cancels) {
          const { key } = delivery;
          if (left.has(delivery.channel)) continue;
          if (done.has(key) || flying.has(`cancel:${key}`) || (retryAt.get(`cancel:${key}`) ?? -Infinity) > at) continue;
          const channel = byId.get(delivery.channel);
          flying.add(`cancel:${key}`);
          work.push(
            (async () => {
              try {
                if (delivery.receipt !== undefined && channel !== undefined) {
                  const failed = await limited<string | undefined>(
                    channel.cancel({ receipt: delivery.receipt }).then(() => undefined),
                    options.callLimit,
                    clock,
                    () => `The cancel took longer than ${String(options.callLimit)} ms.`,
                    (error) => `The cancel threw: ${errorMessage(error)}`,
                  );
                  if (failed !== undefined) {
                    fail(`cancel:${key}`, delivery.channel, failed);
                    return;
                  }
                }
                conflicts.push(...context.append([{ ...envelope("cancelled", `cancelled:${key}`, clock.now()), delivery: key }]));
                cancelled.push(key);
              } finally {
                flying.delete(`cancel:${key}`);
              }
            })(),
          );
        }
      }
      const results = await Promise.allSettled(work);
      const thrown = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (thrown !== undefined) throw thrown.reason;
      const later = [...retryAt.values()].filter((time) => time > at);
      const reads = options.checkIns.flatMap((config) => openReceipts(config, at)).map(nextRead).filter((time) => time > at);
      const wakeAt = earliest([...reads, ...plans.map((view) => view.plan.wakeAt).filter((time) => time !== undefined && time > at), ...later]);
      return { plans, sent, cancelled, acknowledged, failures, conflicts, ...(wakeAt === undefined ? {} : { wakeAt }) };
    },
  };
}
