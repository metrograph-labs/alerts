/**
 * This module makes the instance of the owner from the private configuration. The instance has the
 * sources, the Pushover channel, the Twilio call channel, the runtime and its loop. The entry `main.ts` reads the files, and it gives the
 * clocks and the transports. This module reads no file, no environment variable and no clock.
 */
import { delay, frameClock, wallClock, type Clock, type WallClock } from "@mark1russell7/algebra/clock";
import {
  answeredWatch,
  balanceFloors,
  channelDownPolicy,
  CLOCK_STEP_ABOVE,
  configuredExpectations,
  DEFAULT_LINK_POLICY,
  expectationProblems,
  foreignIncidents,
  healthPayload,
  machineChannels,
  feedSteps,
  historySteps,
  interestsPayload,
  linkRule,
  coverageKinds,
  localPlaces,
  passPlaces,
  lastRound,
  pollPeriod,
  staleMovingPlaces,
  mapPayload,
  ONLY_COPY,
  optedIn,
  placeLabels,
  placeCodesWithContaining,
  policyWithPriors,
  rankDelayOf,
  rankFloors,
  policyWithSoftware,
  sendLimitsOf,
  throttleOf,
  sourceCovers,
  sourcePlaces,
  sourceNear,
  STORE_FILL_WINDOW,
  type Address,
  type AlertConfig,
  type ChannelDescriptor,
  type ChannelId,
  type ChannelProcedures,
  type ChannelQuota,
  type LoopBlock,
  type LastEndReport,
  type LogIntegrity,
  type ContactServices,
  type CopySettings,
  type Duration,
  type Expectation,
  type ExpectationConfig,
  type HealthPayload,
  type LastHold,
  type FeedPayload,
  type HistoryPayload,
  type InterestsPayload,
  type Instant,
  type PlaceConfig,
  type Position,
  type PositionFix,
  type RegionCode,
  statusWatches,
  type StalePlace,
  type WatchedPlace,
  type MapPayload,
  type NodeKey,
  type OptInRecord,
  type ParsedConfig,
  type Report,
  type ScorePriors,
  type SecretLookup,
  type SourceDescriptor,
  type SourceProcedures,
  type SpendConfig,
  type CheckInConfig,
  type MessagePress,
} from "@mark1russell7/alerts";
import { placeContaining, withRegionAliases, withSourceRegions } from "./containing.ts";
import {
  CHANNEL_ID as TWILIO_CHANNEL,
  createTwilioCallChannel,
  createTwilioTextChannel,
  readTwilioBalance,
  readTwilioReplies,
  readTwilioSpend,
  TEXT_CHANNEL_ID,
  TWILIO_CALL_COST_USD,
  TWILIO_CALL_TIMEOUT_MS,
  TWILIO_TEXT_COST_USD,
  twilioCallDescriptor,
  twilioCallServices,
  twilioSetupProblems,
  twilioTextDescriptor,
  twilioTextServices,
  type BundleStore,
  checkInPressUrl,
  readAckPress,
  readCheckInPresses,
  type TextOptIn,
  type TwilioCredentials,
  type TwilioFetch,
} from "@mark1russell7/alerts-channel-twilio";
import { createWebhookChannel, parseWebhookSecrets, WEBHOOK_CHANNEL, webhookDescriptor, type WebhookFetch, type WebhookSecret } from "@mark1russell7/alerts-channel-webhook";
import { createEmailChannel, EMAIL_ADDRESS_PATTERN, EMAIL_CHANNEL, emailDescriptor, type EmailTransport, type SmtpConnection } from "@mark1russell7/alerts-channel-email";
import { commandLink, MESH_CHANNEL, meshChannel, meshDescriptor, meshProblems, meshReceiver, meshReceiverWorker, type LineReader, type LinkRunner, type MeshChannelOptions } from "@mark1russell7/alerts-channel-mesh";
import { commandSounder, createSounderChannel, SOUNDER_CHANNEL, sounderDescriptor, sounderProblems, type CommandRunner, type SounderChannelOptions } from "@mark1russell7/alerts-channel-sounder";
import { CHANNEL_ID, createPushoverChannel, isPushoverKey, pushoverDescriptor, PUSHOVER_REPEAT_MS, PUSHOVER_TIMEOUT_MS, type PushoverChannelOptions } from "@mark1russell7/alerts-channel-pushover";
import { hostRests, type RequestObserver, type RequestPace } from "@mark1russell7/alerts-fetch";
import { createEmscSource, EMSC_DESCRIPTOR } from "@mark1russell7/alerts-source-emsc";
import { createIpawsSource, IPAWS_DESCRIPTOR, WEA_EXPECTATION } from "@mark1russell7/alerts-source-ipaws";
import { createShapeStore, type ShapeCache, type ShapeStore } from "@mark1russell7/alerts-shapes-nws";
import { createNwsSource, NWS_DESCRIPTOR } from "@mark1russell7/alerts-source-nws-api";
import { COPY_EXPECTATION, createNwwsSource, SOURCE_ID as NWWS_SOURCE, type NwwsAccount, type OpenSession } from "@mark1russell7/alerts-source-nwws";
import type { StartProgram } from "@mark1russell7/alerts-source-nwr/receiver";
import { createOsvSource, OSV_PROVIDERS, osvDescriptor, type OsvFetchOptions } from "@mark1russell7/alerts-source-osv";
import { createRansomSource, RANSOM_PROVIDERS, ransomDescriptor, type RansomFetchOptions } from "@mark1russell7/alerts-source-ransomware";
import { createNoticeSource, NOTICE_PROVIDERS, noticeDescriptor, type NoticeFetchOptions } from "@mark1russell7/alerts-source-breach-notices";
import { createFdicSource, FDIC_DESCRIPTOR } from "@mark1russell7/alerts-source-fdic";
import { createFedSource, FED_DESCRIPTOR } from "@mark1russell7/alerts-source-fed-rss";
import { createManifoldSource, MANIFOLD_DESCRIPTOR } from "@mark1russell7/alerts-source-manifold";
import { createFuelSource, createFxSource, createVixSource, FX_PROVIDER, VIX_PROVIDER, type OpenPriceOptions } from "@mark1russell7/alerts-source-market-prices";
import { createNasdaqHaltsSource, HALTS_DESCRIPTOR } from "@mark1russell7/alerts-source-nasdaq-halts";
import { createGfzSource, createIndexSource, GFZ_DESCRIPTOR, HP30_DESCRIPTOR, HP30_INDEX, type GfzFetchOptions } from "@mark1russell7/alerts-source-gfz";
import { createCatalogFetch, createGtfsSource, createStaticFetch, type CatalogCopy, type FeedPlaces, type GtfsFeed, type GtfsFetchOptions } from "@mark1russell7/alerts-source-gtfs-alerts";
import { createEnergyChartsSource, ENERGY_CHARTS_DESCRIPTOR } from "@mark1russell7/alerts-source-energy-charts";
import { createEia930Source, type Eia930FetchOptions } from "@mark1russell7/alerts-source-eia-930";
import { createFirmsSource, type FirmsFetchOptions } from "@mark1russell7/alerts-source-firms";
import { createFaaSource, FAA_DESCRIPTOR } from "@mark1russell7/alerts-source-faa";
import { createNdwSource, NDW_DESCRIPTOR } from "@mark1russell7/alerts-source-ndw";
import { createLadder, DEFAULT_KEEP_AT, DEFAULT_PRICES, DEFAULT_RULES, DEFAULT_RUNGS, type Ask } from "@mark1russell7/alerts-news-reader";
import { createNewsSource, createNominatimGeocoder, NEWS_KINDS, NEWS_SPEND_KEY, newsSpendQuota, quotaSpendStore, type NewsFetchOptions } from "@mark1russell7/alerts-source-news";
import { createRailSource, RAIL_DESCRIPTOR } from "@mark1russell7/alerts-source-digitraffic-rail";
import { createKevSource, KEV_DESCRIPTOR } from "@mark1russell7/alerts-source-cisa-kev";
import { CERT_PROVIDERS, certDescriptor, createCertSource, type CertFetchOptions } from "@mark1russell7/alerts-source-cert-feeds";
import { createCsafSource, CSAF_PROVIDERS, csafDescriptor, type CsafFetchOptions } from "@mark1russell7/alerts-source-csaf";
import { createGdeltSource, GDELT_DESCRIPTOR } from "@mark1russell7/alerts-source-gdelt";
import { RADAR_SOURCES, type RadarSourceOptions } from "@mark1russell7/alerts-source-cloudflare-radar";
import { AWS_DOMAIN, AWS_KIND, createAwsSource } from "@mark1russell7/alerts-source-aws";
import { AZURE_DOMAIN, AZURE_KIND, createAzureSource } from "@mark1russell7/alerts-source-azure";
import { createBomSwsSource, type BomSwsFetchOptions } from "@mark1russell7/alerts-source-bom-sws";
import { createGcpSource, GCP_KIND, GOOGLE_DASHBOARDS, type GcpFetchOptions } from "@mark1russell7/alerts-source-gcp";
import { createStatusPageSource, endpointKey, pagesFor, watchReads, type StatusPage, type StatusPageFetchOptions } from "@mark1russell7/alerts-source-statuspage";
import { createSwpcSource, SWPC_DESCRIPTOR } from "@mark1russell7/alerts-source-swpc";
import { createTsunamiSource, descriptorOf as tsunamiDescriptor, TSUNAMI_CENTERS, type TsunamiCenter, type TsunamiFetchOptions } from "@mark1russell7/alerts-source-tsunami";
import { createUsgsSource, USGS_DESCRIPTOR } from "@mark1russell7/alerts-source-usgs";
import { createWikimediaSource, type WikimediaFetchOptions } from "@mark1russell7/alerts-source-wikimedia";
import { err, ok, type Result } from "@mark1russell7/optional";
import type { WorkerLoop } from "@mark1russell7/service";
import { quotaGate, type FetchLike, type QuotaStore, type Transport } from "polite-crawler/api";
import { DEFAULT_POLICY, HostScheduler, type PolitenessPolicy } from "polite-crawler/politeness";
import type { RestTransport } from "@procedures/gh";
import type { Meter } from "@opentelemetry/api";
import type { UseRead } from "@mark1russell7/stack-spend";
import { limitProblems, limitWatches, type LimitWatch } from "./use.ts";
import { JOINT_CHECK, jointReader, jointWatch, type CopyCheck, type JointWatch } from "./joint.ts";
import { codeAge } from "./code-age.ts";
import { commandLines, commandRunner, driftWatch, type DriftRunner, type DriftWatch } from "./drift.ts";
import type { LedgerCheck } from "./gap-ledger.ts";
import type { HeartbeatOptions } from "./heartbeat.ts";
import { END_GROUP, endGroup, type EndGroup } from "./repeated-ends.ts";
import { hostMemoryWatch, memoryWatchSettings } from "./host-memory.ts";
import { billingWatch, type BillingWatch } from "./billing.ts";
import { keptReportsWatch, type KeptPage, type KeptReports } from "./kept-reports.ts";
import { chainPaths, chainProblems, chainWatch, readChain, type ChainPaths } from "./chain.ts";
import { balanceWatch, SPEND_UNIT, spendEntryOf, spendGates, spendQuota, spendUnits, spendWatch, type BalanceWatch, type SpendGates, type SpendWatch } from "./balance.ts";
import { spendUseReads } from "./spend-use.ts";
import { replyWatch, type ReplyWatch } from "./replies.ts";
import { parseSecrets, requireKey, SECRETS_FILE, type FileText, type InstanceCheck } from "./config.ts";
import { CLOCK_SKEW_LIMIT, COPY_FILE, COPY_TOKEN_KEY, EXCHANGE_EVERY, EXCHANGE_LIMIT } from "./copy.ts";
import { overdueLimit, type DeliveryOptions } from "./delivery.ts";
import { copyDrills, watchedDrills } from "./drills.ts";
import { tracedEmailTransport } from "./email-transport.ts";
import { NEWS_MODEL_KEYS, newsModelRule, tracedAsk } from "./news-ask.ts";
import type { CheckInOptions } from "./checkins.ts";
import { ackLink } from "./ack-page.ts";
import { ackPressReads, callPresses } from "./ack-press.ts";
import { checkInLink } from "./checkin-page.ts";
import { pressTap, pressWatch, type PressWatch } from "./presses.ts";
import { phasedSteps, type PhaseScope } from "./block-watch.ts";
import { runSlices } from "@mark1russell7/service/slices";
import type { RuntimeLog } from "./log.ts";
import { createLoop, loopTimes, shortestFetchLimit, type LoopTimes, type RuntimeLoop } from "./loop.ts";
import { runtimeMetrics, type RuntimeLevels } from "./metrics.ts";
import type { ApiOptions, HostsPayload } from "./api.ts";
import { measuredLimits, requestSignals, type RequestTimes } from "./request-times.ts";
import { outageDeploy, outageDeployWorker, outageSetup, type OutageDeployWorker } from "./outage.ts";
import { exchangeLoop, exchangeWorker, type EntriesSource, type ExchangeCall, type ExchangeRound, type ExchangeWorker, type PeerMemory, type TakeNote } from "./peers.ts";
import { channelQuota } from "./quota.ts";
import { keptPass, openRuntime, type CopyChecks, type KeptPass, type Pass, type Runtime, type RuntimeOptions } from "./runtime.ts";
import { processHeapLimit, routeLine, type RouteLine } from "./route-line.ts";
import type { FoldContext } from "./state.ts";
import { contextKey, contextKeyParts, upgradeContextKeys, START_SNAPSHOT_EVERY, START_SNAPSHOT_FLOOR, type ContextKeyParts } from "./start-snapshot.ts";
import { addZoneCodes, codesAtFix, keepShapes, phasedCache, placeCodesKey, refreshUntil, shapeSources, statesOf, type InstanceShapes, type ShapeOutcome, type ZoneCodeCounts } from "./shapes.ts";
import { chooseFeeds, feedsKey, keepTransit, type ChosenFeeds, type InstanceTransit, type TransitCache, type TransitOutcome } from "./transit.ts";
import { entryPlaces, keepTransitPlaces, PLACES_START_DELAY, placesKey, type PlacesEntry, type PlacesOutcome, type TransitPlacesCache } from "./transit-places.ts";
import { fixReads, type PositionIntake } from "./position-intake.ts";
import { reportSource, type ReportIntake } from "./report-intake.ts";
import { tellSource, type TellIntake } from "./tell-intake.ts";
import { touchAnswers } from "./touch-answer.ts";
import { DELAY_LIMITS, nextFetch } from "./view.ts";
import { weatherRadioProblems, weatherRadioSource } from "./weather-radio.ts";
import { relayedFetch } from "./webhook-relay.ts";

/** The name of the secret that holds the API token of the Pushover application. */
export const PUSHOVER_TOKEN = "PUSHOVER_APP_TOKEN";

/** The name of the key of `secrets.env` that holds the address of the outside heartbeat. */
export const PING_URL_KEY = "HEALTHCHECKS_PING_URL";

/**
 * The name of the optional key of `secrets.env` that holds the address of a second check: the loud
 * check. Its integration makes a phone call to the person, and it shares no channel with the instance. The
 * heartbeat sends each ping to the first check of the copy, and only the success pings to the loud check (AL-100).
 * Thus the loud check goes down only when no copy can tell the person. Without the key, nothing changes.
 */
export const LOUD_PING_URL_KEY = "HEALTHCHECKS_LOUD_PING_URL";

/**
 * The steady run of a copy before its first success ping to the loud check: 5 minutes after its first pass (AL-100).
 * On 2026-11-21, the starts of a copy with too little memory stopped after one to three minutes of passes. Each of their
 * success pings ended the down of the loud check, and the next down called again. A copy that stops in this time sends
 * no success, thus one outage gives one call.
 */
export const LOUD_STEADY: Duration = 5 * 60_000;

/**
 * This function tells if a start is steady: its passes span `LOUD_STEADY` or more (AL-108). It is the rule of the first
 * success ping to the loud check. The answer of the exchange tells it to each other copy.
 */
export const steadyPasses = (first: Pick<Pass, "at"> | undefined, last: Pick<Pass, "at"> | undefined): boolean => first !== undefined && last !== undefined && last.at - first.at >= LOUD_STEADY;

/**
 * This function gives the key of `secrets.env` with the address of the first check of a copy. Each copy has its own
 * first check, thus a stop of one copy makes its own alert. The default key is `PING_URL_KEY`.
 */
export const pingKeyOf = (copy: CopySettings): string => copy.pingKey ?? PING_URL_KEY;

/** One check of the outside heartbeat: the key of `secrets.env`, its address, and the pings that it gets. */
export interface PingTarget {
  /** The key of the first check of the copy, or `LOUD_PING_URL_KEY`. */
  readonly key: string;
  readonly url: string;
  /** The value `true` gives only the success pings to the check: the option `successOnly` of the heartbeat. The loud check has it. */
  readonly successOnly: boolean;
  /** The wait before the first success ping: the option `steadyAfter` of the heartbeat. It is `LOUD_STEADY` for the loud check, else 0. */
  readonly steadyAfter: Duration;
}

/**
 * This function gives the checks of the outside heartbeat from the secrets: the first check of the copy, then the loud
 * check. A key with an empty value gives no check.
 *
 * - The first check of the copy gets each ping. Thus a fail of the copy goes at once to the owner.
 * - The copies share the loud check, thus it gets only the success pings. It goes down only when the success pings of all
 *   the copies stop for its grace: no copy can tell the person. Thus a fail of one copy makes no call while another copy
 *   works. Its first success ping waits for `LOUD_STEADY` after the first pass of the copy. Thus one outage gives one call.
 */
export function pingTargets(secret: (key: string) => string | undefined, copy: CopySettings = ONLY_COPY): readonly PingTarget[] {
  return [pingKeyOf(copy), LOUD_PING_URL_KEY].flatMap((key): PingTarget[] => {
    const url = secret(key) ?? "";
    const loud = key === LOUD_PING_URL_KEY;
    return url === "" ? [] : [{ key, url, successOnly: loud, steadyAfter: loud ? LOUD_STEADY : 0 }];
  });
}

/**
 * This function gives the option `hold` of the heartbeat of a check. The first check of a copy holds with the group of its
 * repeated ends (`repeated-ends.ts`). The loud check has no hold, because only that check tells a loss of all the copies.
 */
export function pingHold(target: Pick<PingTarget, "successOnly">, group: () => EndGroup | undefined): Pick<HeartbeatOptions, "hold"> {
  return target.successOnly ? {} : { hold: (at, ran) => group()?.(at, ran) ?? false };
}

/**
 * This function gives the option `machineChannels` of the heartbeat of a check, from the reach of the channels in the
 * configuration. The loud check asks if the copy can tell the person, thus a stuck channel of a machine does not stop its
 * success pings. The first check of a copy gets the fail of each channel, thus it has no such option.
 */
