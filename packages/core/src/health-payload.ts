/**
 * The payload of the health route of the runtime. It tells the state of each part of the system. The parts are the
 * sources, the lateness, the coverage, the other copies, the quotas, the balances, the reads on a schedule and the channels.
 */

import type {
  BalanceStage,
  ChannelId,
  ChannelQuota,
  CopyRead,
  CopyStage,
  CopyWatch,
  Coverage,
  Duration,
  FetchFailure,
  Instant,
  ProviderBalance,
  QuotaStage,
  SourceHealth,
  SourceId,
} from "./contracts.ts";
import { DEFAULT_CHANNEL_DOWN, runOpens, type ChannelDownPolicy, type ChannelSnapshot } from "./channel-down.ts";
import { channelReach, type ChannelReach, type ChannelReachConfig } from "./channel-reach.ts";
import { durationText } from "./duration-text.ts";
import type { Lateness } from "./lateness.ts";
import { balanceStages, copyStages, DOWN_STATES, quotaStages } from "./system-reports.ts";
import { CONTEXT_SHAPES, redactSecrets, redactSecretShapes, SECRET_SHAPES, type Secret, type SecretShape } from "@mark1russell7/text/redact";

/**
 * The name of the format of the health payload. A change that breaks a reader gets a new name. The fifth format adds the
 * message of the last failure of a source (AL-182). The sixth format adds the sources that are down for a long time (AL-287).
 * The seventh format adds the last hold of the runtime. The eighth format adds the reach and the overdue sends of a channel.
 */
export const HEALTH_FORMAT = "alerts-health/8";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The longest token of a hold. A deploy makes the token. */
export const HOLD_TOKEN_LIMIT = 64;

/** The last hold of the runtime that ended. In a hold, a deploy keeps the runtime of this copy stopped. */
export interface LastHold {
  /** The token of the hold. The deploy writes it into the mark of the hold. */
  readonly token: string;
  /** The time at which the supervisor started to stop the runtime, or its first read of the mark when no runtime ran. */
  readonly from: Instant;
  /** The time at which the supervisor started the runtime again. */
  readonly to: Instant;
  /** This value is `true` when the hold ended at its time limit, and `false` when the deploy released it. */
  readonly expired: boolean;
}

/** The most UTF-16 code units of the message of the last failure in the payload. A longer message is cut, with `…` at its end. */
export const FAILURE_MESSAGE_LIMIT = 300;

/**
 * The shape of the user part of a URL in a text, for example `user:password@` or `token@`. The redaction puts a mark in
 * place of all of it. The shape `url-password` of `@mark1russell7/text` removes only a password and keeps the user, but a
 * token can be the whole user part. The health keeps only the scheme and the host, thus the user goes too.
 */