export function pingReach(target: Pick<PingTarget, "successOnly">, config: Pick<AlertConfig, "channelReach">): Pick<HeartbeatOptions, "machineChannels"> {
  return target.successOnly ? { machineChannels: machineChannels(config.channelReach) } : {};
}

/**
 * The name of the key of `secrets.env` that holds the key of the management API of Healthchecks.io. The status of
 * `install.ts` reads it. The runtime reads the joint down time of the copies with it (AL-148). With no key or no
 * `LOUD_PING_URL_KEY`, the runtime has no watch of the joint down time and no line of it.
 */
export const CHECKS_KEY = "HEALTHCHECKS_API_KEY";

/** The two keys of the status check of the heartbeat. */
export interface ChecksKeys {
  /** The key of the management API. */
  readonly key: string;
  /** The address of the outside heartbeat. */
  readonly url: string;
  /** The address of the loud check, when `secrets.env` has one. */
  readonly loudUrl?: string;
}

/**
 * This function gives the keys of the status check of the heartbeat from the text of `secrets.env`. The keys are
 * the key of the API, the first check of the copy and the loud check. It parses the text as the start does. A problem holds no value and no path.
 */
export function checksKeys(file: FileText, copy: CopySettings = ONLY_COPY): Result<ChecksKeys, readonly string[]> {
  const keys = parseSecrets(file);
  if (keys.tag === "err") return keys;
  const pingKey = pingKeyOf(copy);
  const key = keys.value[CHECKS_KEY] ?? "";
  const url = keys.value[pingKey] ?? "";
  const loudUrl = keys.value[LOUD_PING_URL_KEY] ?? "";
  if (key === "" || url === "") return err([`The file ${SECRETS_FILE} needs ${CHECKS_KEY} and ${pingKey} for this check.`]);
  return ok(loudUrl === "" ? { key, url } : { key, url, loudUrl });
}

/** The name of the application in the User-Agent of each request. The NWS asks for a name and a contact. */
export const USER_AGENT_NAME = "alerts-runtime";

/**
 * This function gives the User-Agent of each request of the instance: the name, and the contact of the
 * operator when the configuration has one. Without a contact, no request names a person or an account.
 */
export const userAgent = (contact: string | undefined): string => (contact === undefined ? USER_AGENT_NAME : `${USER_AGENT_NAME} (+${contact})`);

// The limits of the delays are in `view.ts`, because the measure of the IEM list reads them too.
export { DELAY_LIMITS };

/**
 * The descriptors of the channels of the instance. The loader of the configuration checks each
 * recipient against this list: the channel of each step, and the fields of each address. Thus the loader
 * and the instance agree on the channels.
 */
export const INSTANCE_CHANNELS: readonly ChannelDescriptor[] = [pushoverDescriptor(), twilioCallDescriptor(), twilioTextDescriptor(), webhookDescriptor(), emailDescriptor(), sounderDescriptor(), meshDescriptor()];

/**
 * The names of the keys of `secrets.env` for the Twilio call channel. The secret is the secret of an API key
 * of the account, not the auth token of the account.
 */
export const TWILIO_KEYS = { accountSid: "TWILIO_ACCOUNT_SID", keySid: "TWILIO_API_KEY_SID", secret: "TWILIO_API_KEY_SECRET", from: "TWILIO_FROM" } as const;

/**
 * The name of the key of `secrets.env` that holds the Twilio number of the texts. A text to a phone in the United States
 * needs a registered sender: the phone of a 10DLC campaign or a verified toll-free phone. Without the key, the instance sends no text.
 */
export const TWILIO_TEXT_FROM_KEY = "TWILIO_TEXT_FROM";

/**
 * The name of the key of `secrets.env` that holds the secrets of the webhook channel (AL-55), in the `whsec_` form of
 * Standard Webhooks. A space splits two secrets, thus a receiver can change its secret with no gap. Without the key, the
 * instance has no webhook channel.
 */
export const WEBHOOK_SECRET_KEY = "WEBHOOK_SECRET";

/** The key of `secrets.env` with the URL of the receiver of the notices of the supervisor of this copy. */
export const SUPERVISOR_WEBHOOK_KEY = "SUPERVISOR_WEBHOOK_URL";

/**
 * The names of the keys of `secrets.env` for the email channel. The user is the address of the sender
 * account, and the password is an app password of that account. The port is optional. Without the keys, the instance has
 * no email channel.
 */
export const EMAIL_KEYS = { host: "EMAIL_SMTP_HOST", port: "EMAIL_SMTP_PORT", user: "EMAIL_SMTP_USER", password: "EMAIL_SMTP_PASSWORD" } as const;

/** The SMTP port with TLS from the start, and the default port. Another port needs STARTTLS. */
export const EMAIL_TLS_PORT = 465;

/** The display name of the sender of each email. */
export const EMAIL_FROM_NAME = "Alerts";

/** The form of the address of the sender account. */
const SENDER_ADDRESS = new RegExp(`^(?:${EMAIL_ADDRESS_PATTERN})$`, "u");

/**
 * This function gives the SMTP connection of the email channel from the secrets.
 *
 * - With no key of `EMAIL_KEYS`, it gives `undefined`. The instance then has no email channel.
 * - With some keys and not all, a bad port or a user that is not an email address, it gives a problem.
 * - A problem names keys, and no value.
 */
export function emailSetup(secret: SecretLookup): Result<SmtpConnection | undefined, readonly string[]> {
  const value = (name: string): string => (secret(name) ?? "").trim();
  const needed = [EMAIL_KEYS.host, EMAIL_KEYS.user, EMAIL_KEYS.password];
  if ([...needed, EMAIL_KEYS.port].every((name) => value(name) === "")) return ok(undefined);
  const missing = needed.filter((name) => value(name) === "");
  if (missing.length > 0) return err([`The secret store has some keys of the email channel, and it has no value for ${missing.join(", ")}. Give all the keys, or none.`]);
  const portText = value(EMAIL_KEYS.port);
  const port = portText === "" ? EMAIL_TLS_PORT : /^\d+$/u.test(portText) ? Number(portText) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return err([`The value of ${EMAIL_KEYS.port} is not a port: a whole number from 1 to 65535.`]);
  const user = value(EMAIL_KEYS.user);
  if (!SENDER_ADDRESS.test(user)) return err([`The value of ${EMAIL_KEYS.user} is not an email address. The user of the sender account is its address.`]);
  return ok({ host: value(EMAIL_KEYS.host), port, secure: port === EMAIL_TLS_PORT, user, password: value(EMAIL_KEYS.password) });
}

/** The User-Agent of each request of the webhook channel. A receiver gets no contact of the configuration. */
export const WEBHOOK_USER_AGENT = "alerts-runtime";

/**
 * This function gives the secrets of the webhook channel from the secret store. With no value of `WEBHOOK_SECRET_KEY`, it
 * gives `undefined`. A bad value gives a problem that names the key and no value.
 */
export function webhookSetup(secret: SecretLookup): Result<readonly WebhookSecret[] | undefined, readonly string[]> {
  const text = secret(WEBHOOK_SECRET_KEY) ?? "";
  if (text.trim() === "") return ok(undefined);
  const parsed = parseWebhookSecrets(text);
  return parsed.ok ? ok(parsed.secrets) : err([`The value of ${WEBHOOK_SECRET_KEY} is not a list of secrets of Standard Webhooks. ${parsed.problem}`]);
}

/** The setup of the Twilio channels: the credentials of the account, the number that calls and the number that texts. */
export interface TwilioSetup {
  readonly credentials: TwilioCredentials;
  readonly from: string;
  /** The number of the text channel and of the texts of the outage call, from the key `TWILIO_TEXT_FROM_KEY`. */
  readonly textFrom?: string;
}

/**
 * This function gives the setup of the Twilio channels from the secrets.
 *
 * - With none of the keys of `TWILIO_KEYS`, it gives `undefined`. The instance then has no call channel and no text channel.
 * - With some keys and not all, or with a value of a bad form, it gives the problems. A problem names keys, and no value.
 * - The key `TWILIO_TEXT_FROM_KEY` is optional. It needs the keys of `TWILIO_KEYS`.
 */
export function twilioSetup(secret: SecretLookup): Result<TwilioSetup | undefined, readonly string[]> {
  const value = (name: string): string => secret(name) ?? "";
  const names = Object.values(TWILIO_KEYS);
  const missing = names.filter((name) => value(name) === "");
  const textFrom = value(TWILIO_TEXT_FROM_KEY);
  if (missing.length === names.length) {
    return textFrom === "" ? ok(undefined) : err([`The secret store has a value for ${TWILIO_TEXT_FROM_KEY}, and no keys of Twilio. Give the keys of Twilio, or remove the value.`]);
  }
  if (missing.length > 0) return err([`The secret store has some keys of Twilio, and it has no value for ${missing.join(", ")}. Give all the keys, or none.`]);
  const setup: TwilioSetup = {
    credentials: { accountSid: value(TWILIO_KEYS.accountSid), keySid: value(TWILIO_KEYS.keySid), secret: value(TWILIO_KEYS.secret) },
    from: value(TWILIO_KEYS.from),
    ...(textFrom === "" ? {} : { textFrom }),
  };
  const problems = twilioSetupProblems(setup.credentials, setup.from, setup.textFrom);
  return problems.length === 0 ? ok(setup) : err(problems.map((problem) => `The keys of Twilio have a problem: ${problem}`));
}

/** The ids of the sources with an account. The field `accounts` of the settings of a copy names only these sources. */
export const ACCOUNT_SOURCES: readonly string[] = [NWWS_SOURCE];

/** This function gives the names of the keys of `secrets.env` for an account of NWWS-OI. The keys of account `n` end in `_n`. */
export function nwwsKeys(account: number): { readonly username: string; readonly password: string } {
  return { username: `NWWS_OI_USER_${String(account)}`, password: `NWWS_OI_PASSWORD_${String(account)}` };
}

/**
 * This function gives the account of the NWWS-OI source of a copy from the secrets. The field `accounts` of the copy gives
 * the number of the account. The default is account 1.
 *
 * - With no key of account 1, and no account in the copy, it gives `undefined`. The instance then has no NWWS-OI source.
 * - With one key of the pair and not the other, it gives a problem. A problem names keys, and no value.
 * - With an account in the copy and no key of that account, it gives a problem.
 */
export function nwwsSetup(secret: SecretLookup, copy: CopySettings = ONLY_COPY): Result<NwwsAccount | undefined, readonly string[]> {
  const account = copy.accounts?.[NWWS_SOURCE];
  const keys = nwwsKeys(account ?? 1);
  const username = secret(keys.username) ?? "";
  const password = secret(keys.password) ?? "";
  if (username !== "" && password !== "") return ok({ username, password });
  const missing = [keys.username, keys.password].filter((name) => (secret(name) ?? "") === "");
  if (missing.length === 1) return err([`The secret store has one key of the NWWS-OI account ${String(account ?? 1)}, and it has no value for ${missing.join(", ")}. Give the two keys, or none.`]);
  if (account === undefined) return ok(undefined);
  return err([`The file ${COPY_FILE} gives the NWWS-OI account ${String(account)} to this copy, and the secret store has no value for ${missing.join(", ")}.`]);
}

/** This function gives the problems of the field `accounts` of a copy: each id of a source with no account. */
function accountProblems(copy: CopySettings): string[] {
  return Object.keys(copy.accounts ?? {})
    .filter((id) => !ACCOUNT_SOURCES.includes(id))
    .map((id) => `The file ${COPY_FILE}: the field accounts names the source ${id}. Only these sources have an account: ${ACCOUNT_SOURCES.join(", ")}.`);
}

/** This function gives the problems of the field `leaveChannels` of a copy: each id that is not a channel of the instance. */
function leaveProblems(copy: CopySettings): string[] {
  const known = INSTANCE_CHANNELS.map((descriptor) => descriptor.id as string);
  return (copy.leaveChannels ?? [])
    .filter((id) => !known.includes(id))
    .map((id) => `The file ${COPY_FILE}: the field leaveChannels names the channel ${id}. The channels of the instance are ${known.join(", ")}.`);
}

/**
 * This function gives the problems of a copy that sends through the webhook relay of another copy (`relayUrl`). Such a copy
 * does not leave the webhook channel, because it then sends nothing through the relay. The receiver is on one computer. Thus
 * the configuration gives the channel the reach `machine`, and a receiver that is off does not stop the loud check. The first
 * check of this copy still tells the failure, as for each stuck send.
 */
export function relayProblems(copy: CopySettings, reach: AlertConfig["channelReach"]): string[] {
  if (!(copy.peers ?? []).some((peer) => peer.relayUrl !== undefined)) return [];
  return [
    ...((copy.leaveChannels ?? []).includes(WEBHOOK_CHANNEL) ? [`The file ${COPY_FILE}: a copy in peers has the field relayUrl, and the field leaveChannels names the channel ${WEBHOOK_CHANNEL}. A copy that leaves the channel sends nothing through the relay.`] : []),
    ...(reach?.[WEBHOOK_CHANNEL] === "machine" ? [] : [`The file ${COPY_FILE}: a copy in peers has the field relayUrl. Then the configuration needs the value machine for the channel ${WEBHOOK_CHANNEL} in channelReach.`]),
  ];
}

/**
 * This function gives the problems of a copy that serves the webhook relay (`relayListen`). The relay sends only to the URL of
 * `SUPERVISOR_WEBHOOK_URL`, and it compares the full text. Thus the webhook channel needs a contact with the same text. A
 * problem holds no URL.
 */
export function relayListenProblems(copy: CopySettings, secret: SecretLookup, contacts: AlertConfig["contacts"]): string[] {
  if (copy.relayListen === undefined) return [];
  const url = (secret(SUPERVISOR_WEBHOOK_KEY) ?? "").trim();
  if (url === "") return [`The file ${COPY_FILE} has the field relayListen. Then the file secrets.env needs the key ${SUPERVISOR_WEBHOOK_KEY}, the URL of the receiver.`];
  const same = contacts.some((contact) => contact.channel === WEBHOOK_CHANNEL && contact.address["url"] === url);
  return same ? [] : [`The file ${COPY_FILE} has the field relayListen, and the value of ${SUPERVISOR_WEBHOOK_KEY} is not the URL of a contact of the channel ${WEBHOOK_CHANNEL}. The relay then refuses each message.`];
}

/**
 * This function gives the options of the sounder channel of a copy (AL-41), or `undefined` when the copy has no field
 * `sounder`. Each device starts its programs with the runner `run`, with no shell.
 */
export function sounderOptions(copy: CopySettings, run: CommandRunner, now: () => Instant = Date.now): SounderChannelOptions | undefined {
  const sounder = copy.sounder;
  if (sounder === undefined) return undefined;
  const sounders = Object.fromEntries(
    Object.entries(sounder.devices).map(([name, device]) => [
      name,
      commandSounder({ sound: device.sound, run, ...(device.levels === undefined ? {} : { levels: device.levels }), ...(device.probe === undefined ? {} : { probe: device.probe }) }),
    ]),
  );
  return { sounders, now, ...(sounder.sounds === undefined ? {} : { sounds: sounder.sounds }), ...(sounder.gapMs === undefined ? {} : { gapMs: sounder.gapMs }) };
}

/**
 * This function gives the problems of the field `sounder` of a copy (AL-41). These are the problems of `sounderProblems`.
 * Also, a copy with a sounder does not leave the channel to the other copies. The problems name no program and no argument.
 */
export function copySounderProblems(copy: CopySettings): string[] {
  const options = sounderOptions(copy, () => Promise.resolve({ exitCode: 0 }));
  if (options === undefined) return [];
  const left = (copy.leaveChannels ?? []).includes(SOUNDER_CHANNEL)
    ? [`The file ${COPY_FILE}: the copy has the field sounder, and its field leaveChannels names the channel ${SOUNDER_CHANNEL}. Remove one of the two.`]
    : [];
  return [...sounderProblems(options).map((problem) => `The file ${COPY_FILE}: the field sounder: ${problem}`), ...left];
}

/** The link programs of the mesh channel of a copy: the runner of the program `send` and the reader of the program `listen`. */
export interface MeshPrograms {
  readonly run: LinkRunner;
  readonly read: LineReader;
}

/**
 * This function gives the options of the mesh channel of a copy (AL-41-wire), with no receiver and no clock. It gives
 * `undefined` when the copy has no field `mesh`. The link starts its two programs with `programs`, with no shell.
 *
 * @throws RangeError when a program of the link is empty (`copyMeshProblems` tells it first)
 */
export function meshLinkOptions(copy: CopySettings, programs: MeshPrograms): Omit<MeshChannelOptions, "receiver" | "clock"> | undefined {
  const mesh = copy.mesh;
  if (mesh === undefined) return undefined;
  return {
    link: commandLink({ send: mesh.send, listen: mesh.listen, run: programs.run, read: programs.read }),
    node: mesh.node,
    ...(mesh.ackNodes === undefined ? {} : { ackNodes: mesh.ackNodes }),
    ...(mesh.beatMs === undefined ? {} : { beatMs: mesh.beatMs }),
    ...(mesh.levels === undefined ? {} : { levels: mesh.levels }),
  };
}

/**
 * This function gives the problems of the field `mesh` of a copy (AL-41-wire). These are the problems of `meshProblems`.
 * Also, a copy with a mesh channel does not leave the channel to the other copies. The problems name no program and no argument.
 */
export function copyMeshProblems(copy: CopySettings): string[] {
  const mesh = copy.mesh;
  if (mesh === undefined) return [];
  const empty = [mesh.send, mesh.listen].some((argv) => argv.length === 0 || argv.some((arg) => arg.length === 0));
  if (empty) return [`The file ${COPY_FILE}: the field mesh: a program of the link is empty.`];
  const options = meshLinkOptions(copy, { run: () => Promise.resolve({ exitCode: 0 }), read: async function* () {} });
  const problems = options === undefined ? [] : meshProblems({ ...options, receiver: meshReceiver({ clock: { now: () => 0 } }) });
  const left = (copy.leaveChannels ?? []).includes(MESH_CHANNEL)
    ? [`The file ${COPY_FILE}: the copy has the field mesh, and its field leaveChannels names the channel ${MESH_CHANNEL}. Remove one of the two.`]
    : [];
  return [...problems.map((problem) => `The file ${COPY_FILE}: the field mesh: ${problem}`), ...left];
}

/**
 * This function gives the problems of the field `news` of a copy. A cap needs a model port, because the cap alone
 * reads nothing. A geocoder needs a cap, because only a model names a place.
 *
 * @param models - true when the instance has the option `newsAsk`
 */
export function copyNewsProblems(copy: CopySettings, models: boolean): string[] {
  const news = copy.news;
  if (news === undefined) return [];
  return [
    ...(news.cap !== undefined && !models ? [`The file ${COPY_FILE}: the field news has a cap, and this runtime has no language model. Give the keys of the federation rule (${NEWS_MODEL_KEYS.federationRuleId} and ${NEWS_MODEL_KEYS.organizationId}), or remove the cap: then the free rules read the news.`] : []),
    ...(news.geocode === true && news.cap === undefined ? [`The file ${COPY_FILE}: the field news has the geocoder and no cap. Only a language model names a place. Give a cap, or remove geocode.`] : []),
  ];
}

/** The parts of the news reader of a copy: the model port and the store of the counts of the spend. */
export type NewsOptions = Pick<InstanceOptions, "copy" | "newsAsk" | "spendStore">;

/**
 * This function gives the factory of the news source of a copy, or `undefined` when the copy has no field `news`.
 *
 * - With no cap, the free rules read each article. No request goes to a model or to the geocoder.
 * - With a cap, the ladder reads each article with the port `newsAsk`. The count of the spend is in `spendStore`, so
 *   the cap holds across a restart.
 * - With a cap and no port, the factory gives the reader of the free rules. The start stops then (`copyNewsProblems`).
 *
 * @throws Error when the copy has a cap and the options have a port and no store
 */
export function newsFactory(options: NewsOptions, now: () => Instant): ((options: Pick<NewsFetchOptions, "pace" | "transport" | "userAgent">) => SourceProcedures) | undefined {
  const news = (options.copy ?? ONLY_COPY).news;
  if (news === undefined) return undefined;
  const { cap, geocode } = news;
  const { newsAsk: ask, spendStore: store } = options;
  if (cap === undefined || ask === undefined) return createNewsSource;
  if (store === undefined) throw new Error("The copy has a cap of the news reader, and the instance has no store for its count.");
  const ladder = createLadder({ rules: DEFAULT_RULES, rungs: DEFAULT_RUNGS, kinds: NEWS_KINDS, keepAt: DEFAULT_KEEP_AT, cap, prices: DEFAULT_PRICES }, tracedAsk(ask));
  const spend = quotaSpendStore(quotaGate(newsSpendQuota(cap), { key: NEWS_SPEND_KEY, store, now }));
  return (fetchOptions) => createNewsSource({ ...fetchOptions, ladder, spend, ...(geocode === true ? { geocoder: createNominatimGeocoder(fetchOptions) } : {}) });
}

/**
 * This function gives the factory of the reader of the edits of Wikipedia, or `undefined` when the copy has no field `attention`. The
 * field has the most megabytes of the stream in one day.
 */
export function attentionFactory(options: Pick<InstanceOptions, "copy" | "streamOpen">): ((options: Pick<WikimediaFetchOptions, "pace" | "transport" | "userAgent">) => SourceProcedures) | undefined {
  const attention = (options.copy ?? ONLY_COPY).attention;
  if (attention === undefined) return undefined;
  const open: FetchLike = options.streamOpen ?? ((url, init) => fetch(url, init));
  return (fetchOptions) => createWikimediaSource({ ...fetchOptions, open, bytesPerDay: attention.megabytesPerDay * 1_000_000 });
}

/**
 * This function gives the channels that the instance sends on. Pushover is always one. The Twilio call channel needs the keys of
 * `TWILIO_KEYS`, and the text channel also needs `TWILIO_TEXT_FROM_KEY`. The webhook channel needs `WEBHOOK_SECRET_KEY`, and the email channel needs
 * `EMAIL_KEYS`. The sounder channel needs the field `sounder` of the copy (AL-41). The mesh channel needs the field `mesh` (AL-41-wire). A step on another channel of `INSTANCE_CHANNELS` stops the start.
 */
export function instanceSenders(secret: SecretLookup, copy: CopySettings = ONLY_COPY): readonly ChannelId[] {
  const webhook = webhookSetup(secret);
  const email = emailSetup(secret);
  const hooks = [
    ...(webhook.tag === "ok" && webhook.value !== undefined ? [WEBHOOK_CHANNEL] : []),
    ...(email.tag === "ok" && email.value !== undefined ? [EMAIL_CHANNEL] : []),
    ...(copy.sounder === undefined ? [] : [SOUNDER_CHANNEL]),
    ...(copy.mesh === undefined ? [] : [MESH_CHANNEL]),
  ];
  const twilio = twilioSetup(secret);
  if (twilio.tag === "err" || twilio.value === undefined) return [CHANNEL_ID, ...hooks];
  return twilio.value.textFrom === undefined ? [CHANNEL_ID, TWILIO_CHANNEL, ...hooks] : [CHANNEL_ID, TWILIO_CHANNEL, TEXT_CHANNEL_ID, ...hooks];
}

/** The tsunami warning centers of the NWS. Each center is a source of its own, with its own health. */
const TSUNAMI = [TSUNAMI_CENTERS.ntwc, TSUNAMI_CENTERS.ptwc] as const;

/** This function gives the factory of the source of one tsunami warning center. */
const tsunamiFactory =
  (center: TsunamiCenter) =>
  (options: Omit<TsunamiFetchOptions, "center">): SourceProcedures =>
    createTsunamiSource({ ...options, center });

/** This function gives the factory of the source of one transit feed. */
const transitFactory =
  (feed: GtfsFeed, places: () => FeedPlaces | undefined) =>
  (options: Omit<GtfsFetchOptions, "feed" | "places">): SourceProcedures =>
    createGtfsSource({ ...options, feed, places });

/** This function tells if the instance reads the static feeds of its transit feeds (AL-83). */
const readsStatics = (options: Pick<InstanceOptions, "transit" | "transitPlaces" | "staticTransport">): boolean =>
  options.transit !== undefined && options.transitPlaces !== undefined && options.staticTransport !== undefined;

/** This function gives the factory of the source of one status page. */
const statusPageFactory =
  (page: StatusPage) =>
  (options: Omit<StatusPageFetchOptions, "page">): SourceProcedures =>
    createStatusPageSource({ ...options, page });

/**
 * The name of the key of `secrets.env` that holds the API key of the Space Weather Services of BoM. With the key, the
 * instance reads BoM: a third origin of the geomagnetic storm, apart from the SWPC and GFZ.
 */
export const BOM_SWS_KEY = "BOM_SWS_API_KEY";

/** This function gives the factory of the BoM source with the key of the secrets. The key goes only into the body of each POST. */
const bomFactory =
  (apiKey: string) =>
  (options: Omit<BomSwsFetchOptions, "apiKey">): SourceProcedures =>
    createBomSwsSource({ ...options, apiKey });

/**
 * The name of the key of `secrets.env` that holds the API key of EIA. With the key, the instance reads EIA-930: the hourly
 * demand of each balancing authority of the United States, with its day-ahead forecast. It also reads the fuel prices of EIA.
 */
export const EIA_KEY = "EIA_API_KEY";

/**
 * This function gives the factory of the EIA-930 source with the key of the secrets. The API takes the key only in the
 * query of the URL. The source removes it from each URL and each message that it gives.
 */
const eiaFactory =
  (apiKey: string) =>
  (options: Omit<Eia930FetchOptions, "apiKey">): SourceProcedures =>
    createEia930Source({ ...options, apiKey });

/** This function gives the factory of the source of the fuel prices of EIA. It uses the same key, with the same rule. */
const fuelFactory =
  (apiKey: string) =>
  (options: OpenPriceOptions): SourceProcedures =>
    createFuelSource({ ...options, apiKey });

/**
 * The name of the key of `secrets.env` that holds the map key of NASA FIRMS. With the key, the instance reads the VIIRS
 * satellite hotspots near each place that shares its position with the source (`readsFirms`).
 */
export const FIRMS_KEY = "FIRMS_MAP_KEY";

/**
 * This function gives the factory of the FIRMS source with the key of the secrets. The API takes the key only in the path
 * of the URL. The source removes it from each URL and each message that it gives.
 */
const firmsFactory =
  (mapKey: string) =>
  (options: Omit<FirmsFetchOptions, "mapKey">): SourceProcedures =>
    createFirmsSource({ ...options, mapKey });

/**
 * The name of the key of `secrets.env` that holds the API token of Cloudflare Radar. With the token, the instance reads
 * the lists of Radar. They are the confirmed internet outages, the traffic anomalies, the route hijacks, the route leaks, the
 * attacks and the DNS failures.
 */
export const CLOUDFLARE_RADAR_KEY = "CLOUDFLARE_RADAR_TOKEN";

/** This function gives the factories of the Radar sources with the token of the secrets. The token goes only into the header `authorization`. */
const radarFactories = (token: string) =>
  RADAR_SOURCES.map(
    (create) =>
      (options: Omit<RadarSourceOptions, "token">): SourceProcedures =>
        create({ ...options, token }),
  );

/**
 * The feeds of the cloud providers: the dashboards of Google (Google Cloud and Firebase), AWS and Azure. A report of such
 * a feed has no area. Thus the instance reads a feed only when one of its persons can get its reports, with the rule of a
 * status page (`watchReads`). The keys of the products of a dashboard are its keys of components.
 */
const PROVIDER_FEEDS = [
  ...GOOGLE_DASHBOARDS.map((dashboard) => ({
    domain: dashboard.domain,
    kind: GCP_KIND,
    components: dashboard.products.map((product) => endpointKey(product.id, product.name, product.domain)),
    create: (options: Omit<GcpFetchOptions, "dashboard">) => createGcpSource({ ...options, dashboard }),
  })),
  { domain: AWS_DOMAIN, kind: AWS_KIND, create: createAwsSource },
  { domain: AZURE_DOMAIN, kind: AZURE_KIND, create: createAzureSource },
];

/**
 * The descriptors of the sources of the instance. The function `describe` of each source gives the same descriptor.
 * The USGS and EMSC give the earthquakes. Merge rule 3 (`linkRule` of the core) joins their reports of one event.
 * The two tsunami warning centers give the tsunami messages. The SWPC gives the space weather messages.
 *
 * GFZ gives the index Kp, a second origin of the geomagnetic storms. Merge rule 3 joins its storms to the storms of the SWPC.
 * GFZ also gives the index Hp30 of each 30 minutes, as the source `gfz-hp30`. It shows a storm before the end of its interval of Kp.
 *
 * Energy-Charts gives the grid frequency of Continental Europe as indicator readings, and no event. The store of the
 * readings keeps them.
 *
 * CISA KEV gives the known exploited flaws of software, with no area. The work `software` of `WORK_DEFAULTS` in the core
 * names their kind.
 *
 * The CSAF providers (`source-csaf`) give the security advisories of CISA and of vendors of control systems, with no
 * area. No work names their kinds: a person gets an advisory when the person names its CVE id or its kind.
 *
 * The CERT feeds (`source-cert-feeds`) give the alerts and reports of national CERTs, with no area. Only the work
 * `software` names one of their kinds: a flaw that attackers use at this time.
 *
 * The OSV sources (`source-osv`) give the records of malicious packages, with no area. A person gets a record when the
 * person names its package as a purl subject or names its kind. Each new source starts in the observe mode.
 *
 * RansomLook and Ransomfeed (`source-ransomware`) give the victims that ransomware groups claim, with no area. No work
 * names their kind. A person gets a claim when the person names its kind, or names the domain of the victim as a subject.
 *
 * The lists of the attorneys general of California and Washington (`source-breach-notices`) give the data breach notices of
 * organizations, with no area and no subject. A person gets a notice when the person names its kind.
 *
 * Nasdaq Trader (`source-nasdaq-halts`) gives the trading halts of the US equity markets, with no area. The work
 * `finance` of `WORK_DEFAULTS` names the market-wide circuit breakers. A person gets the halt of one security when the
 * person names its symbol as a ticker subject or names its kind.
 *
 * The other sources of the markets have no area too. A person gets their reports from the holdings of the configuration, or by the
 * kind. The FDIC (`source-fdic`) gives the bank failures. The Federal Reserve Board (`source-fed-rss`) gives the releases of the FOMC and
 * the enforcement actions. The prices (`source-market-prices`) are the exchange rates of the European Central Bank and the volatility
 * index of Cboe. Manifold (`source-manifold`) gives the signals of its forecast markets.
 *
 * The instance also reads the status pages that one of its persons can get (`pagesFor` of `source-statuspage`). They are
 * not in this list, because the persons choose them. The feeds of Google Cloud (`source-gcp`), AWS (`source-aws`)
 * and Azure (`source-azure`) have the same rule.
 *
 * BoM (`source-bom-sws`), EIA-930 (`source-eia-930`), the fuel prices of EIA (`source-market-prices`) and the sources of
 * Cloudflare Radar (`source-cloudflare-radar`) are sources only when the secrets have their keys. Thus they are not in the
 * list. Each page, each feed, BoM, EIA and Radar have a longer interval than the shortest interval of the list. Thus the times of the loop stay the same.
 *
 * The news reader (`source-news`) is a source only on the copy with the field `news`.
 */
export const INSTANCE_SOURCES: readonly SourceDescriptor[] = [
  NWS_DESCRIPTOR,
  IPAWS_DESCRIPTOR,
  USGS_DESCRIPTOR,
  EMSC_DESCRIPTOR,
  ...TSUNAMI.map((center) => tsunamiDescriptor(center)),
  SWPC_DESCRIPTOR,
  GFZ_DESCRIPTOR,
  HP30_DESCRIPTOR,
  ENERGY_CHARTS_DESCRIPTOR,
  FAA_DESCRIPTOR,
  NDW_DESCRIPTOR,
  RAIL_DESCRIPTOR,
  KEV_DESCRIPTOR,
  ...CSAF_PROVIDERS.map((provider) => csafDescriptor(provider)),
  ...CERT_PROVIDERS.map((provider) => certDescriptor(provider)),
  ...OSV_PROVIDERS.map((provider) => osvDescriptor(provider)),
  ...RANSOM_PROVIDERS.map((provider) => ransomDescriptor(provider)),
  ...NOTICE_PROVIDERS.map((provider) => noticeDescriptor(provider)),
  HALTS_DESCRIPTOR,
  FDIC_DESCRIPTOR,
  FED_DESCRIPTOR,
  FX_PROVIDER.descriptor,
  VIX_PROVIDER.descriptor,
  MANIFOLD_DESCRIPTOR,
];

/**
 * The expectations of the instance. The field `expectations` of the configuration sets their `since`. An instance uses
 * only the expectations of its sources: a copy with no account of NWWS-OI has no check of NWWS-OI.
 */
export const INSTANCE_EXPECTATIONS: readonly Expectation[] = [WEA_EXPECTATION, COPY_EXPECTATION];

/**
 * This function gives the expectations of an instance with the sources `sources`. They are the expectations of
 * `INSTANCE_EXPECTATIONS` whose two sources are in the list, with the `since` of the settings.
 */
export function instanceExpectations(settings: readonly ExpectationConfig[] | undefined, sources: readonly SourceDescriptor[]): Expectation[] {
  const ids = new Set(sources.map((source) => source.id));
  return configuredExpectations(INSTANCE_EXPECTATIONS, settings).filter((expectation) => ids.has(expectation.from) && ids.has(expectation.to));
}

/**
 * The politeness policy of the sources. After 5 failures in a row, a host stops for the longest step of the backoff, not for
 * the hour of `DEFAULT_POLICY`. A stop of one hour hides each alert of that hour.
 *
 * - Each failure after the stop stops the host again. Thus a failed host gets one request in each 5 minutes, as at the end of the backoff.
 * - After an outage, the health of a source comes up in the stop and two intervals. One interval is the wait for the next pass.
 *   The other interval is the limit of a fetch.
 */
export const SOURCE_POLICY: PolitenessPolicy = { ...DEFAULT_POLICY, failureStopMs: DEFAULT_POLICY.backoffCapMs };

/**
 * This function gives the pace of the sources of an instance: one scheduler for `sources` hosts on the clocks of the
 * instance, and `SOURCE_POLICY`. The pace of the sources reads the clocks of the instance, not the clock of polite-crawler. The
 * time of each request and its limit come from the monotonic clock. The observer gets the end of each request.
 */
export function sourcePace(clock: Clock, wall: WallClock, sources: number, observer?: RequestObserver): RequestPace & { readonly scheduler: HostScheduler } {
  const scheduler = new HostScheduler({ now: () => wall.now(), sleep: (ms, signal) => delay(clock, ms, signal).catch(() => undefined) }, sources);
  return { scheduler, now: () => wall.now(), policy: SOURCE_POLICY, clock, observer };
}

/** This function gives the payload of the route `GET /hosts` from the scheduler of a pace. The names `others` are the hosts of the direct requests. */
export const hostsPayload = (scheduler: HostScheduler, at: Instant, others: readonly string[] = []): HostsPayload => ({
  at,
  hosts: hostRests(scheduler, at, others).map(({ host, until, failure }) => ({ host, until, kind: failure.kind, reason: failure.message })),
});

/** The functions of the routes that an instance gives. Each one is here, so a route without its function is a type error. */
export type InstanceRoutes = { readonly [Name in "map" | "health" | "history" | "interests" | "feed" | "hosts"]-?: NonNullable<ApiOptions[Name]> };

/** This function gives the functions of the routes of an instance, for `declare`. */
export const routesOf = ({ map, health, history, interests, feed, hosts }: InstanceRoutes): InstanceRoutes => ({ map, health, history, interests, feed, hosts });

/** Each channel stops its own call at its time limit. This limit is the longest of them. */
const CALL_LIMIT = Math.max(PUSHOVER_TIMEOUT_MS, TWILIO_CALL_TIMEOUT_MS);

/**
 * The longest time of one fetch of a source of the instance: its interval, up to the shortest interval of the sources.
 * Thus the fetch of GFZ, with an interval of 10 minutes, does not hold the messages of the NWS for 10 minutes.
 */
export const INSTANCE_FETCH_LIMIT: (source: SourceDescriptor) => Duration = shortestFetchLimit(INSTANCE_SOURCES);

/**
 * The times of the loop of the instance. They come from the fetch limits of the sources and the time
 * limit of the Pushover channel. The host reads them before a start: the stop grace holds one pass.
 *
 * The stream of NWWS-OI has a shorter interval. It makes only the cap of the retry of its instance shorter, thus these
 * times stay a bound of the times of each instance.
 */
export const INSTANCE_TIMES: LoopTimes = loopTimes(INSTANCE_SOURCES, { delivery: { callLimit: CALL_LIMIT, retry: CALL_LIMIT }, fetchLimit: INSTANCE_FETCH_LIMIT });

/** The times of the delivery step of an instance. The fault cases of the channel use these times. */
export const DELIVERY_TIMES: Pick<DeliveryOptions, "pollEvery" | "retry" | "callLimit" | "flightLimit"> & { readonly overdueAfter: Duration } = {
  // A `life-safety` message repeats until the person acknowledges it. A poll at the pace of the repeats sees an acknowledgment in one repeat.
  pollEvery: PUSHOVER_REPEAT_MS,
  // A failed call goes again after the time limit of one call. Pushover asks for a wait of 5 seconds or more after a failure.
  retry: CALL_LIMIT,
  callLimit: CALL_LIMIT,
  // A send ends by the time limit of the channel. A second send of its key goes after its retry.
  flightLimit: CALL_LIMIT + CALL_LIMIT,
  // A send with no delivery two full tries after its due time makes the heartbeat fail: 140 s.
  overdueAfter: overdueLimit({ passLimit: INSTANCE_TIMES.passLimit, flightLimit: CALL_LIMIT + CALL_LIMIT, retry: CALL_LIMIT }),
};