export const URL_USER_SHAPE: SecretShape = Object.freeze({
  id: "url-user",
  label: "the user part of a URL",
  pattern: /[A-Za-z][A-Za-z0-9+.-]*:\/\/(?<secret>[^\s/?#@]+)@/u,
});

/**
 * The shape of the path, the query and the fragment of a URL in a text. The redaction keeps the scheme and the host of
 * the URL, and puts a mark in place of the rest. Thus a key or a place in the address of a fetch does not go in.
 */
export const URL_PATH_SHAPE: SecretShape = Object.freeze({
  id: "url-path",
  label: "the path, the query and the fragment of a URL",
  pattern: /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/?#]+(?<secret>[/?#][^\s"'<>]*)/u,
});

/**
 * The health of one source in the payload. It keeps the time, the kind and the redacted message of the last failure
 * (`failureMessage`). The message has no known secret, no token of a known shape and no path of a URL.
 */
export interface SourceHealthView extends Omit<SourceHealth, "lastFailure"> {
  readonly lastFailure?: {
    readonly at: Instant;
    readonly kind: FetchFailure["kind"];
    /** The redacted message of the failure, at most `FAILURE_MESSAGE_LIMIT` characters. An empty message gives none. */
    readonly message?: string;
  };
}

/** The time with no good fetch after which a down source is down for a long time (AL-287): 7 days. */
export const LONG_DOWN_AFTER: Duration = 7 * 24 * 60 * 60_000;

/**
 * One source that is down with no good fetch for a long time (AL-287). A short fault of a source ends by itself. A
 * source with no good fetch for days needs a change: a new URL, a new header or a new adapter.
 */
export interface LongDown {
  readonly source: SourceId;
  readonly state: SourceHealth["state"];
  /** The time of the last good fetch. A source with no good fetch gives the start of its state. */
  readonly since: Instant;
  /** The time from `since` to the time of the query. */
  readonly age: Duration;
  /** The kind of the last failure of the source, when it has one. */
  readonly failure?: FetchFailure["kind"];
}

/**
 * This function gives each source that is down (`DOWN_STATES`) with no good fetch in `after` before `at`, from the oldest
 * last good fetch. The age counts from the last good fetch, not from the start of the state. Thus a source that goes from
 * `failing` to `silent` keeps its age.
 */
export function longDown(sources: readonly SourceHealthView[], at: Instant, after: Duration = LONG_DOWN_AFTER): LongDown[] {
  const found: LongDown[] = [];
  for (const health of sources) {
    if (!DOWN_STATES.includes(health.state)) continue;
    const since = health.lastSuccess ?? health.since;
    if (at - since < after) continue;
    found.push({ source: health.source, state: health.state, since, age: at - since, ...(health.lastFailure === undefined ? {} : { failure: health.lastFailure.kind }) });
  }
  return found.sort((a, b) => a.since - b.since || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
}

/** The health of another copy of the system: its stages at the time of the read, and its last read that passed. */
export interface CopyHealth {
  readonly copy: string;
  readonly stages: readonly CopyStage[];
  readonly read?: CopyRead;
}

/** The health of the quota of one channel: the quota, and the stages that it reached. */
export interface QuotaHealth {
  readonly quota: ChannelQuota;
  readonly stages: readonly QuotaStage[];
}

/**
 * The health of one read on a schedule of the runtime, for example the read of the replies of the texts. It holds no
 * message of a failure and no value of the read.
 */
export interface ReadHealth {
  /** The read, as words: for example `replies of the texts` or `spend of provider:twilio`. */
  readonly what: string;
  /** The end of the last read that passed, or `null` before it. */
  readonly at: Instant | null;
  /** This value is true when the last read failed. */
  readonly failed: boolean;
  /** The time of the next read, or `null` before the first read. */
  readonly next: Instant | null;
}

/** The overdue sends of one channel: each is due, and it has no delivery a long time after its due time. */
export interface ChannelOverdue {
  /** The count of the overdue sends on the channel. */
  readonly sends: number;
  /** The due time of the oldest overdue send. */
  readonly since: Instant;
  /** The count and the age of the oldest in plain words. The text holds no message, no person and no place. */
  readonly text: string;
}

/**
 * The health of one channel of this copy (AL-65): its endpoints, its last good call and its run of failed calls. The run
 * holds the kind of each failure, and not its message. Thus a passed probe shows as a new time in `good`.
 */
export interface ChannelHealth extends ChannelSnapshot {
  /** This value is true when the run opens a line under the policy of the down channels (`runOpens`). */
  readonly down: boolean;
  /** The reach of the channel in the configuration: a person, or only a machine. */
  readonly reach: ChannelReach;
  /**
   * The overdue sends of the channel at the last pass. A channel with none has no such field. A stuck channel can have
   * overdue sends with `down` false, because some kinds of a failure do not count in the run.
   */
  readonly overdue?: ChannelOverdue;
}

/** The health of the balance of one provider account: the balance, and its stages at the time of the read. */
export interface BalanceHealth {
  readonly balance: ProviderBalance;
  readonly stages: readonly BalanceStage[];
}

/**
 * The answer of the health route of the runtime. The route is on the loopback address only, because the coverage holds
 * the ids of the places. The payload holds no secret. The message of the last failure of each source is redacted
 * (`failureMessage`).
 */
export interface HealthPayload {
  /** The format of the payload. A page of another format tells the reader to start the runtime of its own version. */
  readonly format: typeof HEALTH_FORMAT;
  /** The time of the last pass, or `null` before the first pass. The sources, the lateness and the coverage are from it. */
  readonly at: Instant | null;
  /** The time of the read. The stages of the copies and of the balances are at this time. */
  readonly now: Instant;
  readonly sources: readonly SourceHealthView[];
  /** The sources that are down with no good fetch for a long time (`longDown`), from the oldest last good fetch. */
  readonly longDown: readonly LongDown[];
  readonly lateness: readonly Lateness[];
  readonly coverage: readonly Coverage[];
  readonly copies: readonly CopyHealth[];
  readonly quotas: readonly QuotaHealth[];
  readonly balances: readonly BalanceHealth[];
  readonly reads: readonly ReadHealth[];
  readonly channels: readonly ChannelHealth[];
  /** The last hold of the runtime before its start. A copy with no hold so far has none. */
  readonly lastHold?: LastHold;
  /** The address of the view of one trace, a template with `{traceId}`. It is absent when this copy exports no spans or has no view. */
  readonly traceView?: string;
}

/** These are the inputs of the payload of the health route. */
export interface HealthPayloadInput {
  /** The time of the last pass, or `null` before the first pass. */
  readonly at: Instant | null;
  /** The time of the read. */
  readonly now: Instant;
  /** The health of each source at the last pass. */
  readonly sources: readonly SourceHealth[];
  /** The lateness of each expectation at the last pass. */
  readonly lateness: readonly Lateness[];
  /** The coverage of each kind at each place at the last pass. */
  readonly coverage: readonly Coverage[];
  /** The watch of each other copy at the time of the read. */
  readonly copies: readonly CopyWatch[];
  /** The quota of each channel at the time of the read. */
  readonly quotas: readonly ChannelQuota[];
  /** The balance of each provider account that has a read. */
  readonly balances: readonly ProviderBalance[];
  /** The health of each read on a schedule, other than the balances, at the time of the read. */
  readonly reads: readonly ReadHealth[];
  /** The channels of this copy at the time of the read (AL-65). The default is no channel. */
  readonly channels?: readonly ChannelSnapshot[];
  /** The policy of the down channels. The default is `DEFAULT_CHANNEL_DOWN`. */
  readonly channelDown?: ChannelDownPolicy;
  /** The reach of the channels in the configuration. A channel with no entry is a channel of a person. */
  readonly channelReach?: ChannelReachConfig;
  /** The overdue sends of each channel at the last pass. The default is none. */
  readonly overdue?: readonly { readonly channel: ChannelId; readonly sends: number; readonly since: Instant }[];
  /** The secrets that the message of each failure must not hold, for example each value of `secrets.env`. The default is none. */
  readonly secrets?: readonly Secret[];
  /** The time with no good fetch after which a down source is in `longDown`. The default is `LONG_DOWN_AFTER`. */
  readonly longDownAfter?: Duration;
  /** The last hold of the runtime before its start. The default is no hold. */
  readonly lastHold?: LastHold;
  /** The address of the view of one trace, a template with `{traceId}`. The default is no view. */
  readonly traceView?: string;
}

/**
 * This function gives the message of a failure for the payload. The steps are in this order:
 *
 * 1. `redactSecrets` of `@mark1russell7/text` removes each form of each secret of `secrets`.
 * 2. `redactSecretShapes` removes each token of a known shape (`SECRET_SHAPES`) and each value after the name of a
 *    secret (`CONTEXT_SHAPES`).
 * 3. The user part of each URL goes (`URL_USER_SHAPE`).
 * 4. The path, the query and the fragment of each URL go (`URL_PATH_SHAPE`). The scheme and the host stay.
 * 5. Each run of white space becomes one space, and the message is cut to `FAILURE_MESSAGE_LIMIT` code units.
 *
 * It gives `undefined` for a message with no text.
 */
export function failureMessage(message: string, secrets: readonly Secret[] = []): string | undefined {
  const known = secrets.length === 0 ? message : redactSecrets(message, secrets);
  const shaped = redactSecretShapes(known, { shapes: [...SECRET_SHAPES, ...CONTEXT_SHAPES] });
  const users = redactSecretShapes(shaped, { shapes: [URL_USER_SHAPE] });
  const text = redactSecretShapes(users, { shapes: [URL_PATH_SHAPE], mark: "/…" }).replace(/\s+/gu, " ").trim();
  if (text === "") return undefined;
  if (text.length <= FAILURE_MESSAGE_LIMIT) return text;
  // The limit counts code units, as the schema does. A cut does not split a surrogate pair.
  const cut = text.slice(0, FAILURE_MESSAGE_LIMIT - 1);
  return `${/[\uD800-\uDBFF]$/u.test(cut) ? cut.slice(0, -1) : cut}…`;
}

/**
 * This function gives the health of a source for the payload. The last failure keeps its time and its kind, and its
 * message after `failureMessage` with `secrets`.
 */
export function sourceHealthView(health: SourceHealth, secrets: readonly Secret[] = []): SourceHealthView {
  const { lastFailure, ...rest } = health;
  if (lastFailure === undefined) return rest;
  const message = failureMessage(lastFailure.failure.message, secrets);
  return { ...rest, lastFailure: { at: lastFailure.at, kind: lastFailure.failure.kind, ...(message === undefined ? {} : { message }) } };
}

/** This function gives the text of the overdue sends. The age is in full hours, or in full minutes below 1 hour. */
function overdueText(sends: number, age: Duration): string {
  const unit = age < HOUR ? MINUTE : HOUR;
  return `${String(sends)} ${sends === 1 ? "send is" : "sends are"} overdue. The oldest is ${durationText(Math.max(0, Math.floor(age / unit)) * unit)} after its due time.`;
}

/** This function gives the health of one channel: its down flag under the policy, its reach and its overdue sends. */
function channelHealth(snapshot: ChannelSnapshot, input: HealthPayloadInput): ChannelHealth {
  const overdue = input.overdue?.find((entry) => entry.channel === snapshot.channel);
  return {
    ...snapshot,
    down: snapshot.run !== undefined && runOpens(snapshot.run, input.channelDown ?? DEFAULT_CHANNEL_DOWN),
    reach: channelReach(input.channelReach, snapshot.channel),
    ...(overdue === undefined ? {} : { overdue: { sends: overdue.sends, since: overdue.since, text: overdueText(overdue.sends, input.now - overdue.since) } }),
  };
}

/**
 * This function gives the payload of the health route. It keeps the order of each list of its input. The core gives the
 * stages, thus the page and the system reports agree on each stage.
 */
export function healthPayload(input: HealthPayloadInput): HealthPayload {
  const { at, now } = input;
  const views = input.sources.map((health) => sourceHealthView(health, input.secrets ?? []));
  return {
    format: HEALTH_FORMAT,
    at,
    now,
    sources: views,
    longDown: longDown(views, now, input.longDownAfter),
    lateness: input.lateness,
    coverage: input.coverage,
    copies: input.copies.map((watch) => ({ copy: watch.copy, stages: copyStages(watch, now), ...(watch.read === undefined ? {} : { read: watch.read }) })),
    quotas: input.quotas.map((quota) => ({ quota, stages: quotaStages(quota) })),
    balances: input.balances.map((balance) => ({ balance, stages: balanceStages(balance, now) })),
    reads: input.reads,
    channels: (input.channels ?? []).map((snapshot) => channelHealth(snapshot, input)),
    ...(input.lastHold === undefined ? {} : { lastHold: input.lastHold }),
    ...(input.traceView === undefined ? {} : { traceView: input.traceView }),
  };
}