/**
 * The default wait of each rank of a copy: 30 s. The table `rankDelay` of the configuration can give another wait for a level. A copy with rank 1 sends a step 30 s after the copy with rank 0. In that
 * time, the send of rank 0 ends, and its delivery comes to rank 1 by the exchange:
 *
 * - the flight limit of one send, 20 s
 * - one interval of the exchange, 5 s, and the time limit of one read, 3 s
 * - the largest difference of the clocks of the copies with no system line, 2 s.
 */
export const RANK_DELAY: Duration = DELIVERY_TIMES.flightLimit + EXCHANGE_EVERY + EXCHANGE_LIMIT + CLOCK_SKEW_LIMIT;

/**
 * The default least wait of each rank before a step of an exclusive channel, as a call: 31 s. A phone takes one call at
 * a time. Thus a copy with rank 1 calls only after the call of rank 0 is in its ledger. In the worst case:
 *
 * - rank 0 sees the incident one exchange after rank 1: one interval, 5 s, and one read, 3 s
 * - the send of rank 0 ends in the call limit, 10 s
 * - the delivery comes to rank 1 by the exchange: a read in progress misses it, thus two intervals and one read, 13 s.
 *
 * The field `rankFloor` of the configuration replaces it.
 */
export const RANK_FLOOR: Duration = DELIVERY_TIMES.callLimit + 3 * EXCHANGE_EVERY + 2 * EXCHANGE_LIMIT;

/**
 * This function gives the problems of a configuration that stop the start of the instance:
 *
 * - a missing token, or a token with a bad form
 * - some keys of Twilio and not all, or a key of Twilio with a bad form
 * - a value of `WEBHOOK_SECRET_KEY` that is not a list of secrets of Standard Webhooks
 * - one key of the NWWS-OI account of the copy and not the other, or an account of the copy with no keys
 * - an id of a source with no account in the field `accounts` of the copy
 * - an id in the field `leaveChannels` of the copy that is not a channel of `INSTANCE_CHANNELS`
 * - each problem of `copySounderProblems`: a bad field `sounder` of the copy (AL-41)
 * - each problem of `copyMeshProblems`: a bad field `mesh` of the copy (AL-41-wire)
 * - each problem of `copyNewsProblems`: a cap of the news reader with no language model
 * - a cap of the news reader, and a rule of the language models with no organization (`newsModelRule`)
 * - a step of a policy on a channel with no sender, when the copy does not leave the channel to the other copies
 * - a step on a channel with a cost, when the configuration has no spend entry for its provider
 * - a place that no regional source covers. A source with the coverage `global` covers each place, with no code.
 * - an outage call with no keys of Twilio, no token `OUTAGE_TOKEN` or a bad list
 * - a setting of an unknown expectation, or a `since` after the time `at`
 * - a frequency or a setting of the weather radio of the copy that its tuner refuses
 * - each problem of `limitProblems`.
 * - each problem of `chainProblems`: a stack of the alert chain with a fault (AL-90).
 *
 * The message names ids, fields and the names of secrets, and no value.
 *
 * The function `parseConfig` checks the fields of each address with the descriptors of `INSTANCE_CHANNELS`.
 *
 * @param newsModels - true when the instance has a port of the language models. The default is true when `secret` has the rule of the models.
 */
export function instanceProblems(parsed: ParsedConfig, secret: SecretLookup, descriptors: readonly SourceDescriptor[], at: Instant, copy: CopySettings = ONLY_COPY, newsModels?: boolean): string[] {
  const token = secret(PUSHOVER_TOKEN) ?? "";
  // A bad key fails each send. Thus it stops the start, before the first alert.
  const tokenProblems =
    token === ""
      ? [`The secret store has no value for ${PUSHOVER_TOKEN}, the API token of the Pushover application.`]
      : isPushoverKey(token)
        ? []
        : [`The value of ${PUSHOVER_TOKEN} is not a key of Pushover: 30 letters and digits.`];
  // Bad keys of Twilio fail each call. Thus they stop the start, before the first alert.
  const twilio = twilioSetup(secret);
  const twilioProblems = twilio.tag === "err" ? twilio.error : [];
  // A bad secret of the webhook channel fails each send. Thus it stops the start, before the first alert.
  const webhook = webhookSetup(secret);
  const webhookProblems = webhook.tag === "err" ? webhook.error : [];
  // Bad keys of the email channel fail each send. Thus they stop the start, before the first alert.
  const email = emailSetup(secret);
  const emailProblems = email.tag === "err" ? email.error : [];
  // A half of a key pair of NWWS-OI is a fault of the secret store, not a choice of no stream. Thus it stops the start.
  const nwws = nwwsSetup(secret, copy);
  const nwwsProblems = nwws.tag === "err" ? nwws.error : [];
  // The language models read the news only under a cap. A rule of the models with a missing id fails each call, thus it stops the start.
  const rule = copy.news?.cap === undefined ? ok(undefined) : newsModelRule(secret);
  const newsProblems = rule.tag === "err" ? rule.error : copyNewsProblems(copy, newsModels ?? rule.value !== undefined);
  // A step on a channel with no sender fails each send of the step. Thus it stops the start. A copy sends nothing on a
  // channel that it leaves to the other copies (AL-55). Thus such a step needs no sender of this copy.
  const senders = instanceSenders(secret, copy);
  const left = new Set<string>(copy.leaveChannels ?? []);
  const senderProblems = parsed.recipients.flatMap((recipient) =>
    recipient.policies.flatMap((policy) =>
      policy.steps.flatMap((step, index) =>
        senders.includes(step.channel) || left.has(step.channel)
          ? []
          : [`Step ${index} of ${policy.level} of ${recipient.watch.person} uses the channel ${step.channel}, and the instance has no sender on it.`],
      ),
    ),
  );
  // A send on a channel with a cost needs a cap. Without it, a fault of a loop can spend all the money of the account.
  const used = new Set(parsed.recipients.flatMap((recipient) => recipient.policies.flatMap((policy) => policy.steps.map((step) => step.channel))));
  const spendProblems = INSTANCE_CHANNELS.flatMap((descriptor) =>
    senders.includes(descriptor.id) && !left.has(descriptor.id) && used.has(descriptor.id) && (descriptor.costUsd ?? 0) > 0 && spendEntryOf(descriptor, parsed.config.spend) === undefined
      ? [`The channel ${descriptor.id} costs money, and the configuration has no spend entry for its provider. Give an entry with a monthly cap.`]
      : [],
  );
  // A place that no regional source covers gets no alert of its area. The usual cause is a missing code or a wrong code.
  // A global source covers each place with no code, so it tells nothing about the codes of a place.
  // The check adds the codes that hold each code of the place, as the coverage of the view does. A place with a position and
  // no code of a state gets its zone codes from the outlines of the states near it (AL-17). Thus the check adds these states.
  const regional = descriptors.filter((descriptor) => descriptor.coverage !== "global");
  const kinds = [...new Set(regional.flatMap((descriptor) => descriptor.kinds))];
  const placeProblems = localPlaces(parsed.config).flatMap((place) => {
    const states = statesOf(place.codes, place.at, place.bufferKm).map((code): RegionCode => ({ system: "state", code }));
    const widened = { ...place, codes: placeCodesWithContaining([...place.codes, ...states], placeContaining) };
    return regional.some((descriptor) => kinds.some((kind) => sourceCovers(descriptor, widened, kind)))
      ? []
      : [`No regional source covers the place ${place.id}. Give the place a code that a source holds: an NWS zone or county, a SAME code, a state or a country (iso3166).`];
  });
  // The outage call deploys at the start. A bad list or a missing key fails the deploy, so it stops the start.
  const outage = outageSetup(parsed, secret, twilio.tag === "ok" ? twilio.value : undefined);
  const outageProblems = outage.tag === "err" ? outage.error : [];
  return [
    ...tokenProblems,
    ...twilioProblems,
    ...webhookProblems,
    ...emailProblems,
    ...nwwsProblems,
    ...accountProblems(copy),
    ...leaveProblems(copy),
    ...relayProblems(copy, parsed.config.channelReach),
    ...relayListenProblems(copy, secret, parsed.config.contacts),
    ...copySounderProblems(copy),
    ...copyMeshProblems(copy),
    ...newsProblems,
    ...weatherRadioProblems(copy),
    ...senderProblems,
    ...spendProblems,
    ...placeProblems,
    ...outageProblems,
    ...expectationProblems(parsed.config.expectations, INSTANCE_EXPECTATIONS, at),
    ...limitProblems(parsed.config.limits ?? [], secret),
    ...chainProblems(parsed.config.chain),
  ];
}

/**
 * This function gives the services of the contacts of the instance (`ContactServices`). A contact of the call channel or the
 * text channel gets the carrier region of Twilio of its phone. The text channel adds the type of the number of
 * `TWILIO_TEXT_FROM_KEY`. Each other channel gives no services. No log and no problem holds the result.
 */
export function instanceServices(secret: SecretLookup): ContactServices {
  const textFrom = secret(TWILIO_TEXT_FROM_KEY);
  const byChannel = new Map<ChannelId, (address: Address) => readonly NodeKey[]>([
    [TWILIO_CHANNEL, twilioCallServices],
    [TEXT_CHANNEL_ID, (address) => twilioTextServices(address, textFrom)],
  ]);
  return (channel, address) => byChannel.get(channel)?.(address) ?? [];
}

// The system of the carrier regions, and the parts of its path that the route `GET /interests` shows: the provider, the
// region and the product.
const PROVIDER_REGION = "provider-region:";
const SHOWN_PARTS = 3;

/**
 * This function cuts a node of a carrier region to its provider, region and product. A deeper part, as the type of a text
 * sender, is a private fact. Each other node stays the same.
 */
export function shownNode(node: NodeKey): NodeKey {
  if (!node.startsWith(PROVIDER_REGION)) return node;
  return PROVIDER_REGION + node.slice(PROVIDER_REGION.length).split("/").slice(0, SHOWN_PARTS).join("/");
}

/**
 * This function gives the services of the contacts that the route `GET /interests` shows (`shownNode`). Thus a text shows
 * `.../north-america/sms` with no type of the sender. The load keeps the full node, thus the matching does not change.
 */
export function shownServices(secret: SecretLookup): ContactServices {
  const services = instanceServices(secret);
  return (channel, address) => [...new Set(services(channel, address).map(shownNode))];
}

/**
 * This function gives the check of a configuration file for the instance of a copy. The check has the channels, the
 * services of the contacts and the problems that stop the start.
 */
export function instanceCheck(copy: CopySettings = ONLY_COPY): InstanceCheck {
  return { channels: INSTANCE_CHANNELS, services: instanceServices, problems: (parsed, secret) => instanceProblems(parsed, secret, INSTANCE_SOURCES, wallClock().now(), copy) };
}

/** The check of a configuration file for the instance of the only copy: `instanceCheck(ONLY_COPY)`. */
export const INSTANCE_CHECK: InstanceCheck = instanceCheck(ONLY_COPY);

/**
 * This function gives the check of the live instance of a copy, the profile `daemon`. It adds the key of the first
 * check of the copy to `instanceCheck(copy)`, because the live instance does not start without its heartbeat. A copy with
 * other copies also needs the token of the exchange.
 */
export function daemonCheck(copy: CopySettings): InstanceCheck {
  const pingKey = pingKeyOf(copy);
  const ping = requireKey(instanceCheck(copy), pingKey, "The live instance needs its outside heartbeat.");
  const check = (copy.peers ?? []).length === 0 ? ping : requireKey(ping, COPY_TOKEN_KEY, "A copy with other copies needs the token of the exchange.");
  // The copies share the loud check. A copy that pings it as its first check hides the stop of the other copies.
  if (pingKey !== LOUD_PING_URL_KEY) return check;
  const shared = `The file ${COPY_FILE}: pingKey is ${LOUD_PING_URL_KEY}, the key of the shared loud check. Each copy has its own first check.`;
  return { ...check, problems: (parsed, secret) => [...check.problems(parsed, secret), shared] };
}

/** The check of the live instance of the only copy: `daemonCheck(ONLY_COPY)`. */
export const DAEMON_CHECK: InstanceCheck = daemonCheck(ONLY_COPY);

/** The options of `openInstance`. */
export interface InstanceOptions {
  /** The private configuration and its recipients. The function `parseConfig` gives them with the channels `INSTANCE_CHANNELS`. */
  readonly config: ParsedConfig;
  /** The secret store of the instance. It gives the keys of the file `secrets.env`. */
  readonly secret: SecretLookup;
  /**
   * The values of the keys of `secrets.env`. The health route removes each of them from the message of the last failure of
   * each source (AL-182). The default is none: then the route removes only the tokens of a known shape and the paths of URLs.
   */
  readonly secretValues?: readonly string[];
  /** The last hold of the runtime before this start, from the record of the supervisor. The health route tells it. */
  readonly lastHold?: LastHold;
  /** The address of the view of one trace (`traceViewOf`). The health gives it to the local page. The default is no view. */
  readonly traceView?: string;
  readonly log: RuntimeLog;
  /** The monotonic clock of the service. The loop and the pace of the sources use it. */
  readonly clock: Clock;
  /**
   * The wall clock. It gives each instant. The instance makes a frame clock on it and `clock`, and each part of the
   * instance reads that frame clock. Thus the runtime follows each step of the wall clock.
   */
  readonly wall: WallClock;
  /** The transport of the requests of the sources. A test gives a transport with faults. */
  readonly transport: Transport;
  /**
   * The function that opens a session of the NWWS-OI source. The default is the XMPP session of the source. A test
   * gives a fake session. The instance has the source only when the secrets have the keys of the account of the copy.
   */
  readonly nwwsOpen?: OpenSession;
  /**
   * The function that opens a stream of server-sent events over HTTP. The default is the `fetch` of Node.js. A test gives a fake
   * stream. The instance opens a stream only on a copy with the field `attention`.
   */
  readonly streamOpen?: FetchLike;
  /**
   * The function that starts the two programs of the weather radio of the copy. The default starts the real programs. A test
   * gives a fake process. The instance has the source only when the copy has the field `weatherRadio`.
   */
  readonly radioStart?: StartProgram;
  /**
   * The intake of the messages of the operator (AL-92, `tell-intake.ts`). With it, the instance has the source `tell`.
   * Its fetch folds the messages of the intake into the lines of the reports of the merge state.
   */
  readonly tell?: TellIntake;
  /**
   * The token of the check-in links (AL-273): the text of the file `checkin.token`. With it and the field `phoneIntake` of
   * `copy.json`, each reminder of a check-in holds the check-in link of this copy.
   */
  readonly checkInToken?: string;
  /**
   * The token of the acknowledgment links: the text of the file `ack.token`. With it and the field `phoneIntake` of
   * `copy.json`, each `life-safety` message holds the acknowledgment link of this copy.
   */
  readonly ackToken?: string;
  /**
   * The intake of the reports of local producers (AL-242, `report-intake.ts`). With it, the instance has the source `report`.
   * Its fetch gives the observations of the intake, and the merge keeps one report for each id.
   */
  readonly report?: ReportIntake;
  /**
   * The intake of the fixes of the moving places (AL-40, `position-intake.ts`). With it, each pass has each moving place at
   * its last fresh fix, and the health route tells the age of each last fix. The fixes stay on this copy.
   */
  readonly position?: PositionIntake;
  /** The fetch of the Pushover channel. */
  readonly pushover: PushoverChannelOptions["fetch"];
  /**
   * The gate of the monthly messages of the Pushover application. The entry gives it a store in a file,
   * thus the count holds across a restart. With no gate, the channel counts nothing.
   */
  readonly pushoverQuota?: PushoverChannelOptions["quota"];
  /** The gate of the Pushover messages that tell of the entry into the reserve: one in each window. */
  readonly pushoverReserveNotices?: PushoverChannelOptions["reserveNotices"];
  /**
   * The fetch of the Twilio call channel and of the read of the balance of the account. The instance needs it when the
   * secrets have the keys of Twilio.
   */
  readonly twilio?: TwilioFetch;
  /** The fetch of the webhook channel (AL-55). The instance needs it when the secrets have the key `WEBHOOK_SECRET_KEY`. */
  readonly webhook?: WebhookFetch;
  /** The fetch of the calls of the webhook relay of another copy. The instance needs it when a copy in `peers` has the field `relayUrl`. */
  readonly relay?: typeof fetch;
  /**
   * This function gives the transport of the email channel for an SMTP connection. The instance needs it when the secrets
   * have the keys of `EMAIL_KEYS`. The entry `main.ts` gives `smtpTransport`. Each send gets the signals of `tracedEmailTransport`.
   */
  readonly email?: (connection: SmtpConnection) => EmailTransport;
  /** The transport of the billing reads of GitHub (AL-111). The default is the transport of `@procedures/gh`. A test gives a fake. */
  readonly github?: RestTransport;
  /**
   * The transport of the reads of the management API of Healthchecks.io (AL-148). The default is `transport`. A test gives a
   * fake. The instance reads only when the secrets have `CHECKS_KEY` and `LOUD_PING_URL_KEY`.
   */
  readonly checks?: Transport;
  /**
   * The runner of the commands of the drift checks (AL-139). The default is `commandRunner` of `drift.ts`. A test gives a
   * fake. The instance starts the commands only when the settings of the copy have the field `drift`.
   */
  readonly driftRunner?: DriftRunner;
  /**
   * The commit of the stage that this copy runs. With it, the drift watch also counts the commits of `main` after that commit
   * (`code-age.ts`). Without it, the copy has no such check.
   */
  readonly codeCommit?: string;
  /**
   * The runner of the billing reads of the hosts of the other copies (AL-70). The default is `commandRunner` of `drift.ts`.
   * A test gives a fake. The instance starts a read only for a peer with the field `billing`, when the copy is down.
   */
  readonly billingRunner?: DriftRunner;
  /**
   * The runner of the programs of the sounders of the copy (AL-41). The default is `commandRunner` of `drift.ts`. A test
   * gives a fake. The instance starts a program only when the copy has the field `sounder`.
   */
  readonly sounderRunner?: CommandRunner;
  /**
   * The programs of the mesh link of the copy (AL-41-wire). The default is `commandRunner` and `commandLines` of `drift.ts`.
   * A test gives fakes. The instance starts a program only when the copy has the field `mesh`.
   */
  readonly meshPrograms?: MeshPrograms;
  /** The store of the file of the outage bundles. The entry gives the file of the slot. Without it, each deploy makes the bundles. */
  readonly outageBundles?: BundleStore;
  /**
   * The order of the code of this copy: the commit time of its stage in seconds (AL-295). The outage deploy keeps live
   * Functions of newer code. Without it, each deploy writes the Functions of this copy.
   */
  readonly outageOrder?: number;
  /**
   * The store of the counts of the caps of the spend. The entry gives the file `quotas.sqlite`, thus a count holds
   * across a restart. The instance needs it when a channel with a sender has a spend entry.
   */
  readonly spendStore?: QuotaStore;
  /**
   * The port of the language models of the news reader. The instance uses it only on a copy whose field `news` has a
   * cap. Without it, such a copy does not start. Its count is in `spendStore`. The entry `main.ts` gives `newsModelAsk`.
   * Each call gets the signals of `tracedAsk`.
   */
  readonly newsAsk?: Ask;
  /** The id of this run. Each start of the process has a new id. */
  readonly run: string;
  /** The settings of this copy of the system. The default is `ONLY_COPY`, with rank 0. A copy waits its rank times `RANK_DELAY` before each send. */
  readonly copy?: CopySettings;
  /**
   * The exchange with the other copies: the call over HTTP (`exchangeCall`) and the hash of the configuration (`configHash`
   * of the core). Without it, the instance has no worker of the exchange. The entry refuses a copy with other copies and no token.
   */
  readonly exchange?: InstanceExchange;
  /** The instance gives each round of the worker of the exchange to this function. */
  readonly onExchange?: (round: ExchangeRound) => void;
  /** The runtime starts this hook at the end of each pass with no error. */
  readonly onPass?: (pass: Pass) => void | Promise<void>;
  /** The loop gives each failed pass to this function. */
  readonly onError?: (error: unknown, failures: number) => void;
  /**
   * This function gives the longest time of one fetch of a source. The default is `INSTANCE_FETCH_LIMIT`. A test with a
   * fake clock gives a long limit, because a slow runner moves the fake clock during a fetch.
   */
  readonly fetchLimit?: RuntimeOptions["fetchLimit"];
  /**
   * The cache of the store of shapes: the outlines of the NWS zones for the map. Without it, the instance gets no outline, and the
   * map has no region. The entry gives the file `shapes.sqlite` of the private folder. The instance closes it at `shapes.close()`.
   */
  readonly shapes?: ShapeCache;
  /** The instance gives each refresh of the outlines to this function. */
  readonly onShapes?: (outcome: ShapeOutcome) => void;
  /**
   * This function tells if the start is good: the service runs, and one pass ended. Until then, no refresh of the shapes starts,
   * and the keeper does not read the transit catalog. Thus this work does not run before the ready mark of the supervisor (AL-75).
   * A read of the catalog parses megabytes, and a new copy restarts the runtime. The default is a good start.
   */
  readonly startGood?: () => boolean;
  /**
   * The cache of the copy of the transit catalog (AL-60). The entry gives the file `TRANSIT_FILE` of the private folder. Without
   * it, the instance reads no transit feed and no catalog. The instance reads each feed of the copy whose box meets a place.
   */
  readonly transit?: TransitCache;
  /**
   * The cache of the places of the transit feeds (AL-83). The entry gives the file `TRANSIT_PLACES_FILE` of the private
   * folder. With it and `staticTransport`, the instance reads the static feed of each transit feed, one at a time.
   */
  readonly transitPlaces?: TransitPlacesCache;
  /** The transport of the static feeds. Its limit of bytes and its time limit are larger than those of `transport`. */
  readonly staticTransport?: Transport;
  /** The instance gives each read of a static feed to this function. */
  readonly onTransitPlaces?: (outcome: PlacesOutcome) => void;
  /**
   * The most transit feeds of the instance. The default is `MAX_TRANSIT_FEEDS`. A measure of the capacity models gives a
   * higher limit. Thus it measures the cost of each polled source past the limit of a live copy (AL-126).
   */
  readonly transitLimit?: number;
  /** The instance gives each read of the transit catalog to this function. */
  readonly onTransit?: (outcome: TransitOutcome) => void;
  /**
   * The meter of the live metrics (AL-132): the counts of the new reports and the levels of the instance. The instruments
   * have the names of the series of `capacity-app.json`. Without a meter, the instance has no metrics. The lab gives a meter.
   */
  readonly meter?: Meter;
  /**
   * The instance starts this function one time, when a new copy of the transit catalog changes the feeds of the places. The
   * entry of the profile `daemon` stops the runtime, and the supervisor starts it again with the new feeds.
   */
  readonly onTransitFeeds?: () => void;
  /**
   * The store of the indicator readings. The entry gives the file `readings.sqlite` of the private folder, and the service
   * closes it. Without it, the instance keeps no reading.
   */
  readonly readings?: RuntimeOptions["readings"];
  /**
   * The measured ages of the canary checks of each source (AL-207). The entry gives the file `canary-ages.json` of the private
   * folder, and the service closes it. Without it, each age check keeps its hand limit.
   */
  readonly canaryAges?: RuntimeOptions["canaryAges"];
  /** The status pages with no history that this copy reads and keeps, and their store. Without it, the instance reads none. */
  readonly keptReports?: { readonly pages: readonly KeptPage[]; readonly reports: KeptReports };
  /**
   * The measured times of the requests of each source. With them, a source with slow answers gets a longer time limit
   * (`measuredLimits`). The entry gives the file `request-times.json` of the private folder, and the service closes it.
   * Without it, each request keeps the limit of its source.
   */
  readonly requestTimes?: RequestTimes;
  /** The instance gives each fault of the store of the readings to this function. */
  readonly onReadingsFault?: RuntimeOptions["onReadingsFault"];
  /**
   * The store of the snapshot of the start (AL-105). The open of the runtime reads it. After the good start, a pass writes it
   * at most once in each `START_SNAPSHOT_EVERY` of the wall clock. A start that folded `startSnapshotFloor` events or more after
   * its snapshot writes at its first pass after the good start (AL-222). The entry gives the folder `snapshots` next to the log,
   * with one file for each key (AL-169).
   */
  readonly startSnapshot?: RuntimeOptions["startSnapshot"];
  /** The instance gives each fault of a write of the snapshot of the start to this function. The pass continues. */
  readonly onStartSnapshotFault?: (error: unknown) => void;
  /**
   * The least count of new events of the log since the last snapshot for a write of the snapshot (AL-115). Default:
   * `START_SNAPSHOT_FLOOR`. A measure or a test with a small log gives 1.
   */
  readonly startSnapshotFloor?: number;
  /**
   * The priors of the shadow score. With them, the map gives the score of each incident that reaches a person. The log
   * keeps the score at the start of each escalation. The score does not change a level.
   */
  readonly priors?: ScorePriors;
  /**
   * The instance starts this function one time, when new outlines change the codes of a place. The check is after a refresh
   * with requests, when no task is due. The entry of the profile `daemon` stops the runtime, and the supervisor starts it again.
   */
  readonly onPlaceCodes?: () => void;
  /** The worker of the deploy of the outage call gives each failed deploy to this function. */
  readonly onOutageError?: (error: unknown, failures: number) => void;
  /** The worker of the deploy of the outage call gives a line to this function for each deploy that changed the Functions. */
  readonly onOutageLog?: (line: string) => void;
  /** This function gives the blocks of the event loop of the runtime (AL-88). Each pass writes the new blocks into the log. */
  readonly loopBlocks?: () => readonly LoopBlock[];
  /** This function names the phase of each step of synchronous work of a pass (AL-222). The block line of a step then names it. */
  readonly phase?: PhaseScope;
  /** This function gives the last integrity check of the log when it failed, or `null` (AL-223). Its report is a system report. */
  readonly logIntegrity?: () => LogIntegrity | null;
  /**
   * The reads of the memory of the host (AL-285). The watch operates when the settings of the copy have the field `memory`, or
   * on a Linux host. With no reads, the copy has no memory watch.
   */
  readonly hostMemory?: {
    /** This function reads a small file synchronously: the files of `/proc`. A file that is not there gives `undefined`. */
    readonly read: (path: string) => string | undefined;
    /** It is `true` on a Linux host. Then the watch operates also with no field `memory` in the settings of the copy. */
    readonly linux: boolean;
    /** The count of the stops of the host in the memory status file of the last run (`statusKills()`). */
    readonly lastKills?: number;
    /**
     * This function gives the floor that the history of the free memory of the host measures (AL-312), or `undefined`. A floor in
     * the settings of the copy comes first. The measured floor comes before the default floor.
     */
    readonly measured?: () => number | undefined;
  };
  /**
   * The heap limit of the process in bytes (AL-249). The route line of the copy comes from it. The default is `heap_size_limit`
   * of V8 at the start. A test gives a value.
   */
  readonly heapLimit?: number;
}

/** The parts of the exchange that the entry gives to the instance. */
export interface InstanceExchange {
  /** The call of the procedure `alerts.log.entries` of another copy. */
  readonly call: ExchangeCall;
  /** The hash of the configuration of this copy. */
  readonly configHash: string;
  /** This function gives the end of the deploy mark of the host, or `undefined` (AL-208). The answer of the exchange tells it. */
  readonly deployUntil?: () => Instant | undefined;
  /** This function gets the notes of the large or slow imports of pages of the other copies (AL-222). */
  readonly onTake?: (note: TakeNote) => void;
  /** The report of the start of this run: its time and the end of the run before it (AL-222). The answer of the exchange tells it. */
  readonly lastEnd?: LastEndReport;
  /** This function gives the free memory of the host and its floor, or `undefined` (AL-312). The answer of the exchange tells it. */
  readonly memory?: () => PeerMemory | undefined;
}

/** The exchange of an instance with the other copies. */
export interface InstanceCopies {
  /** The parts of the runtime that serve the procedure `alerts.log.entries` to the other copies. */
  readonly source: EntriesSource;
  /** The worker that reads each other copy. A copy with no other copies has none. */
  readonly worker?: ExchangeWorker;
  /** The loop of the worker. The service operates it as the worker `EXCHANGE_WORKER` of `index.ts`. */
  readonly loop?: WorkerLoop;
}

/** The instance: the runtime, its loop and the outlines of the regions. */
export interface Instance {
  readonly runtime: Runtime;
  readonly loop: RuntimeLoop;
  /** The instant of the wall clock at the open of the instance (AL-307). The first period of the snapshot of the start counts from it. */
  readonly startedAt: Instant;
  /** The outlines of the regions. The match by shape and the map route read them here. */
  readonly shapes: InstanceShapes;
  /** The transit feeds and the keeper of the transit catalog, when the options give the cache. The service closes the keeper. */
  readonly transit?: InstanceTransit;
  /** The counts of the zone codes of the places at the start, from the outlines of the store. An instance with no store has none. */
  readonly zones?: ZoneCodeCounts;
  /** The ids of the field `leaveSources` of the copy that name no source of the instance (AL-219). */
  readonly strayLeaves: readonly string[];
  /** The route line of this copy, from the heap limit of its process (AL-249). The start writes one line when it has no measured point. */
  readonly routeLine: RouteLine;
  /** This function gives the levels of the copy: the feeds of the start, the persons and the open incidents of the last pass. */
  readonly levels: () => RuntimeLevels;
  /** This function gives the state of each quota of the channels. Each call reads the stores of the gates. */
  readonly quotas: () => readonly ChannelQuota[];
  /** The watches of the balances of the paid provider accounts. */
  readonly balances: readonly BalanceWatch[];
  /** The watches of the use of the hard limits of the paid provider accounts (AL-111). */
  readonly uses: readonly LimitWatch[];
  /** The watch of the joint down time of the copies (AL-148), when the secrets have `CHECKS_KEY` and `LOUD_PING_URL_KEY`. */
  readonly joint?: JointWatch;
  /**
   * The group of the repeated ends of this copy, for the hook of its first check (`repeated-ends.ts`). It exists only with
   * another copy, the key of the management API and the loud check. The loud check then still tells a loss of all the copies.
   */
  readonly endGroup?: EndGroup;
  /** The drift watch of this copy (AL-139), when `copy.json` has the field `drift` or the copy runs a stage with a commit. */
  readonly drift?: DriftWatch;
  /** The billing watch of the hosts of the other copies (AL-70), when a peer of `copy.json` has the field `billing`. */
  readonly billing?: BillingWatch;
  /** The watch of the STOP and START replies of the texts, when the instance has the text channel and an opt-in list. */
  readonly replies?: ReplyWatch;
  /**
   * The watch of the presses of the key 1 in the reminder calls of the check-ins (AL-278). The instance has it only with
   * check-ins, the keys of Twilio and an outage call.
   */
  readonly presses?: PressWatch;
  /** The watch of the spend that Twilio reports for the month of the cap, when the configuration has a spend entry for Twilio. */
  readonly spend?: SpendWatch;
  /**
   * This function gives the use reads of the cap of Twilio at the time of the call (AL-91). The reads are the cost of the
   * sends of this copy and the last spend of the account that Twilio gave. A configuration with no spend entry for Twilio has none.
   */
  readonly useReads?: () => readonly UseRead[];
  /**
   * This function gives the map payload of the last pass: the live incidents with the level of each person, the places and
   * the basemap. The first read after a change of the store simplifies the basemap of the watched states.
   */
  readonly map: () => MapPayload;
  /**
   * This function gives the health payload. The sources, the lateness and the coverage come from the last pass. The copies,
   * the quotas and the balances are at the time of the read.
   */
  readonly health: () => HealthPayload;
  /**
   * This function gives the history payload of the merge state: the changes of each incident at each time of entry on this
   * copy. The value `since` keeps only the incidents with a change at that time or later.
   */
  readonly history: (since: Instant | null) => Promise<HistoryPayload>;
  /**
   * This function gives the read feed of the alert data for other products (AL-293). The feed has the public incidents and
   * reports of the merge state, with no person and no place. The value `since` keeps only the incidents with a change at that time or later.
   */
  readonly feed: (since: Instant | null) => Promise<FeedPayload>;
  /** This function gives the rows of the interest graph of each person, from the configuration at the start. */
  readonly interests: () => InterestsPayload;
  /** This function gives the hosts of the sources that rest after a failure, for the route `GET /hosts`. */
  readonly hosts: () => HostsPayload;
  /** The worker of the deploy of the outage call, when the configuration has an outage call. The service declares it. */
  readonly outage?: OutageDeployWorker;
  /** The worker of the receiver of the mesh channel, when the copy has the field `mesh` (AL-41-wire). The service declares it. */
  readonly mesh?: WorkerLoop;
  /** The exchange with the other copies, when the options give it. */
  readonly copies?: InstanceCopies;
}

/**
 * This function tells if the instance reads the events of GDELT: when a place shares its position with the source. The
 * fetch keeps only the events near a place with a position, and no request holds a place. With no such place, each
 * fetch gives no event, thus the instance does not read the source. A change of the configuration applies at the next start.
 */
export function readsGdelt(config: AlertConfig): boolean {
  return sourcePlaces(config, GDELT_DESCRIPTOR.id).some((place) => place.at !== undefined);
}

/**
 * This function tells if the instance reads the hotspots of FIRMS: when a fixed place has a position (AL-229). Each request
 * asks for the whole Earth, and the match with the places is on the machine of the instance. Thus a place does not share
 * its position with the source. With no place with a position, no hotspot can match, thus the instance does not read the
 * source. The source also needs its key (`FIRMS_KEY`).
 */
export function readsFirms(config: AlertConfig): boolean {
  return localPlaces(config).some((place) => place.at !== undefined);
}

/** The options of the build of the sources of an instance (AL-169). The key mode of the start builds the same sources. */
export type SourceBuildOptions = Pick<InstanceOptions, "config" | "secret" | "transport" | "transit" | "transitPlaces" | "staticTransport" | "transitLimit" | "copy" | "nwwsOpen" | "radioStart" | "tell" | "report" | "keptReports" | "requestTimes" | "meter" | "newsAsk" | "spendStore" | "streamOpen">;

/** The sources of an instance, and the parts of their build that the instance uses again (AL-169). */
export interface InstanceSourceBuild {
  readonly transitCopy: CatalogCopy | undefined;
  readonly chosen: ChosenFeeds;
  /** The records of the places of the transit feeds (AL-83). The keeper changes the map, and the transit sources read it. */
  readonly placeEntries: Map<string, PlacesEntry>;
  /** The key of the places of the configuration (`placesKey`). */
  readonly placesKey: string;
  readonly pace: RequestPace & { readonly scheduler: HostScheduler };
  readonly agent: string;
  readonly copy: CopySettings;
  readonly sources: readonly SourceProcedures[];
  readonly descriptors: readonly SourceDescriptor[];
  /** The ids of the field `leaveSources` of the copy that name no source of the build (AL-219), in the order of the field. */
  readonly strayLeaves: readonly string[];
}

/**
 * This function builds the sources of an instance, and the parts of the build that the instance uses again (AL-169). The
 * function `reports` gives the merge reports to the source of the messages of the operator. The build sends no request.
 */
export function instanceSources(options: SourceBuildOptions, clock: Clock, wall: WallClock, reports: () => readonly Report[]): InstanceSourceBuild {
  // A report of a status page has no area. Thus the instance reads only the pages that one of its persons can get.
  // The stack of the alert chain reads the pages and the feeds of its subjects too (AL-90).
  const chainConfig = options.config.config.chain;
  const watches = [...options.config.recipients.map((recipient) => recipient.watch), ...(chainConfig === undefined ? [] : [chainWatch(chainConfig)])];
  const pages = pagesFor(watches);
  // The feeds of the cloud providers have no area either. Their domains and their kinds choose them with the same rule.
  const feeds = PROVIDER_FEEDS.filter((feed) => watches.some((watch) => watchReads(watch, feed)));
  // BoM gives its data only with a key of an account. With no key, the instance does not read BoM.
  const bomKey = options.secret(BOM_SWS_KEY) ?? "";
  // EIA gives its data only with a key. With no key, the instance does not read EIA-930 and the fuel prices.
  const eiaKey = options.secret(EIA_KEY) ?? "";
  // FIRMS gives its data only with a map key. Each request asks for the whole Earth, so it holds no place (AL-229).
  const firmsKey = readsFirms(options.config.config) ? (options.secret(FIRMS_KEY) ?? "") : "";
  // Radar gives its data only with a token of an account. With no token, the instance does not read Radar.
  const radarToken = options.secret(CLOUDFLARE_RADAR_KEY) ?? "";
  // The transit feeds come from the copy of the catalog. Only this choice reads the positions of the places, and no request holds them.
  const transitCopy = options.transit?.read();
  const chosen = chooseFeeds(transitCopy, localPlaces(options.config.config), options.transitLimit);
  // The places of the transit feeds (AL-83). A record with another key of the places gives no places.
  const placeEntries = new Map(options.transitPlaces?.read() ?? []);
  const key = placesKey(localPlaces(options.config.config));
  // The news reader reads only on the copy with the field `news`.
  const news = newsFactory(options, () => wall.now());
  // The stream of the edits of Wikipedia has a large volume. Only the copy with the field `attention` reads it.
  const attention = attentionFactory(options);
  const factories = [
    createNwsSource,
    createIpawsSource,
    createUsgsSource,
    createEmscSource,
    ...TSUNAMI.map((center) => tsunamiFactory(center)),
    createSwpcSource,
    createGfzSource,
    (fetchOptions: GfzFetchOptions) => createIndexSource(HP30_INDEX, fetchOptions),
    ...(bomKey === "" ? [] : [bomFactory(bomKey)]),
    createEnergyChartsSource,
    createFaaSource,
    createNdwSource,
    createRailSource,
    ...(eiaKey === "" ? [] : [eiaFactory(eiaKey), fuelFactory(eiaKey)]),
    createKevSource,
    ...CSAF_PROVIDERS.map((provider) => (fetchOptions: CsafFetchOptions) => createCsafSource(provider, fetchOptions)),
    ...CERT_PROVIDERS.map((provider) => (fetchOptions: CertFetchOptions) => createCertSource(provider, fetchOptions)),
    ...OSV_PROVIDERS.map((provider) => (fetchOptions: OsvFetchOptions) => createOsvSource(provider, fetchOptions)),
    ...RANSOM_PROVIDERS.map((provider) => (fetchOptions: RansomFetchOptions) => createRansomSource(provider, fetchOptions)),
    ...NOTICE_PROVIDERS.map((provider) => (fetchOptions: NoticeFetchOptions) => createNoticeSource(provider, fetchOptions)),
    createNasdaqHaltsSource,
    createFdicSource,
    createFedSource,
    createFxSource,
    createVixSource,
    createManifoldSource,
    ...(readsGdelt(options.config.config) ? [createGdeltSource] : []),
    ...(firmsKey === "" ? [] : [firmsFactory(firmsKey)]),
    ...(radarToken === "" ? [] : radarFactories(radarToken)),
    ...(news === undefined ? [] : [news]),
    ...(attention === undefined ? [] : [attention]),
    ...feeds.map((feed) => feed.create),
    ...pages.map((page) => statusPageFactory(page)),
    ...chosen.feeds.map((feed) => transitFactory(feed, () => entryPlaces(placeEntries, feed.id, key))),
  ];
  // The host of the transit catalog has a place of its own in the pace. Thus a read of the catalog does not stop a source.
  // The hosts of the static feeds have one place of their own too. The keeper reads one static feed at a time.
  const pace = sourcePace(clock, wall, factories.length + (options.transit === undefined ? 0 : 1) + (readsStatics(options) ? 1 : 0) + (options.keptReports?.pages.length ?? 0), requestSignals({ meter: options.meter }));
  // One User-Agent for each request of the instance: the sources and the store of shapes.
  const agent = userAgent(options.config.config.contact);
  // The limits of the requests from their measured times. They end before the limit of a fetch, which is one value for all sources.
  const limits = options.requestTimes === undefined ? undefined : measuredLimits(options.requestTimes, { now: () => wall.now(), fetchLimit: Math.min(...INSTANCE_SOURCES.map(INSTANCE_FETCH_LIMIT)), meter: options.meter });
  const polled = factories.map((make) => make({ pace, transport: options.transport, userAgent: agent, ...(limits === undefined ? {} : { limits }) }));
  // The stream of NWWS-OI sends no request over HTTP, thus it has no pace. Its first fetch opens its session.
  const copy = options.copy ?? ONLY_COPY;
  const account = nwwsSetup(options.secret, copy);
  const stream =
    account.tag === "ok" && account.value !== undefined
      ? createNwwsSource({ account: account.value, clock: wall, ...(options.nwwsOpen === undefined ? {} : { open: options.nwwsOpen }) })
      : undefined;
  // The source of the weather radio sends no request, thus it has no pace. Its first fetch starts the receiver of the host.
  const radio = weatherRadioSource(copy, { clock: wall, ...(options.radioStart === undefined ? {} : { start: options.radioStart }) });
  // The source of the messages of the operator reads the merge state of the runtime at each fetch. The first fetch is after the start.
  const intake = options.tell === undefined ? undefined : tellSource(options.tell, reports, () => wall.now());
  // The source of the reports of local producers (AL-242). Its fetch only reads the buffer of its intake.
  const produced = options.report === undefined ? undefined : reportSource(options.report, () => wall.now());
  // A copy does not read a source that it leaves to the other copies (AL-160). The exchange gives it their reports. The
  // pace keeps a place for each made source, thus a left source only gives one more free place.
  const leftSources = new Set<string>(copy.leaveSources ?? []);
  const made = [...polled, ...(stream === undefined ? [] : [stream]), ...(radio === undefined ? [] : [radio]), ...(intake === undefined ? [] : [intake]), ...(produced === undefined ? [] : [produced])];
  const sources: readonly SourceProcedures[] = made.filter((source) => !leftSources.has(source.describe().id));

  const descriptors = sources.map((source) => source.describe());
  const strayLeaves = strayLeaveIds(copy, made.map((source) => source.describe().id));
  return { transitCopy, chosen, placeEntries, placesKey: key, pace, agent, copy, sources, descriptors, strayLeaves };
}

/**
 * This function gives the ids of the field `leaveSources` of a copy that are not in `made` (AL-219). The list `made` has the
 * ids of the sources that the copy makes. Such an id leaves no source. A wrong name then keeps a heavy source on the copy with no sign.
 */
export function strayLeaveIds(copy: CopySettings, made: readonly string[]): string[] {
  const known = new Set(made);
  return (copy.leaveSources ?? []).filter((id) => !known.has(id));
}

/**
 * This function gives the line of the start for the ids of `strayLeaveIds` (AL-219), or `undefined` for no id. The start
 * does not stop for such an id. A source that the copy does not make here is not a fault, for example a source with no key.
 */
export function strayLeavesText(ids: readonly string[]): string | undefined {
  if (ids.length === 0) return undefined;
  return `The file ${COPY_FILE}: the field leaveSources names ${ids.join(", ")}, and this copy makes no source with that id. The copy reads each source that the field does not name. Correct the id, or remove it.`;
}

/**
 * This function gives the context key of the fold of an instance with these options (AL-169). It builds the sources and the
 * fold fields of the view as `openInstance` does, with no log and no store. A gate test pins it to the key of the runtime.
 */
export function instanceContextKey(options: SourceBuildOptions, clock: Clock, wall: WallClock): string {
  return contextKey(instanceFoldContext(options, clock, wall));
}

/** This function gives the hash of each part of the context key of an instance with these options (AL-244). */
export function instanceContextKeyParts(options: SourceBuildOptions, clock: Clock, wall: WallClock): ContextKeyParts {
  return contextKeyParts(instanceFoldContext(options, clock, wall));
}

/** This function gives the context key of each old fold that an upgrade with its own key parts reads (AL-306). The instance has these options. */
export function instanceUpgradeContextKeys(options: SourceBuildOptions, clock: Clock, wall: WallClock): Record<string, string> {
  return upgradeContextKeys(instanceFoldContext(options, clock, wall));
}

// The fold context of an instance with these options, as `openInstance` gives it to the view.
function instanceFoldContext(options: SourceBuildOptions, clock: Clock, wall: WallClock): FoldContext {
  const { descriptors } = instanceSources(options, clock, wall, () => []);
  const { config } = options.config;
  // The runtime adds the descriptors and the retention to the view (`openRuntime`). The instance gives no retention.
  return { sources: descriptors, retention: {}, expectations: instanceExpectations(config.expectations, descriptors), ...(config.link === undefined ? {} : { link: config.link }) };
}

/**
 * This function makes the instance. It throws when the configuration or the secret store has a
 * problem. A problem is a missing token, a key with a bad form, or a place that no regional source covers.
 * The message names ids, fields and the names of secrets, and no value.
 *
 * - The sources are the NWS API, IPAWS, the USGS, EMSC, the two tsunami warning centers, the SWPC, GFZ (Kp and Hp30),
 *   Energy-Charts and CISA KEV. The CSAF, CERT and OSV feeds, the ransomware claims of RansomLook and Ransomfeed, and the data breach notices of California and Washington are sources too. The stream of NWWS-OI is a source when the secrets have the keys of the account of the
 * - The sources are the NWS API, IPAWS, the USGS, EMSC, the two tsunami warning centers, the SWPC, GFZ (Kp and Hp30)
 *   and Energy-Charts. CISA KEV, the CSAF, CERT and OSV feeds and the trading halts of Nasdaq Trader are sources too. The stream of NWWS-OI is a source when the secrets have the keys of the account of the
 *   copy (`nwwsSetup`). The events of GDELT are a source when a place shares its position with it (`readsGdelt`). FIRMS is a source when a fixed place has a position and the secrets have its key (`readsFirms`, `FIRMS_KEY`). BoM is a source when the secrets have its key (`BOM_SWS_KEY`), and so is EIA-930 (`EIA_KEY`). The outages and the traffic
 *   anomalies of Cloudflare Radar are sources when the secrets have its token (`CLOUDFLARE_RADAR_KEY`). Each status page that one of the
 *   persons can get is a source (`pagesFor`). The feed of Google Cloud, AWS or Azure is a source when one of the persons
 *   can get its reports (`watchReads`). The stack of the alert chain reads the pages and the feeds of its subjects too (`chainWatch`). Each transit feed of the copy of the catalog whose box meets a place is a source.
 * - The weather radio is a source when the copy has the field `weatherRadio` (`weatherRadioSource`).
 * - Each source gets the codes of the places. It gets the position of a place only when the place shares it with that
 *   source. The USGS, EMSC, the centers, the SWPC, GFZ, BoM, Energy-Charts, EIA-930, CISA KEV, GDELT, Radar, Google Cloud, AWS, Azure
 *   and the status pages ask for no place. RansomLook, Ransomfeed and the lists of data breach notices ask for no place too. GDELT keeps only the events near the places on the machine of the instance. FIRMS asks for the whole Earth, and the instance keeps only the hotspots near the places (AL-229). The transit feeds also ask for no place.
 *   and the status pages ask for no place. Nasdaq Trader asks for no place too. GDELT keeps only the events near the places on the machine of the instance. FIRMS asks for the whole Earth, and the instance keeps only the hotspots near the places (AL-229). The transit feeds also ask for no place.
 * - The channels are Pushover, and the Twilio call channel when the secrets have its keys. Each time of the delivery comes
 *   from a fact of the channels.
 * - A spend entry of a channel gives its cap and the watch of the balance of its account.
 * - The times of the loop come from the limits of the runtime.
 * - The copy does not read a source of the field `leaveSources` of its settings (AL-160).
 */
export function openInstance(options: InstanceOptions): Instance {
  const { clock } = options;
  // A change of the wall clock of CLOCK_STEP_ABOVE or less is a drift. A larger change is a step of the clock.
  const wall = frameClock(options.wall, clock, { driftLimit: CLOCK_STEP_ABOVE });
  // The start of this instance. Each family of a store gets its first entry in its window after this time (AL-86). The first
  // period of the snapshot counts from it. It is the instant of the wall clock at the open, as the first frame (AL-307). A read
  // after the build of the sources adds the time of the build. Then a pass at the end of the first period can find no write due.
  const startedAt = options.wall.now();
  const { transitCopy, chosen, placeEntries, placesKey: placesKeyOf, pace, agent, copy, sources, descriptors, strayLeaves } = instanceSources(options, clock, wall, () => runtime.state().merge.reports);
  const kinds = coverageKinds(descriptors);

  // The answers of the log measure the default weights of each person. They change only the weight, thus each alert stays.
  const answers = touchAnswers(options.log);
  const recipients = answers.length === 0 ? options.config.recipients : options.config.recipients.map((recipient) => ({ ...recipient, watch: answeredWatch(recipient.watch, answers) }));
  // Each place gets the GeoNames codes of its regions (AL-66). Thus a report of a region by its GeoNames id reaches it.
  const config = withRegionAliases(options.config.config);
  const problems = instanceProblems(options.config, options.secret, descriptors, wall.now(), copy, options.newsAsk !== undefined);
  if (problems.length > 0) throw new Error(`The instance does not start. The configuration has these problems:\n- ${problems.join("\n- ")}`);
  const token = options.secret(PUSHOVER_TOKEN) ?? "";
  // The configuration does not change in a process. Thus the rows of the interests are the same at each read. The first read
  // makes them: they hold the rows and the plan of each person, and a copy that no page reads keeps no memory for them.
  let interestsRead: InterestsPayload | undefined;
  const interests = (): InterestsPayload => (interestsRead ??= interestsPayload(config, INSTANCE_CHANNELS, { secret: options.secret, services: shownServices(options.secret) }, recipients, answers));

  // Each step of synchronous work outside a pass has a name too (AL-222). With no scope, the step runs with no name.
  const within: PhaseScope = options.phase ?? ((_, work) => work());
  const steps = options.phase === undefined ? {} : { steps: options.phase };
  // The store of shapes shares the pace of the sources. Thus its requests to the NWS API keep the rests of that host.
  const store = options.shapes === undefined ? undefined : createShapeStore({ pace, transport: options.transport, userAgent: agent, cache: phasedCache(options.shapes, within) });
  const cache = options.shapes;
  // The places get the codes of the zones near their positions, from the outlines of the store at the start. The fire zones
  // give the fire zone codes (AL-33). The store gives them only when it has each fire zone of the state. A place with only a
  // position gets its state here, thus the codes of its regions come after its zones.
  const zoned = (from: ShapeStore) => {
    const { config: withZones, counts } = addZoneCodes(config, (state) => [...from.basemap(state), ...from.fireZones(state)]);
    return { config: withRegionAliases(withZones), counts };
  };
  const start = store === undefined ? undefined : zoned(store);
  const placed = start?.config ?? config;
  const places = localPlaces(placed);
  // The moving places (AL-40). Each pass has each moving place at its last fresh fix, with the zone codes near the fix.
  // The store of shapes and the keeper of the transit catalog get only the fixed places. Thus a fix changes no fetch.
  const position = options.position;
  // The codes of each fix, until the store gets new outlines. Thus a pass does not search the outlines again for the same fix.
  let fixCodes = new WeakMap<PositionFix, readonly RegionCode[]>();
  const codesAt = (place: PlaceConfig, at: Position): readonly RegionCode[] => {
    const fix = position?.fixes().get(place.id);
    if (fix === undefined || store === undefined) return place.codes;
    const known = fixCodes.get(fix);
    if (known !== undefined) return known;
    const zones = codesAtFix(place, at, fix.accuracyKm, (state) => [...store.basemap(state), ...store.fireZones(state)]);
    const codes = withSourceRegions(zones);
    fixCodes.set(fix, codes);
    return codes;
  };
  const passAt = position === undefined ? undefined : (at: Instant): readonly WatchedPlace[] => passPlaces(placed, position.fixes(), at, codesAt);
  // A stale moving place is a report only on a copy that took a fix of the place. Thus a copy with no phone tells nothing.
  const staleAt =
    position === undefined
      ? undefined
      : (at: Instant): readonly StalePlace[] => {
          const fixes = position.fixes();
          return staleMovingPlaces(placed, fixes, at)
            .filter((id) => fixes.has(id))
            .map((id) => ({
              place: id,
              label: placed.places.find((place) => place.id === id)?.label ?? id,
              persons: recipients.filter(({ watch }) => watch.places.includes(id) || (watch.mandatory ?? []).some((rule) => rule.place === id)).map(({ watch }) => watch.person),
            }));
        };
  // New outlines can change the codes of a place. The check is after a refresh with requests, when no task is due.
  const opened = placeCodesKey(placed);
  let fresh = false;
  let told = false;
  const checkCodes = (outcome: ShapeOutcome): void => {
    if (store === undefined || told || !outcome.ok) return;
    if (outcome.refreshed.requests > 0) fresh = true;
    if (!fresh || outcome.refreshed.stop !== "done") return;
    fresh = false;
    if (placeCodesKey(zoned(store).config) === opened) return;
    told = true;
    options.onPlaceCodes?.();
  };
  // The check of the codes reads each outline of the watched states, thus it has a name (AL-222).
  const onShapes = (outcome: ShapeOutcome): void =>
    within("shapes: report of a refresh", () => {
      // New outlines can change the codes of a fix.
      if (outcome.ok && outcome.refreshed.requests > 0) fixCodes = new WeakMap();
      try {
        checkCodes(outcome);
      } finally {
        options.onShapes?.(outcome);
      }
    });
  const shapes = keepShapes({ store, places, onShapes, close: () => cache?.close(), ...steps });
  const transitCache = options.transit;
  // The keeper of the places reads at most one static feed after each pass (AL-83).
  const placesCache = options.transitPlaces;
  const staticTransport = options.staticTransport;
  const placesKeeper =
    transitCache === undefined || placesCache === undefined || staticTransport === undefined
      ? undefined
      : keepTransitPlaces({
          cache: placesCache,
          entries: placeEntries,
          feeds: chosen.feeds,
          fetch: createStaticFetch({ pace, transport: staticTransport, userAgent: agent }),
          now: () => wall.now(),
          notBefore: wall.now() + PLACES_START_DELAY,
          near: sourceNear(options.config.config, { matchesOnMachine: true }) ?? (() => false),
          key: placesKeyOf,
          onPlaces: options.onTransitPlaces,
          ...steps,
        });
  const catalogKeeper =
    transitCache === undefined
      ? undefined
      : keepTransit({
          cache: transitCache,
          copy: transitCopy,
          fetch: createCatalogFetch({ pace, transport: options.transport, userAgent: agent }),
          now: () => wall.now(),
          places,
          opened: feedsKey(chosen.feeds),
          limit: options.transitLimit,
          onFeeds: options.onTransitFeeds,
          onTransit: options.onTransit,
          ...steps,
        });
  const transit: InstanceTransit | undefined =
    catalogKeeper === undefined
      ? undefined
      : {
          afterPass() {
            catalogKeeper.afterPass();
            placesKeeper?.afterPass();
          },
          idle: async () => {
            await Promise.all([catalogKeeper.idle(), placesKeeper?.idle()]);
          },
          close: async () => {
            await Promise.all([catalogKeeper.close(), placesKeeper?.close()]);
          },
          chosen,
          copied: transitCopy !== undefined,
        };

  const pushover = createPushoverChannel({
    token,
    fetch: options.pushover,
    now: () => wall.now(),
    ...(options.pushoverQuota === undefined ? {} : { quota: options.pushoverQuota }),
    ...(options.pushoverReserveNotices === undefined ? {} : { reserveNotices: options.pushoverReserveNotices }),
  });
  // The press of the key 1 in a reminder call (AL-273, AL-278): the press Function of the last good deploy of the outage call,
  // with the check-in and this copy. The Function writes the press to Twilio Sync, and the watch of the presses reads it.
  // Before a good deploy with the Sync service, a reminder call asks for no key. The build of such a call opens the window of the watch.
  let outage: OutageDeployWorker | undefined;
  const presses = pressWatchOf(options, config.checkIns, copy.id, () => outage?.syncService(), (checkIn, duress) => runtime.checkIn(checkIn, TWILIO_CHANNEL, duress));
  // With `callAck`, an alert call asks for the key 1 too. The same Function writes that press, and the read of the call finds it.
  const callAck = config.callAck === true;
  const press = callPresses({
    base: () => outage?.base(),
    service: () => outage?.syncService(),
    callAck,
    ...(presses === undefined
      ? {}
      : {
          checkIn: (base, id, code) => {
            presses.opened(id, wall.now());
            return checkInPressUrl(base, id, copy.id, code);
          },
        }),
  });
  const twilio = twilioChannel(options, config.spend, options.config.optIn, press, callAck ? { service: () => outage?.syncService() } : undefined);
  const webhook = webhookChannel(options, () => wall.now());
  const email = emailChannel(options, options.config.optIn, () => wall.now());
  const sounding = sounderOptions(copy, options.sounderRunner ?? commandRunner, () => wall.now());
  const sounder = sounding === undefined ? undefined : createSounderChannel(sounding);
  // The receiver of the mesh channel reads the link in a worker of the service. The channel reads the acks and the beats of the receiver.
  const meshing = meshLinkOptions(copy, options.meshPrograms ?? { run: commandRunner, read: commandLines });
  const meshReceived = meshing === undefined ? undefined : meshReceiver({ clock: wall });
  const mesh =
    meshing === undefined || meshReceived === undefined
      ? undefined
      : { channel: meshChannel({ ...meshing, receiver: meshReceived, clock: wall }), worker: meshReceiverWorker({ receiver: meshReceived, link: meshing.link, clock }) };
  // The worker of the exchange reads the runtime only in its rounds, after the start of the service. Thus it gets the runtime through a function.
  const peers = copy.peers ?? [];
  const worker =
    peers.length === 0 || options.exchange === undefined
      ? undefined
      : exchangeWorker({
          runtime: { position: (id) => runtime.position(id), take: (page) => runtime.take(page) },
          peers,
          call: options.exchange.call,
          clock: wall,
          configHash: options.exchange.configHash,
          ...(options.exchange.onTake === undefined ? {} : { onTake: options.exchange.onTake }),
        });
  const quotas = (): readonly ChannelQuota[] => [
    ...(options.pushoverQuota === undefined ? [] : [channelQuota(CHANNEL_ID, options.pushoverQuota)]),
    ...(twilio?.gates === undefined ? [] : [channelQuota(TWILIO_CHANNEL, twilio.gates.gate, SPEND_UNIT)]),
  ];
  const balances = twilio?.watch === undefined ? [] : [twilio.watch];
  const uses = limitWatches(config.limits ?? [], options.secret, options.github);
  const { joint, copyCheck } = checkWatches(options, copy, clock, wall);
  // The drift checks are a setting of the copy (copy.json), not of the configuration: a mirror takes the configuration of another host.
  // The age of the code is a check of each copy that runs a stage with a commit.
  const ages = options.codeCommit === undefined ? [] : [codeAge({ commit: options.codeCommit, transport: options.transport, pace: sourcePace(clock, wall, 1), userAgent: USER_AGENT_NAME })];
  const drift =
    copy.drift === undefined && ages.length === 0
      ? undefined
      : driftWatch({ commands: copy.drift?.commands ?? [], sources: ages, ...(options.driftRunner === undefined ? {} : { run: options.driftRunner }) });
  // The memory watch is a setting of the copy too: each host has its own memory (AL-285).
  const memorySettings = options.hostMemory === undefined ? undefined : memoryWatchSettings(copy.memory, options.hostMemory.linux);
  const memory =
    options.hostMemory === undefined || memorySettings === undefined
      ? undefined
      : hostMemoryWatch({
          ...memorySettings,
          read: options.hostMemory.read,
          ...(options.hostMemory.lastKills === undefined ? {} : { lastKills: options.hostMemory.lastKills }),
          ...(copy.memory !== undefined || options.hostMemory.measured === undefined ? {} : { measured: options.hostMemory.measured }),
        });
  // The billing watch reads the host of a down copy (AL-70). The loop exists before the first read, and only a pass starts a read.
  const billing =
    worker === undefined || !peers.some((peer) => peer.billing !== undefined)
      ? undefined
      : billingWatch({ peers, copies: worker, ...(options.billingRunner === undefined ? {} : { run: options.billingRunner }), onRead: () => loop.wake() });
  // The watches of the copies in the view have the billing reads. The worker keeps its own times and its ready state.
  const copyChecks: CopyChecks | undefined =
    worker === undefined || billing === undefined ? worker : { watches: () => billing.watches(), shift: (size) => worker.shift(size), ready: () => worker.ready() };
  const group = firstCheckGroup(options.secret, copyCheck, worker);
  const replies = twilio?.replies;
  const spent = twilio?.spend;
  const keptReads = (options.keptReports?.pages ?? []).map((page) => keptReportsWatch({ page, reports: options.keptReports!.reports, pace, transport: options.transport }));
  const reads = [...keptReads, ...(replies === undefined ? [] : [replies]), ...(spent === undefined ? [] : [spent]), ...(presses === undefined ? [] : [presses])];
  // The text channel takes its units from the gates of the call channel. Thus the quota of the call channel counts the texts too.
  const channels = [
    pushover,
    ...(twilio === undefined ? [] : [twilio.channel, ...(twilio.text === undefined ? [] : [twilio.text])]),
    ...(webhook === undefined ? [] : [webhook]),
    ...(email === undefined ? [] : [email]),
    ...(sounder === undefined ? [] : [sounder]),
    ...(mesh === undefined ? [] : [mesh.channel]),
  ];
  // The labels of the places go only into the why line of each message. The policy of the configuration replaces the default policy of the core.
  // A person with a score rule needs the priors in the policy (AL-31). With no score rule, the policy stays the same.
  // The software of the stack goes into the policy (AL-197). Each assessment matches the advisories to it again.
  const assess = policyWithSoftware(
    policyWithPriors(
      config.assess,
      recipients.map((recipient) => recipient.watch),
      options.priors,
    ),
    config.software,
  );
  // The phone origin of the intake of this copy: the pages of the links of its messages.
  const phoneIntake = copy.phoneIntake;
  const ackToken = options.ackToken;
  const delivery: DeliveryOptions = {
    recipients,
    channels,
    labels: placeLabels(placed),
    ...(assess === undefined ? {} : { assess }),
    // The sources of this copy: a report of only other sources came from another copy, maybe of a newer build (AL-76).
    sources: new Set(descriptors.map((descriptor) => descriptor.id)),
    ...(options.priors === undefined ? {} : { priors: options.priors }),
    ...DELIVERY_TIMES,
    rank: copy.rank,
    rankDelay: RANK_DELAY,
    ...(copy.leaveChannels === undefined ? {} : { leaveChannels: copy.leaveChannels }),
    ...(config.rankDelay === undefined ? {} : { rankDelays: config.rankDelay }),
    rankFloor: config.rankFloor ?? RANK_FLOOR,
    sendLimits: sendLimitsOf(config.sendLimit),
    throttle: throttleOf(config.throttle),
    ...(phoneIntake === undefined || ackToken === undefined ? {} : { ackLink: (key: string, title: string): string => ackLink(phoneIntake, ackToken, key, title) }),
  };
  // The check-ins of the configuration (AL-68). The copies share the taps (AL-68-runtime-2), thus each copy with an intake
  // operates them. A copy of rank 1 waits its rank before each send, as in the delivery step. The wait of a check-in is the
  // longer wait of its two levels. With no entry `checkIns`, the runtime has no check-in. With no intake of the operator, the
  // person has no way to check in on this copy, thus the copy operates no check-in.
  // The check-in link of each reminder (AL-273): the page on the phone origin of the intake of this copy, with the token of the links.
  const linkToken = options.checkInToken;
  const linkOf = phoneIntake === undefined || linkToken === undefined ? undefined : (checkIn: string): string => checkInLink(phoneIntake, linkToken, checkIn);
  const checkIns: CheckInOptions | undefined =
    config.checkIns === undefined || config.checkIns.length === 0 || options.tell === undefined
      ? undefined
      : {
          checkIns: config.checkIns,
          recipients,
          contacts: options.config.checkIns ?? new Map(),
          channels,
          callLimit: DELIVERY_TIMES.callLimit,
          retry: DELIVERY_TIMES.retry,
          rank: copy.rank,
          rankDelay: Math.max(rankDelayOf("urgent", config.rankDelay, RANK_DELAY) ?? RANK_DELAY, rankDelayOf("life-safety", config.rankDelay, RANK_DELAY) ?? RANK_DELAY),
          floors: rankFloors(
            channels.map((channel) => channel.describe()),
            config.rankFloor ?? RANK_FLOOR,
          ),
          ...(copy.leaveChannels === undefined ? {} : { leaveChannels: copy.leaveChannels }),
          ...(linkOf === undefined ? {} : { link: linkOf }),
        };

  // The kept part of the last pass of the runtime, from the loop or from a direct call of `pass`. The map reads it. It has
  // no routes: they grow with the live incidents and the persons (AL-145).
  let latest: KeptPass | undefined;
  // The time of the first pass of this start. The answer of the exchange tells that the copy is steady after `LOUD_STEADY` of passes (AL-108).
  let first: Pick<Pass, "at"> | undefined;
  // The live metrics (AL-132). Each collection reads the levels: the feeds of the start, the persons and the open incidents of the routes of the last pass.
  const levels = (): RuntimeLevels => ({ feeds: chosen.feeds.length, persons: options.config.recipients.length, incidents: latest?.open ?? 0 });
  // The wall time of the last write of the snapshot of the start. A start that read a fresh snapshot counts from its start, thus
  // it writes no copy of the snapshot that it read at its first passes, when the other work of the start is due (AL-115). Before
  // the first write of a start with no snapshot or with an old snapshot, it is undefined.
  let snapshotAt: Instant | undefined;
  // A write of the snapshot is in progress (AL-115). A pass in the write starts no second write.
  let snapshotting = false;
  const snapshotFloor = options.startSnapshotFloor ?? START_SNAPSHOT_FLOOR;
  // The stack of the alert chain (AL-90). `instanceProblems` refuses a stack with a fault, thus a read that fails gives no chain.
  const chainRead = config.chain === undefined ? undefined : readChain(config.chain);
  const chain = chainRead?.ok === true ? chainRead.chain : undefined;
  // Before the first pass, the live incidents are not known, thus the count of the paths has no reading.
  const paths = (): readonly ChainPaths[] => (chain === undefined || latest === undefined ? [] : chainPaths(chain, latest.view.incidents));
  const metrics = options.meter === undefined ? undefined : runtimeMetrics(options.meter, levels, paths);
  // The route line of this copy comes from the heap limit of its process, not from the memory of the host (AL-249).
  const routes = routeLine(options.heapLimit ?? processHeapLimit());
  const runtime: Runtime = openRuntime({
    log: options.log,
    clock: wall,
    sources,
    watch: (source) => ({ places: sourcePlaces(placed, source.id) }),
    near: (source) => sourceNear(placed, source),
    view: {
      places,
      kinds,
      expectations: instanceExpectations(config.expectations, descriptors),
      delay: DELAY_LIMITS,
      ...(config.link === undefined ? {} : { link: config.link }),
      ...(config.channelDown === undefined ? {} : { channelDown: config.channelDown }),
      ...(config.sourceClear === undefined ? {} : { sourceClear: config.sourceClear }),
      ...(config.coverageHold === undefined ? {} : { coverageHold: config.coverageHold }),
      ...(config.systemHolds === undefined ? {} : { systemHolds: config.systemHolds }),
      ...(chain === undefined ? {} : { chain }),
      // The status messages of the persons. The list is also present with no person, thus a status that leaves the configuration ends its lines.
      statuses: statusWatches(config, recipients),
      ...(assess === undefined ? {} : { assess }),
    },
    ...(passAt === undefined ? {} : { places: passAt }),
    ...(staleAt === undefined ? {} : { stale: staleAt }),
    run: options.run,
    copy: copy.id,
    delivery,
    // The bound of the reports of the state (AL-145). Without the field, the runtime gives `REPORT_LIMIT`.
    ...(config.reportLimit === undefined ? {} : { reportLimit: config.reportLimit }),
    // The count of the routes at which the view tells of a risk to the start (AL-249).
    routeLimit: routes.limit,
    // The drills of the live paths that this copy starts (AL-43). Each person keeps the quiet window of the configuration.
    drills: copyDrills(config.drills ?? [], recipients, copy.id, copy.rank),
    // The drills of the other copies, in the watch of this copy. A copy that stops for a full window tells nothing.
    drillWatches: watchedDrills(config.drills ?? [], recipients, copy.id, copy.rank),
    ...(checkIns === undefined ? {} : { checkIns }),
    // The loop exists before the first pass, and only a pass starts a wake.
    wake: () => loop.wake(),
    // Each stage of a quota is a line of system reports, and so is each stage of a balance.
    quotas,
    balances,
    // Each level of the use of a hard limit is a line of system reports (AL-111).
    ...(uses.length === 0 ? {} : { uses }),
    // Each stage of the joint down time of the copies is a line of system reports (AL-148).
    ...(joint === undefined ? {} : { joint }),
    // Each read of the first check of this copy gives the events of the up time of the copy (AL-303).
    ...(copyCheck === undefined ? {} : { copyCheck }),
    // Each stage of a drift check of a copy host is a line of system reports (AL-139).
    ...(drift === undefined ? {} : { drift }),
    // Each family of a store with no entry at the end of its window after the start is a line of system reports (AL-86).
    stores: () => shapes.fill(startedAt, STORE_FILL_WINDOW, shapeSources(runtime.config.sources).map((source) => source.id)),
    // Each block of the event loop of 1 s or more is a line of system reports (AL-88).
    ...(options.loopBlocks === undefined ? {} : { blocks: options.loopBlocks }),
    // Each step of a pass names its phase for the watch of long blocks (AL-222).
    ...(options.phase === undefined ? {} : { phase: options.phase }),
    // A failed integrity check of the log is a line of system reports (AL-223).
    ...(options.logIntegrity === undefined ? {} : { integrity: options.logIntegrity }),
    // The low memory and each stop for lack of memory of the host are lines of system reports (AL-285).
    ...(memory === undefined ? {} : { memory: memory.memory }),
    // Each pass reads the replies of the texts, the spend of Twilio and the presses of the reminder calls when each read is due.
    // The billing watch reads the billing of a down copy (AL-70).
    ...(reads.length === 0 && billing === undefined ? {} : { reads: [...reads, ...(billing === undefined ? [] : [billing])] }),
    // Each pass waits for the first round of the exchange, and its view has a line for each fault of another copy.
    ...(copyChecks === undefined ? {} : { copies: copyChecks }),
    // The readings of each fetch go to their store, not to the log.
    ...(options.readings === undefined ? {} : { readings: options.readings }),
    // Each age check gets its live limit from the measured ages of its source (AL-207).
    ...(options.canaryAges === undefined ? {} : { canaryAges: options.canaryAges }),
    ...(options.onReadingsFault === undefined ? {} : { onReadingsFault: options.onReadingsFault }),
    // The new reports of each fetch go to the counters of the live metrics.
    ...(metrics === undefined ? {} : { onReports: (reports) => metrics.reports(reports) }),
    ...(options.startSnapshot === undefined ? {} : { startSnapshot: options.startSnapshot }),
    // After each pass, the store of shapes gets the outlines that are due, and it ends before the next fetch from its host (AL-33).
    // The keeper of the transit catalog reads the catalog when its copy is due. The pass does not wait for the two.
    // The two start at a pass after the good start (AL-75). The entry marks the start after this function, thus the pass that
    // makes the start good starts neither of them.
    // The keeper of shapes gets the live incidents of each pass, also of the first pass. Thus the map of the first pass has
    // the simplified shapes of the regions of the incidents, not their full outlines (AL-176). Before the good start, no
    // refresh starts.
    onPass: async (pass) => {
      // Each part of this work has a name (AL-222). Two blocks of 25 s in "pass: work after the pass" had no other name.
      // The plans of the check-ins close the windows of the presses and move their ends (AL-278).
      if (presses !== undefined && pass.checkIns !== undefined) presses.plans(pass.checkIns.plans, wall.now());
      const good = within("after pass: keep of the pass", () => {
        latest = keptPass(pass);
        first ??= { at: pass.at };
        return options.startGood?.() ?? true;
      });
      within("shapes: steps after a pass", () => shapes.afterPass(pass.view.incidents, good ? refreshUntil(runtime.config.sources, (descriptor) => nextFetch(runtime.state(), descriptor)) : undefined));
      if (good) {
        if (transit !== undefined) within("transit: steps after a pass", () => transit.afterPass());
        // The snapshot of the start (AL-105). The first write is at the first pass after the good start, when the log has
        // `snapshotFloor` new events since the last snapshot. The write has short transactions with pauses, thus the loop
        // answers its probes in the write (AL-115). The period counts from the start of the write. A failed write tries again
        // at the next pass.
        const snapshotDue = within("snapshot: due check of the write", () => options.startSnapshot !== undefined && !snapshotting && (snapshotAt === undefined || wall.now() >= snapshotAt + START_SNAPSHOT_EVERY) && runtime.eventsAfterSnapshot() >= snapshotFloor);
        if (snapshotDue) {
          const before = snapshotAt;
          snapshotAt = wall.now();
          snapshotting = true;
          try {
            await runtime.writeStartSnapshot();
          } catch (error) {
            snapshotAt = before;
            options.onStartSnapshotFault?.(error);
          } finally {
            snapshotting = false;
          }
        }
      }
      await options.onPass?.(pass);
    },
    fetchLimit: options.fetchLimit ?? INSTANCE_FETCH_LIMIT,
  });
  // A start that folded `snapshotFloor` events or more after its snapshot read an old snapshot. It writes at its first pass after
  // the good start, and does not wait for the period. Thus a runtime that stops before the end of each period still moves its
  // snapshot, and the next start folds fewer events (AL-222).
  if (runtime.start.snapshot !== undefined && runtime.start.events < snapshotFloor) snapshotAt = startedAt;
  const loop = createLoop({
    pass: (stop) => runtime.pass(stop),
    clock,
    wall,
    times: loopTimes(runtime.config.sources, { delivery, fetchLimit: INSTANCE_FETCH_LIMIT }),
    ...(options.onError === undefined ? {} : { onError: options.onError }),
  });
  // The map assesses each live incident with the policy of the delivery. Thus the level on the map is the level of the person.
  const people = recipients.map((recipient) => recipient.watch);
  // The reads of the API have names (AL-222). The map and the history read each live incident and its shapes.
  const map = (): MapPayload =>
    within("api: map", () =>
      mapPayload({
      at: latest?.at ?? null,
      incidents: latest?.view.incidents ?? [],
      coverage: latest?.view.coverage ?? [],
      people,
      places: placed.places,
      ...(delivery.assess === undefined ? {} : { policy: delivery.assess }),
      ...(options.priors === undefined ? {} : { priors: options.priors }),
      foreign: foreignIncidents(runtime.state().merge.reports, delivery.sources),
      // The basemap comes first: the display lookup gives its simplified shapes (AL-176).
      basemap: shapes.basemap(),
      shape: shapes.display,
      // The breadth of the indicator signals of the last pass. A runtime with no store of the readings has none.
      ...(latest?.breadth === undefined ? {} : { breadth: latest.breadth }),
      // The surprise of the signals of the last pass (AL-24). A fault of the history of the units gives none.
      ...(latest?.surprise === undefined ? {} : { surprise: latest.surprise }),
      }),
    );
  // The health reads the view of the last pass. The watches of the copies, the balances and the channels are at the time of the read.
  const health = (): HealthPayload =>
    within("api: health", () =>
      healthPayload({
      at: latest?.at ?? null,
      now: wall.now(),
      sources: latest?.view.health ?? [],
      lateness: latest?.view.lateness ?? [],
      coverage: latest?.view.coverage ?? [],
      copies: worker?.watches() ?? [],
      quotas: quotas(),
      balances: balances.flatMap((watch) => watch.balance() ?? []),
      reads: [
        ...[...reads, ...uses, ...(joint === undefined ? [] : [joint]), ...(copyCheck === undefined ? [] : [copyCheck.watch])].map((watch) => watch.health()),
        ...(drift?.health() ?? []),
        ...(billing?.health() ?? []),
        // The age of the last fix of each moving place, with no position (AL-40).
        ...(position === undefined ? [] : fixReads(placed, position.fixes(), position.refusals(), wall.now())),
      ],
      channels: runtime.channels(),
      channelDown: channelDownPolicy(runtime.config.channelDown),
      // The reach and the overdue sends of the last pass show a stuck channel whose failures open no run.
      ...(config.channelReach === undefined ? {} : { channelReach: config.channelReach }),
      overdue: latest?.delivery?.overdue ?? [],
      secrets: options.secretValues ?? [],
      ...(options.lastHold === undefined ? {} : { lastHold: options.lastHold }),
      ...(options.traceView === undefined ? {} : { traceView: options.traceView }),
      }),
    );
  // The history reads the merge state at the time of the read, with the link rule of the view and the delivery.
  const link = linkRule(runtime.config.link ?? DEFAULT_LINK_POLICY);
  // The steps run in slices with a turn of the event loop between them (AL-266). On 2026-11-30 one read of the full
  // history held the event loop of a home copy for 3.2 s. The merge state of the read is the state at its start.
  const history = async (since: Instant | null): Promise<HistoryPayload> => {
    const steps = historySteps({
      at: latest?.at ?? null,
      since,
      merge: runtime.state().merge,
      entered: runtime.entered(),
      people,
      places: placed.places,
      ...(delivery.assess === undefined ? {} : { policy: delivery.assess }),
      sources: delivery.sources,
      shape: shapes.display,
      link,
    });
    return (await runSlices(phasedSteps(within, "api: history", steps))).value;
  };
  // The feed runs in slices as the history does. It reads no person and no place (AL-293).
  const feed = async (since: Instant | null): Promise<FeedPayload> => {
    const steps = feedSteps({
      at: latest?.at ?? null,
      since,
      merge: runtime.state().merge,
      entered: runtime.entered(),
      ...(delivery.assess === undefined ? {} : { policy: delivery.assess }),
      shape: shapes.display,
      link,
    });
    return (await runSlices(phasedSteps(within, "api: feed", steps))).value;
  };
  // A round that imports an event or changes the stage of a copy starts a pass soon.
  const rounds =
    worker === undefined
      ? undefined
      : exchangeLoop({
          worker,
          clock,
          onRound: (round) =>
            within("exchange: report of a round", () => {
              if (round.changed) loop.wake();
              options.onExchange?.(round);
            }),
        });
  const copies: InstanceCopies | undefined =
    options.exchange === undefined
      ? undefined
      : { source: { runtime, clock: wall, configHash: options.exchange.configHash, drills: () => runtime.state().drills, steady: () => steadyPasses(first, latest), fetched: () => lastRound(runtime.state().fetched), ...periodOf(runtime.config.sources), ...(options.exchange.deployUntil === undefined ? {} : { deployUntil: options.exchange.deployUntil }), ...(options.exchange.lastEnd === undefined ? {} : { lastEnd: options.exchange.lastEnd }), ...(options.exchange.memory === undefined ? {} : { memory: options.exchange.memory }) }, ...(worker === undefined || rounds === undefined ? {} : { worker, loop: rounds }) };
  outage = outageWorker(options, loop.times.passLimit, within);
  return {
    runtime,
    startedAt,
    loop,
    shapes,
    ...(transit === undefined ? {} : { transit }),
    ...(start === undefined ? {} : { zones: start.counts }),
    strayLeaves,
    routeLine: routes,
    levels,
    quotas,
    balances,
    uses,
    ...(joint === undefined ? {} : { joint }),
    ...(group === undefined ? {} : { endGroup: group }),
    ...(drift === undefined ? {} : { drift }),
    ...(billing === undefined ? {} : { billing }),
    ...(replies === undefined ? {} : { replies }),
    ...(presses === undefined ? {} : { presses }),
    ...(spent === undefined ? {} : { spend: spent }),
    ...(twilio?.useReads === undefined ? {} : { useReads: useReadsAt(twilio.useReads, options.wall) }),
    map,
    health,
    history,
    feed,
    interests,
    hosts: () => hostsPayload(pace.scheduler, wall.now(), (options.keptReports?.pages ?? []).map((page) => page.host)),
    ...(outage === undefined ? {} : { outage }),
    ...(mesh === undefined ? {} : { mesh: mesh.worker }),
    ...(copies === undefined ? {} : { copies }),
  };
}

/**
 * This function gives the watches of the checks of Healthchecks.io. They need the key of the management API. The host of the API
 * has one scheduler of its own, on the clocks of the instance, for the reads of both watches.
 *
 * - The watch of the joint down time of the copies (AL-148) reads the loud check.
 * - The watch of this copy (AL-303) reads the first check of the copy. Its events name the check with the id of the copy. A copy
 *   with the id `JOINT_CHECK` gets no such watch, because its events then mix with the events of the shared check.
 */
export function checkWatches(options: Pick<InstanceOptions, "secret" | "checks" | "transport">, copy: CopySettings, clock: Clock, wall: WallClock): { readonly joint?: JointWatch; readonly copyCheck?: CopyCheck } {
  const key = options.secret(CHECKS_KEY) ?? "";
  if (key === "") return {};
  const loud = options.secret(LOUD_PING_URL_KEY) ?? "";
  const own = copy.id === JOINT_CHECK ? "" : (options.secret(pingKeyOf(copy)) ?? "");
  const pace = sourcePace(clock, wall, 1);
  const reader = (url: string): ReturnType<typeof jointReader> => jointReader({ key, url, pace, transport: options.checks ?? options.transport, userAgent: USER_AGENT_NAME });
  return {
    ...(loud === "" ? {} : { joint: jointWatch({ read: reader(loud) }) }),
    ...(own === "" ? {} : { copyCheck: { check: copy.id, watch: jointWatch({ read: reader(own), what: `up time of the copy ${copy.id}` }) } }),
  };
}

/**
 * This function gives the checks of the ledger of the gaps (`gap-ledger.ts`): the checks of `checkWatches`, because only their
 * flips are in the log. The input `targets` is the answer of `pingTargets`. Without the key of the management API, it gives no check.
 */
export function ledgerChecks(secret: SecretLookup, targets: readonly PingTarget[], copy: Pick<CopySettings, "id">, config: Pick<AlertConfig, "channelReach">): readonly LedgerCheck[] {
  if ((secret(CHECKS_KEY) ?? "") === "") return [];
  const loud = targets.some((target) => target.successOnly);
  return targets.flatMap((target): readonly LedgerCheck[] => {
    if (target.successOnly) return [{ check: JOINT_CHECK, settle: LOUD_STEADY, ignores: machineChannels(config.channelReach) }];
    // The hold of the first check (`firstCheckGroup`) needs the loud check.
    return copy.id === JOINT_CHECK ? [] : [{ check: copy.id, settle: loud ? END_GROUP : 0 }];
  });
}

/**
 * This function gives the group of the repeated ends of a copy (`repeated-ends.ts`). It needs the watch of the first check
 * and another copy. It also needs the loud check, because only that check tells a loss of all the copies during a group.
 */
export function firstCheckGroup(secret: SecretLookup, copyCheck: CopyCheck | undefined, copies: Pick<CopyChecks, "watches"> | undefined): EndGroup | undefined {
  if (copyCheck === undefined || copies === undefined || (secret(LOUD_PING_URL_KEY) ?? "") === "") return undefined;
  return endGroup({ check: copyCheck.watch, copies: () => copies.watches() });
}

/** This function gives the use reads of the cap at the time of each call. */
function useReadsAt(reads: (at: number) => readonly UseRead[], wall: WallClock): () => readonly UseRead[] {
  return () => reads(wall.now());
}

/**
 * This function makes the worker of the deploy of the outage call when the configuration has an outage call. The function
 * `instanceProblems` checked the setup before. The bound of one deploy is the pass limit, because the drain holds it.
 */
function outageWorker(options: InstanceOptions, limit: Duration, within: PhaseScope): OutageDeployWorker | undefined {
  const twilio = twilioSetup(options.secret);
  const setup = outageSetup(options.config, options.secret, twilio.tag === "ok" ? twilio.value : undefined);
  if (setup.tag === "err" || setup.value === undefined) return undefined;
  const fetch = options.twilio;
  if (fetch === undefined) throw new Error("The configuration has an outage call, and the instance has no fetch for the requests of Twilio.");
  const log = options.onOutageLog;
  const deploy = outageDeploy(setup.value, {
    fetch,
    clock: options.clock,
    ...(log === undefined ? {} : { log }),
    ...(options.outageBundles === undefined ? {} : { bundles: options.outageBundles }),
    ...(options.outageOrder === undefined ? {} : { order: options.outageOrder }),
  });
  return outageDeployWorker({
    // The part of a deploy before its first wait has a name (AL-222). The requests of a deploy go through the fetch of Twilio.
    deploy: (signal) => within("outage: start of a deploy", () => deploy(signal)),
    clock: options.clock,
    wall: options.wall,
    limit,
    ...(log === undefined ? {} : { log }),
    ...(options.onOutageError === undefined ? {} : { onError: options.onOutageError }),
  });
}

/**
 * This function makes the watch of the presses of the reminder calls (AL-278). It needs check-ins with the intake of the
 * operator, the keys of Twilio and an outage call. Without them, it gives undefined, and no reminder call asks for a key.
 * The bearer token of the check-in links stays on this copy: the press Function writes to Twilio Sync, and this watch reads it.
 */
function pressWatchOf(
  options: InstanceOptions,
  checkIns: readonly CheckInConfig[] | undefined,
  copy: string,
  service: () => string | undefined,
  tap: (checkIn: string, duress: boolean) => boolean,
): PressWatch | undefined {
  if (checkIns === undefined || checkIns.length === 0 || options.tell === undefined || options.config.config.outage === undefined) return undefined;
  const setup = twilioSetup(options.secret);
  const fetch = options.twilio;
  if (setup.tag === "err" || setup.value === undefined || fetch === undefined) return undefined;
  const { credentials } = setup.value;
  const log = options.onOutageLog;
  return pressWatch({
    read: async (since, signal) => {
      const sync = service();
      if (sync === undefined) return { ok: false, message: "No good deploy of the outage call gave the Sync service of the presses." };
      return readCheckInPresses({ credentials, fetch, service: sync, copy, since }, signal);
    },
    tap: (checkIn, code) => pressTap(checkIns, { checkIn, ...(code === undefined ? {} : { code }) }, options.secret, tap),
    ...(log === undefined ? {} : { log }),
  });
}

/** The Twilio channels of an instance: the call channel and the text channel. Also the gates of the spend, the watch of the balance, the watch of the spend and the watch of the replies. */
interface TwilioParts {
  readonly channel: ChannelProcedures;
  /** The text channel, when the secrets have the number of the texts. */
  readonly text?: ChannelProcedures;
  readonly gates?: SpendGates;
  readonly watch?: BalanceWatch;
  readonly replies?: ReplyWatch;
  readonly spend?: SpendWatch;
  /** This function gives the use reads of the cap at an instant (AL-91). */
  readonly useReads?: (at: number) => readonly UseRead[];
}

/**
 * This function makes the webhook channel when the secrets have its key (AL-55). A bad value stops the start in
 * `instanceProblems`, thus this function makes no channel for it.
 */
function webhookChannel(options: InstanceOptions, now: () => Instant): ChannelProcedures | undefined {
  const setup = webhookSetup(options.secret);
  if (setup.tag === "err" || setup.value === undefined) return undefined;
  if (options.webhook === undefined) throw new Error("The secret store has the key of the webhook channel, and the instance has no fetch for it.");
  return createWebhookChannel({ secrets: setup.value, fetch: webhookSender(options, options.webhook), userAgent: WEBHOOK_USER_AGENT, now });
}

/**
 * This function gives the fetch of the webhook channel. A receiver on the computer of another copy gets the requests of this
 * copy through the relay of that copy.
 */
function webhookSender(options: InstanceOptions, direct: WebhookFetch): WebhookFetch {
  const relayUrl = options.copy?.peers?.find((peer) => peer.relayUrl !== undefined)?.relayUrl;
  if (relayUrl === undefined) return direct;
  const token = options.secret(COPY_TOKEN_KEY);
  if (options.relay === undefined || token === undefined) throw new Error(`A copy in peers has the field relayUrl, and the instance has no fetch of the relay or no value for ${COPY_TOKEN_KEY}.`);
  return relayedFetch({ relayUrl, token, direct, fetch: options.relay });
}

/**
 * This function makes the email channel when the secrets have its keys. The channel sends only to an address of the
 * opt-in list. An email has no STOP reply, thus the opt-in of an address has no changes.
 */
function emailChannel(options: InstanceOptions, records: readonly OptInRecord[], now: () => Instant): ChannelProcedures | undefined {
  const setup = emailSetup(options.secret);
  if (setup.tag === "err" || setup.value === undefined) return undefined;
  if (options.email === undefined) throw new Error("The secret store has the keys of the email channel, and the instance has no transport for it.");
  return createEmailChannel({
    transport: tracedEmailTransport(setup.value, options.email(setup.value)),
    from: { address: setup.value.user, name: EMAIL_FROM_NAME },
    optIn: (address, at) => optedIn(records, [], address, at),
    now,
  });
}

/**
 * This function makes the Twilio channels when the secrets have their keys. The function `instanceProblems` checked the keys before.
 * A spend entry gives one cap of the two channels and the watch of the balance. Its floor is in the currency of the account.
 */
function twilioChannel(options: InstanceOptions, spend: readonly SpendConfig[] | undefined, records: readonly OptInRecord[], press?: (about: MessagePress["about"], code: boolean) => string | undefined, acks?: { readonly service: () => string | undefined }): TwilioParts | undefined {
  const setup = twilioSetup(options.secret);
  if (setup.tag === "err" || setup.value === undefined) return undefined;
  const { credentials, from, textFrom } = setup.value;
  const fetch = options.twilio;
  if (fetch === undefined) throw new Error("The secret store has the keys of Twilio, and the instance has no fetch for the call channel.");
  const now = (): number => options.wall.now();
  const entry = spendEntryOf(twilioCallDescriptor(), spend);
  // The text channel sends only to a number of the opt-in list. The watch of the replies gives the STOP and START replies,
  // and the STOP blocks of Twilio until its next read. With no opt-in list, the channel sends no text.
  const replies =
    textFrom === undefined || records.length === 0
      ? undefined
      : replyWatch({ records, read: (since, signal) => readTwilioReplies({ credentials, fetch, to: textFrom, since }, signal) });
  const optIn: TextOptIn = replies?.optIn ?? { has: (number, at) => optedIn(records, [], number, at), stopped: () => undefined };
  const watched = replies === undefined ? {} : { replies };
  // The text channel takes the gates of the call channel, with the units of one text.
  const text = (gates?: SpendGates): { readonly text?: ChannelProcedures } =>
    textFrom === undefined
      ? {}
      : { text: createTwilioTextChannel({ credentials, from: textFrom, fetch, now, optIn, ...(gates === undefined ? {} : { spend: { ...gates, units: spendUnits(TWILIO_TEXT_COST_USD) } }) }) };
  // The address of the press of the key 1 in a reminder call (AL-273).
  // With `acks`, the read of a call also reads its press of the key 1.
  const pressed = {
    ...(press === undefined ? {} : { press }),
    ...(acks === undefined
      ? {}
      : {
          pressed: ackPressReads({
            service: acks.service,
            read: (service, call, signal) => readAckPress({ credentials, fetch, service, call }, signal),
            ...(options.meter === undefined ? {} : { meter: options.meter }),
          }),
        }),
  };
  if (entry === undefined) return { channel: createTwilioCallChannel({ credentials, from, fetch, now, ...pressed }), ...text(), ...watched };
  const store = options.spendStore;
  if (store === undefined) throw new Error(`The configuration has a spend entry for ${entry.provider}, and the instance has no store for its count.`);
  // The key names the provider, not the account SID.
  const gates = spendGates(spendQuota({ name: "Twilio spend", ...entry }), { key: `${entry.provider}:spend`, store, now });
  const watch = balanceWatch({
    provider: entry.provider,
    title: "Twilio",
    channels: textFrom === undefined ? [TWILIO_CHANNEL] : [TWILIO_CHANNEL, TEXT_CHANNEL_ID],
    floors: balanceFloors(entry.floor),
    read: (signal) => readTwilioBalance({ credentials, fetch }, signal),
  });
  // The watch of the spend adds the other usage of the account to the count of the gates (AL-57).
  const spent = spendWatch({ provider: entry.provider, gates, timeZone: entry.timeZone, read: (start, signal) => readTwilioSpend({ credentials, fetch, from: start, to: now() }, signal) });
  const channel = createTwilioCallChannel({ credentials, from, fetch, now, ...pressed, spend: { ...gates, units: spendUnits(TWILIO_CALL_COST_USD) } });
  // The gate of the own count gives the count read of this copy, and the watch of the spend gives the read of the account (AL-91).
  const uses = { provider: entry.provider, copy: (options.copy ?? ONLY_COPY).id, timeZone: entry.timeZone, own: gates.own, spend: () => spent.spend() };
  return { channel, gates, watch, spend: spent, useReads: (at) => spendUseReads(uses, at), ...text(gates), ...watched };
}

// The poll period of the sources for the answer of the exchange (AL-236). With no source, the answer tells no period.
function periodOf(sources: readonly SourceDescriptor[]): { readonly period?: Duration } {
  const period = pollPeriod(sources);
  return period === undefined ? {} : { period };
}
