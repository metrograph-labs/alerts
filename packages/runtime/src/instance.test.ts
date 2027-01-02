import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fakeClock, type Clock, type FakeClock, type WallClock } from "@mark1russell7/algebra/clock";
import {
  categoryOf,
  CONFIG_FORMAT,
  DANGER_TO_LIFE_CODES,
  COPY_FORMAT,
  escalate,
  reportId,
  DRILL_SUBJECT,
  failureMessage,
  HEALTH_FORMAT,
  healthPayloadSchema,
  holdingWatches,
  MAP_FORMAT,
  matchPlaces,
  matchSubjects,
  ONLY_COPY,
  parseConfig,
  STORE_FILL_WINDOW,
  WORK_DEFAULTS,
  type AlertConfig,
  type Watch,
  type ChannelId,
  type DrillConfig,
  type Delivery,
  type EscalationPolicy,
  type HoldingsConfig,
  type PersonId,
  type PlaceId,
  type ReportId,
  type SecretLookup,
  type CopySettings,
  type CopyMesh,
  type CopySounder,
  type SourceId,
  type SpendConfig,
  type TellConfig,
} from "@mark1russell7/alerts";
import { embeddedProcess } from "@mark1russell7/service";
import { CALL_LAST_SENTENCE, type TwilioFetch } from "@mark1russell7/alerts-channel-twilio";
import { parseWebhookSecrets, WEBHOOK_CHANNEL, WEBHOOK_EVENT, type WebhookFetch } from "@mark1russell7/alerts-channel-webhook";
import { EMAIL_CHANNEL, type EmailRaw, type EmailTransport, type SmtpConnection } from "@mark1russell7/alerts-channel-email";
import { MESH_CHANNEL, type LineReader, type LinkRunner } from "@mark1russell7/alerts-channel-mesh";
import { SOUNDER_CHANNEL, type CommandRunner } from "@mark1russell7/alerts-channel-sounder";
import { PUSHOVER_QUOTA, PUSHOVER_RESERVE_NOTICES, PUSHOVER_TIMEOUT_MS, type PushoverChannelOptions } from "@mark1russell7/alerts-channel-pushover";
import { createRequester, REQUEST_TIMES_NEEDED, type RequestEnd } from "@mark1russell7/alerts-fetch";
import { memoryCache, type ShapeCache } from "@mark1russell7/alerts-shapes-nws";
import { CANARY_PATH, createNwsSource, NWS_DESCRIPTOR } from "@mark1russell7/alerts-source-nws-api";
import { SOURCE_ID as NWR_SOURCE } from "@mark1russell7/alerts-source-nwr";
import { fakeSessions, NWWS_DESCRIPTOR } from "@mark1russell7/alerts-source-nwws";
import { OSV_PROVIDERS } from "@mark1russell7/alerts-source-osv";
import { RANSOM_PROVIDERS } from "@mark1russell7/alerts-source-ransomware";
import { NOTICE_PROVIDERS } from "@mark1russell7/alerts-source-breach-notices";
import { SWPC_KINDS } from "@mark1russell7/alerts-source-swpc";
import { USGS_BASE_URL, USGS_DESCRIPTOR } from "@mark1russell7/alerts-source-usgs";
import { CATALOG_URL, sourceIdOf, type CatalogCopy } from "@mark1russell7/alerts-source-gtfs-alerts";
import { KEV_KINDS } from "@mark1russell7/alerts-source-cisa-kev";
import { FUEL_PROVIDER } from "@mark1russell7/alerts-source-market-prices";
import { HALTS_DESCRIPTOR } from "@mark1russell7/alerts-source-nasdaq-halts";
import type { Ask, AskRequest } from "@mark1russell7/alerts-news-reader";
import { NEWS_DESCRIPTOR, NEWS_SPEND_KEY, newsSpendQuota, quotaSpendStore } from "@mark1russell7/alerts-source-news";
import { WIKIMEDIA_DESCRIPTOR } from "@mark1russell7/alerts-source-wikimedia";
import { CONFLICT_EVENTS_MEASURE, GDELT_DESCRIPTOR } from "@mark1russell7/alerts-source-gdelt";
import { AWS_DESCRIPTOR } from "@mark1russell7/alerts-source-aws";
import { AZURE_DESCRIPTOR } from "@mark1russell7/alerts-source-azure";
import { BOM_SWS_DESCRIPTOR, bomTimeText } from "@mark1russell7/alerts-source-bom-sws";
import { ATTACKS_L3_DESCRIPTOR, ATTACKS_L7_DESCRIPTOR, DNS_DESCRIPTOR, HIJACKS_DESCRIPTOR, LEAKS_DESCRIPTOR, ANOMALIES_DESCRIPTOR as RADAR_ANOMALIES, OUTAGES_DESCRIPTOR as RADAR_OUTAGES } from "@mark1russell7/alerts-source-cloudflare-radar";
import { FIREBASE_DESCRIPTOR, GCP_DESCRIPTOR } from "@mark1russell7/alerts-source-gcp";
import { descriptorOf as statusPageDescriptor, pagePath, STATUS_PAGES, type StatusPage } from "@mark1russell7/alerts-source-statuspage";
import { ENERGY_CHARTS_MEASURES, SOURCE_ID as ENERGY_CHARTS_SOURCE, WINDOW_MINUTES } from "@mark1russell7/alerts-source-energy-charts";
import { AIRPORTS_DELAYED_MEASURE, AIRPORTS_HELD_MEASURE, FAA_DESCRIPTOR } from "@mark1russell7/alerts-source-faa";
import { CERT_PROVIDERS } from "@mark1russell7/alerts-source-cert-feeds";
import { CSAF_PROVIDERS } from "@mark1russell7/alerts-source-csaf";
import { DATE_FORMAT as EIA_DATE_FORMAT, EIA_930_DESCRIPTOR, HOUR_MS, periodEnd, periodText } from "@mark1russell7/alerts-source-eia-930";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { metrics } from "@opentelemetry/api";
import { logs } from "@opentelemetry/api-logs";
import { InMemoryLogRecordExporter, LoggerProvider, SimpleLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { memoryQuotaStore, quotaGate, type Exchange, type Transport } from "polite-crawler/api";
import { DEFAULT_POLICY } from "polite-crawler/politeness";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_PATHS, apiProcedures } from "./api.ts";
import { openRequestTimes, REQUEST_COUNT_METRIC, REQUEST_DURATION_METRIC, REQUEST_LIMIT_METRIC, REQUEST_OUTCOME_ATTRIBUTE, REQUEST_SOURCE_ATTRIBUTE, REQUEST_WAIT_METRIC } from "./request-times.ts";
import { checkWatches, firstCheckGroup, ledgerChecks, pingHold, pingReach, ACCOUNT_SOURCES, BOM_SWS_KEY, FIRMS_KEY, readsFirms, readsGdelt, strayLeaveIds, strayLeavesText, CHECKS_KEY, EIA_KEY, CLOUDFLARE_RADAR_KEY, checksKeys, DAEMON_CHECK, daemonCheck, DELIVERY_TIMES, INSTANCE_CHANNELS, INSTANCE_CHECK, INSTANCE_EXPECTATIONS, instanceExpectations, INSTANCE_FETCH_LIMIT, INSTANCE_SOURCES, INSTANCE_TIMES, instanceCheck, instanceContextKey, instanceContextKeyParts, instanceProblems, instanceServices, shownNode, shownServices, LOUD_PING_URL_KEY, LOUD_STEADY, nwwsKeys, nwwsSetup, openInstance, PING_URL_KEY, pingKeyOf, pingTargets, RANK_DELAY, RANK_FLOOR, SOURCE_POLICY, hostsPayload, routesOf, sourcePace, twilioSetup, USER_AGENT_NAME, instanceSenders, copySounderProblems, sounderOptions, WEBHOOK_SECRET_KEY, WEBHOOK_USER_AGENT, webhookSetup, EMAIL_KEYS, emailSetup, type Instance, type InstanceOptions, copyMeshProblems, copyNewsProblems, meshLinkOptions, newsFactory, SUPERVISOR_WEBHOOK_KEY } from "./instance.ts";
import { withRegionAliases } from "./containing.ts";
import { heartbeat, heartbeatGap } from "./heartbeat.ts";
import { NO_PARTS } from "./config.ts";
import { configFilesOf } from "./config-sync.ts";
import { createPositionIntake } from "./position-intake.ts";
import { spendGates, spendQuota } from "./balance.ts";
import { CLOCK_SKEW_LIMIT, COPY_TOKEN_KEY, EXCHANGE_EVERY, EXCHANGE_LIMIT } from "./copy.ts";
import { NEWS_MODEL_KEYS } from "./news-ask.ts";
import { overdueLimit } from "./delivery.ts";
import type { ShapeKeeper, ShapeOutcome } from "./shapes.ts";
import { FETCHES_AT_ONCE } from "./runtime.ts";
import { CATALOG_REFRESH, MAX_TRANSIT_FEEDS, type TransitCache, type TransitOutcome } from "./transit.ts";
import { nextFetch } from "./view.ts";
import { createTellIntake, TELL_DESCRIPTOR } from "./tell-intake.ts";
import { createReportIntake, readReportFile, REPORT_DESCRIPTOR, REPORT_FILE, REPORT_SOURCE, type ReportInput } from "./report-intake.ts";
import type { TellEvent } from "./tell-message.ts";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { modeEvents } from "./observe.ts";
import { openReadingStore, READINGS_FILE } from "./readings.ts";
import { partChanges } from "./slots.ts";
import { detachedLifecycle } from "@mark1russell7/service/testing";
import { KEPT_PAGES } from "./kept-reports.ts";
import { startTelemetry } from "./telemetry.ts";
import { openRelay } from "./webhook-relay-host.ts";

// The Flood Warning was sent at 14:54 UTC on 2026-11-14, and it expires at 06:00 UTC on 2026-11-15.
// The keepalive was sent at 22:44:55 UTC. Thus at T0 the warning is active, and the keepalive is recent.
const T0 = Date.UTC(2026, 10, 14, 22, 50);
/** The host of the NWS API. */
const HOST = "api.weather.gov";
const MINUTE = 60_000;
const pushover = "pushover" as ChannelId;
const person = "person-1" as PersonId;
const place = "place-1" as PlaceId;

// A public point in McMullen County TX, in the polygon of the recorded Flood Warning. The polygon decides the
// match, not the county code. No request of a source holds the point.
const LONGITUDE = -98.55;
const LATITUDE = 28.3;

const policy = (level: EscalationPolicy["level"]): EscalationPolicy => ({ level, steps: [{ channel: pushover, at: 0 }], exhaustedAfter: 20 * MINUTE });

// A copy with rank 1 and its own first check. The addresses are fake.
const CLOUD_KEY = "HEALTHCHECKS_PING_URL_CLOUD";
const CLOUD: CopySettings = { format: COPY_FORMAT, id: "cloud", rank: 1, listen: { host: "cloud.example", port: 4751 }, peers: [{ id: "home", url: "http://home.example:4751" }], pingKey: CLOUD_KEY };

const CONFIG: AlertConfig = {
  format: CONFIG_FORMAT,
  places: [
    {
      id: place,
      label: "Place",
      at: [LONGITUDE, LATITUDE],
      codes: [
        { system: "state", code: "TX" },
        { system: "ugc", code: "TXC311" },
        { system: "same", code: "048311" },
        { system: "iso3166", code: "US" },
      ],
      bufferKm: 5,
    },
  ],
  people: [{ watch: { person, places: [place], rules: [] } }],
  contacts: [{ person, channel: pushover, address: { user: { secret: "PUSHOVER_USER_KEY" } } }],
  policies: [policy("life-safety"), policy("urgent"), policy("notice")],
};

// A moving place of the tests (AL-40). The fixed place is 8.9 km north of the polygon of the recorded Flood Warning, thus out of it.
const MOVING_PLACE = "place-moving" as PlaceId;
const MOVING_DEVICE = "ph";
const MOVING_CONFIG: AlertConfig = {
  ...CONFIG,
  places: [
    { ...CONFIG.places[0]!, at: [LONGITUDE, 28.46] },
    { id: MOVING_PLACE, label: "Phone", codes: [{ system: "state", code: "TX" }, { system: "iso3166", code: "US" }], bufferKm: 5, moving: { device: MOVING_DEVICE, maxAgeMinutes: 30 } },
  ],
  people: [{ watch: { person, places: [place, MOVING_PLACE], rules: [] } }],
};

// Fake keys: 30 letters and digits, as Pushover keys are. A test looks for them in each message.
const SECRETS = { PUSHOVER_APP_TOKEN: "t".repeat(30), PUSHOVER_USER_KEY: "u".repeat(30) };
const store =
  (values: Readonly<Record<string, string>>): SecretLookup =>
  (name) =>
    values[name];

/** This function reads a recorded answer of a source package. */
function fixture(source: string, name: string): string {
  const root = dirname(createRequire(import.meta.url).resolve(`@mark1russell7/${source}/package.json`));
  return readFileSync(join(root, "fixtures", name), "utf8");
}

/**
 * The answer of GFZ to a query. It has a quiet value (1) for each interval of the index of the query, and the license
 * of GFZ. Only the answer of Kp has a status. The recorded answers of the package `source-gfz` are of later days than
 * the time of the tests.
 */
function gfzAnswer(url: URL): string {
  const index = url.searchParams.get("index") ?? "Kp";
  const step = index === "Kp" ? 3 * 3_600_000 : 1_800_000;
  const start = Date.parse(url.searchParams.get("start") ?? "");
  const end = Date.parse(url.searchParams.get("end") ?? "");
  const datetime: string[] = [];
  for (let at = start; at <= end; at += step) datetime.push(new Date(at).toISOString().replace(".000Z", "Z"));
  const status = index === "Kp" ? { status: datetime.map(() => "pre") } : {};
  return JSON.stringify({ [index]: datetime.map(() => 1), datetime, meta: { license: "CC BY 4.0", source: "GFZ Potsdam" }, ...status });
}

/**
 * The answer of Energy-Charts to a query. It has the nominal frequency (50 Hz) for each second of the query, and the
 * license of Energy-Charts. The recorded answers of the package `source-energy-charts` are of later days than the time of the tests.
 */
function energyChartsAnswer(url: URL): string {
  const start = Number(url.searchParams.get("start")) * 1000;
  const end = Number(url.searchParams.get("end")) * 1000;
  const time = (at: number): string => new Date(at).toISOString().replace(".000Z", "+00:00");
  const data: { timestamp: string; values: { frequency: number } }[] = [];
  for (let at = start; at <= end; at += 1000) data.push({ timestamp: time(at), values: { frequency: 50 } });
  return JSON.stringify({
    schema_version: "2.0",
    endpoint: "frequency",
    timezone: "UTC",
    unit: "Hz",
    available_from: time(start),
    available_until: time(end),
    data,
    attributes: { region: "DE-Freiburg" },
    license: "CC BY 4.0 (creativecommons.org/licenses/by/4.0), attribution: energy-charts.info",
    deprecated: false,
  });
}

/**
 * The answer of the FAA: the airport status at the time `T0`, with a delay at one airport of Texas, `IAH`, and no
 * program.
 */
function faaAnswer(): string {
  const [day, date, month, year, time] = new Date(T0).toUTCString().replace(",", "").split(" ");
  const update = `${day ?? ""} ${month ?? ""} ${date ?? ""} ${time ?? ""} ${year ?? ""} GMT`;
  const delay = "<Delay><ARPT>IAH</ARPT><Reason>WX:Wind</Reason><Arrival_Departure Type=\"Departure\"><Min>15 minutes</Min><Max>29 minutes</Max><Trend>Increasing</Trend></Arrival_Departure></Delay>";
  return `<AIRPORT_STATUS_INFORMATION><Update_Time>${update}</Update_Time><Delay_type><Name>General Arrival/Departure Delay Info</Name><Arrival_Departure_Delay_List>${delay}</Arrival_Departure_Delay_List></Delay_type></AIRPORT_STATUS_INFORMATION>`;
}

/**
 * The answer of NDW: the recorded publication of the package `source-ndw`, with the time `T0`. The recorded publication is
 * of a later day than the time of the tests. The fake network gives the XML with no gzip, as a transport that removes it.
 */
function ndwAnswer(): Uint8Array {
  const xml = fixture("alerts-source-ndw", "actueel-beeld-20261125T0112Z.xml").replace(/<com:publicationTime>[^<]+</, `<com:publicationTime>${new Date(T0).toISOString()}<`);
  return new TextEncoder().encode(xml);
}

/**
 * The answer of Digitraffic to the rail query: the recorded answer of the package `source-digitraffic-rail`, with each
 * actual time at `T0`. The recorded answer is of a later day than the time of the tests.
 */
function railAnswer(): string {
  return fixture("alerts-source-digitraffic-rail", "rail-20261125T1331Z.json").replace(/"actualTime": "[^"]+"/g, `"actualTime": "${new Date(T0).toISOString()}"`);
}

/** The hosts of the feeds of the CSAF providers. */
const CSAF_HOSTS: ReadonlySet<string> = new Set(CSAF_PROVIDERS.map((provider) => new URL(provider.feed).hostname));

/** The URLs of the feeds of the CERT providers. Two of them share a host with another source: CISA also gives the KEV catalog. */
const CERT_FEEDS: ReadonlySet<string> = new Set(CERT_PROVIDERS.map((provider) => provider.feed));

/**
 * The answer of a CERT provider: an RSS feed with one item of 8 days before `T0`. The canary of each provider passes:
 * each limit is 10 days or more. No rule gives the item the kind of an exploited flaw, so no work of a person gets it.
 */
function certAnswer(): string {
  const time = new Date(T0 - 8 * 86_400_000).toUTCString();
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Feed</title><item><title>Example item</title><link>https://cert.example/item/1</link><guid>item-1</guid><pubDate>${time}</pubDate></item></channel></rss>`;
}

/**
 * The answer of a CSAF provider: a ROLIE feed with one advisory, updated 8 days before `T0`. A first fetch reads only the
 * advisories of the last 7 days, thus the fetch reads no document. The canary passes: each limit is 14 days or more.
 */
function csafAnswer(url: URL): string {
  const updated = new Date(T0 - 8 * 86_400_000).toISOString();
  return JSON.stringify({ feed: { id: "feed", entry: [{ id: "a-1", updated, link: [{ rel: "self", href: `${url.origin}/csaf/a-1.json` }] }] } });
}

/** The host of the data exports of OSV.dev. */
const OSV_BUCKET = new URL((OSV_PROVIDERS[0]!.feed as { readonly base: string }).base).hostname;

/**
 * The answer of the data exports of OSV.dev to a read of a change list: one MAL line of 25 hours before `T0`. A first
 * fetch reads only the changes of the last day, thus the fetch reads no record. The canary passes: its limit is 2 days.
 */
function osvListAnswer(): string {
  return `${new Date(T0 - 25 * 3_600_000).toISOString()},MAL-2026-1
`;
}

/**
 * The answer of the GitHub API to a read of the newest commit of the repository of malicious packages: one commit of 1
 * hour before `T0`. A first fetch reads no record. The answer has no name of a person.
 */
function osvCommitsAnswer(): string {
  return JSON.stringify([{ sha: "a".repeat(40), commit: { committer: { date: new Date(T0 - 3_600_000).toISOString() } } }]);
}

/**
 * The answer of EIA to a query of the hourly demand. Each hour of the query has the demand and the forecast of one
 * balancing authority, PJM, and of the sum US48. The demand of each hour is 1,000 MWh above its forecast.
 */
function eiaAnswer(url: URL): string {
  const start = periodEnd(url.searchParams.get("start"));
  const end = periodEnd(url.searchParams.get("end"));
  if (start === undefined || end === undefined) throw new Error("the query of EIA has no hours");
  const data: Record<string, string>[] = [];
  for (let at = start; at <= end; at += HOUR_MS) {
    for (const [respondent, forecast] of [["PJM", 90_000], ["US48", 430_000]] as const) {
      data.push({ period: periodText(at), respondent, type: "D", value: String(forecast + 1000), "value-units": "megawatthours" });
      data.push({ period: periodText(at), respondent, type: "DF", value: String(forecast), "value-units": "megawatthours" });
    }
    // A balancing authority with no forecast gives no reading, and the source stays healthy (AL-158).
    data.push({ period: periodText(at), respondent: "SCEG", type: "D", value: "2400", "value-units": "megawatthours" });
  }
  return JSON.stringify({ response: { total: String(data.length), dateFormat: EIA_DATE_FORMAT, frequency: "hourly", data }, apiVersion: "2.1.14" });
}

/**
 * The answer of CISA to the request of the KEV catalog. It has one real entry of the recorded catalog of the package
 * `source-cisa-kev`, with its dates moved to the day of the tests. The entry is due 14 days after the tests.
 */
function kevAnswer(): string {
  const catalog = JSON.parse(fixture("alerts-source-cisa-kev", "kev-20261117.json")) as { vulnerabilities: Record<string, unknown>[] } & Record<string, unknown>;
  const day = (offset: number): string => new Date(T0 + offset * 86_400_000).toISOString().slice(0, 10);
  const entry = { ...catalog.vulnerabilities[0], dateAdded: day(0), dueDate: day(14) };
  return JSON.stringify({ ...catalog, catalogVersion: day(0).replaceAll("-", "."), dateReleased: new Date(T0 - 3_600_000).toISOString(), count: 1, vulnerabilities: [entry] });
}

/**
 * The answer of a status page to the request of its summary. It is the recorded summary of the page of OpenAI in the
 * package `source-statuspage`, with its times moved to the time of the tests. The page of GitHub gives its incident,
 * which the provider watches after a fix. Each other page gives no incident.
 *
 * A page of StatusIQ (Pushover) gives the recorded feed of Pushover. Its queue of outbound messages has a major outage
 * since 10 minutes before the time of the tests. Each other component of the feed is operational.
 */
function statusPageAnswer(page: StatusPage): string {
  if (page.format === "statusiq") {
    const feed = fixture("alerts-source-statuspage", "pushover-20261118.xml");
    const title = "<title>Outbound Message Queue - Operational</title>";
    if (feed.split(title).length !== 2) throw new Error("the feed of Pushover has no one item of its queue");
    const [before, after] = feed.split(title) as [string, string];
    const since = new Date(T0 - 10 * 60_000).toUTCString();
    return `${before}<title>Outbound Message Queue - Major Outage</title>${after.replace(/<pubDate>[^<]*<\/pubDate>/, () => `<pubDate>${since}</pubDate>`)}`;
  }
  const summary = JSON.parse(fixture("alerts-source-statuspage", "openai-20261118.json")) as { page: Record<string, unknown>; incidents: Record<string, unknown>[] } & Record<string, unknown>;
  const time = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
  const live = summary.incidents.map((incident) => ({
    ...incident,
    created_at: time(-60),
    updated_at: time(-10),
    monitoring_at: time(-10),
    incident_updates: (incident["incident_updates"] as Record<string, unknown>[]).map((update, index) => ({ ...update, created_at: time(-10 - 20 * index), updated_at: time(-10 - 20 * index), display_at: time(-10 - 20 * index) })),
  }));
  return JSON.stringify({ ...summary, page: { ...summary.page, updated_at: time(-10) }, incidents: page.id === "statuspage-github" ? live : [] });
}

/**
 * The answer of Google Cloud Service Health to the request of its history. It is the first recorded incident of the package
 * `source-gcp` as it was after its first update. Its times move to the time of the tests. The incident has no end.
 */
function gcpAnswer(): string {
  const [outage] = JSON.parse(fixture("alerts-source-gcp", "incidents-20261118.json")) as Record<string, unknown>[];
  const { end: _end, ...live } = outage!;
  const time = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
  const region = [{ title: "Delhi (asia-south2)", id: "asia-south2" }];
  const latest = { created: time(-10), modified: time(-10), when: time(-10), text: "We are investigating an issue in asia-south2.", status: "SERVICE_DISRUPTION", affected_locations: region };
  return JSON.stringify([{ ...live, begin: time(-30), created: time(-20), modified: time(-10), most_recent_update: latest, updates: [latest], currently_affected_locations: region, previously_affected_locations: [] }]);
}

/**
 * The answer of the Firebase Status Dashboard to the request of its history. It is the recorded incident of Cloud Messaging
 * of the package `source-gcp` as it was after its first update. Its times move to the time of the tests. It has no end.
 */
function firebaseAnswer(): string {
  const [messaging] = JSON.parse(fixture("alerts-source-gcp", "firebase-incidents-20261118.json")) as Record<string, unknown>[];
  const { end: _end, ...live } = messaging!;
  const time = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();
  const first = (live["updates"] as Record<string, unknown>[]).at(-1)!;
  const latest = { ...first, created: time(-10), modified: time(-10), when: time(-10) };
  return JSON.stringify([{ ...live, begin: time(-30), created: time(-10), modified: time(-10), most_recent_update: latest, updates: [latest] }]);
}

/**
 * The answer of the AWS Health Dashboard to the request of its feed, in the shape of the recorded feed of the package
 * `source-aws`. It has one update of one live event in the region `eu-west-1`, 10 minutes before the time of the tests.
 */
function awsAnswer(): string {
  const seconds = Math.floor((T0 - 10 * MINUTE) / 1000);
  const item = [
    "<item>",
    "<title><![CDATA[Service disruption: Increased Error Rates]]></title>",
    "<link>https://status.aws.amazon.com/</link>",
    `<pubDate>${new Date(seconds * 1000).toUTCString()}</pubDate>`,
    `<guid isPermaLink="false">https://status.aws.amazon.com/#ec2-eu-west-1_${String(seconds)}</guid>`,
    "<description><![CDATA[We are investigating increased error rates in the eu-west-1 Region.]]></description>",
    "</item>",
  ].join("");
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title><![CDATA[Amazon Web Services Service Status]]></title><link>https://status.aws.amazon.com/</link><ttl>5</ttl>${item}</channel></rss>`;
}

/**
 * The answer of BoM to a POST of one method, made from the documented schema of the API. It holds no text of BoM. The
 * K index has one value of the hour before the time of the tests. The alerts and the warnings are empty.
 */
function bomAnswer(url: URL): string {
  if (!url.pathname.endsWith("/get-k-index")) return JSON.stringify({ data: [] });
  return JSON.stringify({ data: [{ index: 2, valid_time: bomTimeText(T0 - 60 * MINUTE), analysis_time: bomTimeText(T0 - 50 * MINUTE) }] });
}

/**
 * The answer of Cloudflare Radar to the request of one list. The outages are the real answer of 2026-11-18, with one
 * outage of a platform that started before the time of the tests. The anomalies and the route events are empty lists. The
 * attacks and the DNS failures are the synthetic series of `source-cloudflare-radar`.
 */
function radarAnswer(url: URL): string {
  if (url.pathname.endsWith("/annotations/outages")) return fixture("alerts-source-cloudflare-radar", "outages-20261118.json");
  if (url.pathname.includes("/attacks/")) return fixture("alerts-source-cloudflare-radar", "attacks-l7-synthetic.json");
  if (url.pathname.includes("/dns/")) return fixture("alerts-source-cloudflare-radar", "dns-synthetic.json");
  return JSON.stringify({ success: true, errors: [], result: { trafficAnomalies: [], events: [] } });
}

/** The last 14 days before the time of the tests, as YYYY-MM-DD, with the oldest day first. */
const PRICE_DAYS: readonly string[] = Array.from({ length: 14 }, (_, index) => new Date(T0 - (14 - index) * 24 * 60 * MINUTE).toISOString().slice(0, 10));

/** The answers of the sources of the markets: prices with no move, and lists with no event of the past days. */
function marketAnswer(url: URL): string | undefined {
  switch (url.hostname) {
    case "api.fdic.gov":
      return JSON.stringify({ meta: { total: 1 }, data: [{ data: { NAME: "Sample Bank", CERT: 1, CITYST: "SAMPLE, TX", FAILDATE: "1/2/2020", RESTYPE: "FAILURE", ID: "1" }, score: 0 }], totals: { count: 1 } });
    case "www.federalreserve.gov":
      return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>FRB</title><item><title>An old release</title><link>https://www.federalreserve.gov/a.htm</link><pubDate>Thu, 02 Jan 2020 16:00:00 GMT</pubDate></item></channel></rss>`;
    case "api.frankfurter.dev":
      return JSON.stringify(PRICE_DAYS.flatMap((date) => (url.searchParams.get("quotes") ?? "").split(",").map((quote) => ({ date, base: "USD", quote, rate: 1.5 }))));
    case "cdn-api.cboe.com":
      return ["DATE,OPEN,HIGH,LOW,CLOSE", ...PRICE_DAYS.map((day) => `${day.slice(5, 7)}/${day.slice(8)}/${day.slice(0, 4)},16.0,16.0,16.0,16.0`), ""].join("\n");
    case "api.manifold.markets":
      return JSON.stringify([{ id: "sample", question: "Is this a sample?", url: "https://manifold.markets/sample/a", probability: 0.5, createdTime: 1, uniqueBettorCount: 1 }]);
    case "api.eia.gov":
      if (!url.pathname.startsWith("/v2/petroleum/")) return undefined;
      return JSON.stringify({ response: { data: PRICE_DAYS.flatMap((period) => url.searchParams.getAll("facets[series][]").map((series) => ({ period, series, value: "3.000" }))) } });
    default:
      return undefined;
  }
}

/** The answer of Nasdaq Trader to the request of its trade halts feed: a feed with no halt, in the shape of the fixture of `source-nasdaq-halts`. */
function haltsAnswer(): string {
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" xmlns:ndaq="http://www.nasdaqtrader.com/"><channel><title>NASDAQTrader.com</title><ndaq:numItems>0</ndaq:numItems></channel></rss>`;
}

/**
 * The answer of Azure Status to the request of its feed, in the shape of the recorded feeds of the package `source-azure`.
 * It has one live incident of virtual machines in the region West Europe, 10 minutes before the time of the tests.
 */
function azureAnswer(): string {
  const published = new Date(T0 - 10 * MINUTE).toUTCString().replace(/GMT$/, "Z");
  const item = [
    "<item>",
    '<guid isPermaLink="false">active-virtual-machines-west-europe</guid>',
    "<link>https://status.azure.com/en-us/status/</link>",
    "<category>Virtual Machines</category><category>West Europe</category><category>Public Non-Regional</category>",
    "<title>Active - Virtual Machines in West Europe</title>",
    "<description>&lt;p&gt;We are investigating an issue in West Europe.&lt;/p&gt;</description>",
    `<pubDate>${published}</pubDate>`,
    "</item>",
  ].join("");
  return `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>Azure Status</title><link>https://status.azure.com/en-us/status/</link>${item}</channel></rss>`;
}

/** The status page of each host. */
const STATUS_HOSTS: ReadonlyMap<string, StatusPage> = new Map(STATUS_PAGES.map((page) => [new URL(page.base).hostname, page]));

/**
 * A fake network with recorded answers. The NWS API gives the Flood Warning to the request of the
 * state, the keepalive to the canary, and no alert to the WEA request. The IPAWS feed has no alert.
 *
 * The USGS and EMSC give their recorded earthquakes of 2026-11-16. No disc of these earthquakes reaches the place.
 * Each tsunami warning center gives its recorded statement of 2026-11-13. Each statement expired before the time of the tests.
 * The SWPC gives its recorded list of 2026-11-16. Its caps are far from the place, and its other messages have no area.
 *
 * GFZ gives a quiet value of the index Kp for each interval of the window of the query (`gfzAnswer`). Energy-Charts gives
 * the nominal frequency for each second of the query (`energyChartsAnswer`). The FAA gives one delay in Texas (`faaAnswer`). CISA gives a catalog with one live entry (`kevAnswer`).
 * BoM gives one K index, and no alert and no warning (`bomAnswer`). Cloudflare Radar gives one outage and no anomaly (`radarAnswer`).
 *
 * Each status page gives its summary or its feed (`statusPageAnswer`). Google Cloud gives one live incident (`gcpAnswer`). Firebase
 * gives one live incident of Cloud Messaging (`firebaseAnswer`). AWS gives one live event (`awsAnswer`). Azure gives one
 * live incident (`azureAnswer`).
 *
 * Each exchange takes `delay` milliseconds of real time, as on a busy runner. With `Infinity`, no exchange ends.
 */
/** The answer of the DOC API of GDELT: one synthetic article about a flash flood, 15 minutes before the time of the tests. */
function newsAnswer(): string {
  const seendate = new Date(T0 - 15 * MINUTE).toISOString().replace(/[-:]|\.\d{3}/gu, "");
  return JSON.stringify({ articles: [{ url: "https://news.example/flood", url_mobile: "", title: "Breaking: flash flooding closes roads in a river valley town", seendate, socialimage: "", domain: "news.example", language: "English", sourcecountry: "Exampleland" }] });
}

/** The answer of the California attorney general to the request of its list: the header with no notice. */
function californiaAnswer(): string {
  return '"Organization Name","Date(s) of Breach  (if known)","Reported Date"\r\n';
}

/** The answer of Ransomfeed to the request of its complete feed: a feed with no claim. */
function ransomfeedAnswer(): string {
  return `<?xml version='1.0' encoding='UTF-8' ?><rss version='2.0'><channel><title>Ransom Feed | RSS Complete</title><link>https://ransomfeed.it/</link><description>Ransomware victims RSS</description></channel></rss>`;
}

function network(delay = 0) {
  const exchanges: Exchange[] = [];
  const collection = (...names: string[]): string => JSON.stringify({ type: "FeatureCollection", features: names.map((name) => JSON.parse(fixture("alerts-source-nws-api", name))) });
  const nws: Readonly<Record<string, string>> = { "/alerts/active?area=TX": collection("nws-flw.json"), [CANARY_PATH]: collection("nws-keepalive.json") };
  const transport: Transport = async (exchange) => {
    exchanges.push(exchange);
    if (delay === Infinity) await new Promise<never>(() => undefined);
    if (delay > 0) await pause(delay);
    const url = new URL(exchange.url);
    if (url.hostname === "apps.fema.gov") return { status: 200, statusText: "OK", headers: { "content-type": "application/xml" }, body: fixture("alerts-source-ipaws", "feed-empty.xml") };
    if (url.hostname === "earthquake.usgs.gov") return { status: 200, statusText: "OK", headers: { "content-type": "application/geo+json" }, body: fixture("alerts-source-usgs", "feed-2.5_day-20261116T0327Z.geojson") };
    if (url.hostname === "www.seismicportal.eu") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: fixture("alerts-source-emsc", "query-2.5_day-20261116T0528Z.json") };
    if (url.hostname === "services.swpc.noaa.gov") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: fixture("alerts-source-swpc", "alerts-20261116T1553Z.json") };
    if (url.hostname === "kp.gfz.de") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: gfzAnswer(url) };
    const statusPage = STATUS_HOSTS.get(url.hostname);
    if (statusPage !== undefined) return { status: 200, statusText: "OK", headers: { "content-type": statusPage.format === "statusiq" ? "application/rss+xml;charset=utf-8" : "application/json; charset=utf-8" }, body: statusPageAnswer(statusPage) };
    if (url.hostname === "status.cloud.google.com") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: gcpAnswer() };
    if (url.hostname === "status.firebase.google.com") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: firebaseAnswer() };
    if (url.hostname === "status.aws.amazon.com") return { status: 200, statusText: "OK", headers: { "content-type": "application/rss+xml" }, body: awsAnswer() };
    if (url.hostname === "sws-data.sws.bom.gov.au") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: bomAnswer(url) };
    if (url.hostname === "api.cloudflare.com") return { status: 200, statusText: "OK", headers: { "content-type": "application/json;charset=UTF-8" }, body: radarAnswer(url) };
    if (url.hostname === "rssfeed.azure.status.microsoft") return { status: 200, statusText: "OK", headers: { "content-type": "text/xml; charset=utf-8" }, body: azureAnswer() };
    if (CERT_FEEDS.has(`${url.origin}${url.pathname}`)) return { status: 200, statusText: "OK", headers: { "content-type": "application/rss+xml" }, body: certAnswer() };
    if (url.hostname === "api.gdeltproject.org") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: newsAnswer() };
    if (url.hostname === "nominatim.openstreetmap.org") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: JSON.stringify([{ lat: "10.5", lon: "20.25", display_name: "A river valley town" }]) };
    if (url.hostname === "www.nasdaqtrader.com") return { status: 200, statusText: "OK", headers: { "content-type": "text/xml" }, body: haltsAnswer() };
    if (url.hostname === "www.cisa.gov") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: kevAnswer() };
    if (url.hostname === "api.energy-charts.info") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: energyChartsAnswer(url) };
    if (url.hostname === "rata.digitraffic.fi") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: railAnswer() };
    if (url.hostname === "opendata.ndw.nu") return { status: 200, statusText: "OK", headers: { "content-type": "application/x-gzip" }, body: "", bytes: ndwAnswer() };
    if (url.hostname === "nasstatus.faa.gov") return { status: 200, statusText: "OK", headers: { "content-type": "application/xml" }, body: faaAnswer() };
    if (url.hostname === OSV_BUCKET) return { status: 200, statusText: "OK", headers: { "content-type": "text/csv" }, body: osvListAnswer() };
    if (url.hostname === "api.github.com") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: osvCommitsAnswer() };
    if (url.hostname === "www.ransomlook.io") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: "[]" };
    if (url.hostname === "feeds.ransomfeed.it") return { status: 200, statusText: "OK", headers: { "content-type": "text/xml;charset=iso-8859-1" }, body: ransomfeedAnswer() };
    if (url.hostname === "oag.ca.gov") return { status: 200, statusText: "OK", headers: { "content-type": "text/csv; charset=utf-8" }, body: californiaAnswer() };
    if (url.hostname === "data.wa.gov") return { status: 200, statusText: "OK", headers: { "content-type": "application/json;charset=utf-8" }, body: "[]" };
    if (CSAF_HOSTS.has(url.hostname)) return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: csafAnswer(url) };
    const market = marketAnswer(url);
    if (market !== undefined) return { status: 200, statusText: "OK", headers: {}, body: market };
    if (url.hostname === "api.eia.gov") return { status: 200, statusText: "OK", headers: { "content-type": "application/json" }, body: eiaAnswer(url) };
    if (url.hostname === "www.tsunami.gov") {
      const name = url.pathname.endsWith("/PHEBCAP.xml") ? "PHEBCAP-20261116T1134Z.xml" : "PAAQCAP-20261116T1134Z.xml";
      return { status: 200, statusText: "OK", headers: { "content-type": "text/xml" }, body: fixture("alerts-source-tsunami", name) };
    }
    if (url.hostname !== "api.weather.gov") throw new Error(`The fake network has no route to ${url.hostname}.`);
    const body = nws[url.pathname + url.search] ?? collection();
    return { status: 200, statusText: "OK", headers: { "content-type": "application/geo+json" }, body };
  };
  return { transport, exchanges };
}

// The outlines of a county and a forecast zone that contain the place. TXZ230 is a code of these tests only.
const zoneSquare = (west: number, south: number, size: number): number[][] => [
  [west, south],
  [west + size, south],
  [west + size, south + size],
  [west, south + size],
  [west, south],
];
const ZONE_ANSWERS: Readonly<Record<string, string>> = {
  "/zones?area=TX&type=county": JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", geometry: null, properties: { id: "TXC311", type: "county", name: "County" } }] }),
  "/zones?area=TX&type=forecast": JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", geometry: null, properties: { id: "TXZ230", type: "public", name: "Zone" } }] }),
  "/zones/county/TXC311": JSON.stringify({ type: "Feature", geometry: { type: "Polygon", coordinates: [zoneSquare(-99, 28, 1)] }, properties: { id: "TXC311", name: "County" } }),
  "/zones/forecast/TXZ230": JSON.stringify({ type: "Feature", geometry: { type: "Polygon", coordinates: [zoneSquare(-98.6, 28.2, 0.2)] }, properties: { id: "TXZ230", name: "Zone" } }),
};

/** This function adds the answers of the zone service to a fake network. */
function withZones(net: ReturnType<typeof network>): Transport {
  return async (exchange, signal) => {
    const url = new URL(exchange.url);
    const body = url.hostname === "api.weather.gov" ? ZONE_ANSWERS[url.pathname + url.search] : undefined;
    if (body === undefined) return net.transport(exchange, signal);
    net.exchanges.push(exchange);
    return { status: 200, statusText: "OK", headers: { "content-type": "application/geo+json" }, body };
  };
}

/** This function adds the answers of the zone service with one fire zone of the state. It has the outline of the forecast zone. */
function withFire(net: ReturnType<typeof network>): Transport {
  const zones = withZones(net);
  const answers: Readonly<Record<string, string>> = {
    "/zones?area=TX&type=fire": JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", geometry: null, properties: { id: "TXZ230", type: "fire", name: "Fire zone" } }] }),
    "/zones/fire/TXZ230": ZONE_ANSWERS["/zones/forecast/TXZ230"]!,
  };
  return async (exchange, signal) => {
    const url = new URL(exchange.url);
    const body = url.hostname === "api.weather.gov" ? answers[url.pathname + url.search] : undefined;
    if (body === undefined) return zones(exchange, signal);
    net.exchanges.push(exchange);
    return { status: 200, statusText: "OK", headers: { "content-type": "application/geo+json" }, body };
  };
}

/** This function gives the subjects of the open lines of the empty families of the stores (AL-86), in their order. */
function emptyStores(instance: Instance) {
  return Object.values(instance.runtime.state().lines.open)
    .filter((line) => line.kind.code === "system.store.empty")
    .map((line) => line.about[0]?.id)
    .sort();
}

/** A fake Pushover server. It accepts each message. */
function pushoverServer() {
  const calls: Array<{ url: string; fields: Record<string, string> }> = [];
  const fetch: PushoverChannelOptions["fetch"] = async (url, init) => {
    calls.push({ url, fields: Object.fromEntries(new URLSearchParams(init.body ?? "")) });
    const body = { status: 1, request: `request-${calls.length}`, receipt: `receipt-${calls.length}` };
    return { status: 200, text: async () => JSON.stringify(body), headers: { get: () => null } };
  };
  return { fetch, calls };
}

// The limit of each fetch in these tests. With the interval of 60 s, a stall of 1.2 s of real time stops a fetch.
const TEST_FETCH_LIMIT = 60 * 60 * 1000;

// The real time between two steps of the fake clock. In this time, the microtasks, the callbacks and the real work of a step end.
const REAL_STEP_MS = 20;
// The most steps of `finish`: 10 minutes of fake time. The pauses of these steps take 12 s of real time.
// The time limit of a test in vitest.config.ts is more than 3 times this bound.
const FINISH_STEPS = 10 * 60;
const pause =(ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * This function moves the clock in steps of one second until the work ends. The waits of the pace of the sources end in the steps.
 * Before each step, it waits `REAL_STEP_MS` of real time. Thus slow real work does not move the fake time. On a busy runner, a step
 * after each turn of the event loop moved the clock 60 seconds in one fetch.
 * Then the limit of the fetch stopped the NWS source.
 * When the work does not end in `steps` steps, the function throws. Thus a stuck pass fails with this message, not at the time limit of the test.
 */
async function finish<T>(clock: FakeClock, work: Promise<T>, steps: number = FINISH_STEPS): Promise<T> {
  let done = false;
  work.then(
    () => (done = true),
    () => (done = true),
  );
  for (let step = 0; !done && step < steps; step++) {
    await pause(REAL_STEP_MS);
    if (!done) await clock.advance(1000);
  }
  if (!done) throw new Error(`The work did not end in ${steps} steps of the fake clock.`);
  return work;
}

/** This function gives the message of the error of a start. */
function messageOf(start: () => unknown): string {
  try {
    start();
  } catch (error) {
    return String(error);
  }
  throw new Error("The start did not throw.");
}

let opened: { log: RuntimeLog; folder: string }[] = [];

afterEach(() => {
  for (const { log, folder } of opened) {
    log.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  }
  opened = [];
});

/** The contact of an operator in the tests. The domain is the example domain of RFC 2606. */
const CONTACT = "mailto:operator@example.org";

/** This function opens an instance. The limit `"interval"` keeps the default limit of each fetch: the interval of the source. */
function open(secret: SecretLookup = store(SECRETS), config: AlertConfig = CONFIG, delay = 0, fetchLimit: number | "interval" = TEST_FETCH_LIMIT, more: Partial<InstanceOptions> = {}, start = T0) {
  // The entry reads the configuration so: a refused parse stops the start before the instance.
  const parsed = parseConfig(JSON.stringify(config), INSTANCE_CHANNELS, secret);
  if (parsed.tag === "err") throw new Error(parsed.error.join("\n"));
  const folder = mkdtempSync(join(tmpdir(), "alerts-instance-"));
  const log = openRuntimeLog(join(folder, "runtime.sqlite"));
  opened.push({ log, folder });
  const clock = fakeClock(start);
  // The fake clock starts at `start`. Thus its time is also the instant of the test.
  const wall: WallClock = { time: "wall", now: () => clock.now(), after: (ms, run) => clock.after(ms, run) };
  const net = network(delay);
  const server = pushoverServer();
  const instance: Instance = openInstance({ config: parsed.value, secret, log, clock, wall, transport: net.transport, pushover: server.fetch, run: "run-1", ...(fetchLimit === "interval" ? {} : { fetchLimit: () => fetchLimit }), ...more });
  return { instance, clock, net, server };
}

describe("the steps of finish in these tests", () => {
  it("throws when the work does not end in its steps, before the time limit of the test", async () => {
    const clock = fakeClock(T0);
    await expect(finish(clock, new Promise<never>(() => {}), 3)).rejects.toThrow("The work did not end in 3 steps of the fake clock.");
    expect(clock.now()).toBe(T0 + 3000);
  });

  it("gives the value of the work when it ends in its steps", async () => {
    const clock = fakeClock(T0);
    const work = new Promise<string>((resolve) => clock.after(2000, () => resolve("done")));
    await expect(finish(clock, work, 3)).resolves.toBe("done");
  });
});

describe("openInstance", () => {
  it("starts at the instant of the wall clock at the open, also after a slow build: the probe of the class (AL-307)", () => {
    // On 2026-12-03 a CI run wrote no snapshot at the end of the first period. The start was read after the build of the
    // sources, thus it had the time of the build in it. A pass that was shorter than the build found no write due.
    let reads = 0;
    const base = fakeClock(T0);
    // A slow build: the monotonic clock moves 1 minute at each of its first 20 reads.
    const slow: Clock = { now: () => base.now() + Math.min((reads += 1), 20) * 60_000, after: (ms, run) => base.after(ms, run) };
    const { instance } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { clock: slow });
    expect(reads).toBeGreaterThan(1);
    expect(instance.startedAt).toBe(T0);
  });

  it("sends a recorded NWS warning for a watched county to the person on Pushover", async () => {
    const { instance, clock, net, server } = await open();
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold"]);
    // A fetch that ran out of time names its cause here, before the checks of the send.
    expect(pass.view?.health.map((health) => [health.source, health.state])).toEqual([
      ["nws-api", "healthy"],
      ["ipaws", "healthy"],
      ["usgs", "healthy"],
      ["emsc", "healthy"],
      ["tsunami-ntwc", "healthy"],
      ["tsunami-ptwc", "healthy"],
      ["swpc", "healthy"],
      ["gfz", "healthy"],
      ["gfz-hp30", "healthy"],
      ["energy-charts", "healthy"],
      ["faa-nas-status", "healthy"],
      ["ndw", "healthy"],
      ["digitraffic-rail", "healthy"],
      ["cisa-kev", "healthy"],
      ["csaf-cisa-ics", "healthy"],
      ["csaf-siemens", "healthy"],
      ["csaf-abb", "healthy"],
      ["cisa-advisories-rss", "healthy"],
      ["cert-se-rss", "healthy"],
      ["cert-fr-cti-rss", "healthy"],
      ["ncsc-uk-rss", "healthy"],
      ["cert-ua-rss", "healthy"],
      ["jpcert-rss-en", "healthy"],
      ["osv-export-malicious", "healthy"],
      ["ossf-malicious-packages", "healthy"],
      ["ransomlook-api", "healthy"],
      ["ransomfeed-rss", "healthy"],
      ["california-ag-breach-list", "healthy"],
      ["washington-ag-breach-data", "healthy"],
      ["nasdaq-halts", "healthy"],
      ["fdic-failures", "healthy"],
      ["fed-rss", "healthy"],
      ["ecb-exchange-rates", "healthy"],
      ["cboe-vix", "healthy"],
      ["manifold", "healthy"],
    ]);
    expect(server.calls).toHaveLength(1);
    const [call] = server.calls;
    expect(call?.url).toBe("https://api.pushover.net/1/messages.json");
    expect(call?.fields).toMatchObject({ token: SECRETS["PUSHOVER_APP_TOKEN"], user: SECRETS["PUSHOVER_USER_KEY"] });
    expect(call?.fields["title"]).toContain("Flood Warning");
    // The body starts with the why line, with the label of the place from the configuration.
    expect(call?.fields["message"]).toMatch(/^Why: Place is in the area\n\n\S/);
    expect(pass.delivery?.sent).toHaveLength(1);
    // The source asks for the alerts of the state. The match to the county is local.
    expect(net.exchanges.map((exchange) => exchange.url)).toContain("https://api.weather.gov/alerts/active?area=TX");
  });

  it("gives the map of the last pass, also of a pass that starts outside the loop, with the level of the person", async () => {
    const { instance, clock } = await open();
    const before = instance.map();
    expect(before.format).toBe(MAP_FORMAT);
    expect(before.at).toBeNull();
    expect(before.view.incidents).toEqual([]);
    const pass = await finish(clock, instance.runtime.pass());
    const after = instance.map();
    expect(after.at).toBe(pass.at);
    expect(after.view.places.map((place) => place.id)).toEqual(CONFIG.places.map((place) => place.id));
    // The warning of the county reaches the person, thus the map shows a level above `none`.
    expect(after.view.incidents.length).toBeGreaterThan(0);
    expect(after.view.incidents.some((incident) => incident.level !== "none")).toBe(true);
  });

  it("names the last hold in the health, and no hold for a copy with none", () => {
    const lastHold = { token: "d1", from: T0 - 90_000, to: T0 - 30_000, expired: false };
    expect(open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { lastHold }).instance.health().lastHold).toEqual(lastHold);
    expect("lastHold" in open().instance.health()).toBe(false);
  });

  it("gives the address of the trace view in the health, and no address with no view", () => {
    const traceView = "http://127.0.0.1:9/trace/{traceId}";
    expect(open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { traceView }).instance.health().traceView).toBe(traceView);
    expect(open().instance.health().traceView).toBeUndefined();
  });

  it("gives the health of the last pass with the redacted message of each failure, and the quotas at the time of the read", async () => {
    const { instance, clock } = await open();
    const before = instance.health();
    expect(before.format).toBe(HEALTH_FORMAT);
    expect(before.at).toBeNull();
    expect(before.sources).toEqual([]);
    const pass = await finish(clock, instance.runtime.pass());
    const after = instance.health();
    expect(after.at).toBe(pass.at);
    expect(after.sources.map((entry) => [entry.source, entry.state])).toEqual(pass.view.health.map((entry) => [entry.source, entry.state]));
    expect(after.lateness).toEqual(pass.view.lateness);
    expect(after.coverage).toEqual(pass.view.coverage);
    // Each danger to life has a row at the place, also a danger that no source of the instance claims.
    expect(DANGER_TO_LIFE_CODES.filter((kind) => !after.coverage.some((entry) => entry.kind === kind))).toEqual([]);
    expect(after.quotas.map((entry) => entry.quota)).toEqual(instance.quotas());
    // An instance with no other copy has no watch of a copy.
    expect(after.copies).toEqual([]);
    // Each message of a failure is the redacted message of the pass (AL-182). This instance gives no values of secrets.env.
    const raw = new Map(pass.view.health.map((entry) => [entry.source, entry.lastFailure?.failure.message]));
    for (const entry of after.sources) {
      const message = raw.get(entry.source);
      expect(entry.lastFailure?.message).toBe(message === undefined ? undefined : failureMessage(message));
    }
    const text = JSON.stringify(after);
    expect(healthPayloadSchema.safeParse(JSON.parse(text)).success).toBe(true);
  });

  it("gives the gate of the month to the Pushover channel: a send counts, and the reserve stops a send below life-safety", async () => {
    const gate = quotaGate(PUSHOVER_QUOTA, { key: "pushover:app", now: () => T0 });
    const counted = await open(undefined, undefined, undefined, undefined, { pushoverQuota: gate });
    await finish(counted.clock, counted.instance.runtime.pass());
    expect(counted.server.calls).toHaveLength(1);
    const priority = counted.server.calls[0]?.fields["priority"];
    expect(priority).not.toBe("2");
    expect(gate.state().used).toBe(1);

    const full = quotaGate(PUSHOVER_QUOTA, { key: "pushover:app", now: () => T0 });
    full.note({ remaining: 1_000 });
    const held = await open(undefined, undefined, undefined, undefined, { pushoverQuota: full });
    const pass = await finish(held.clock, held.instance.runtime.pass());
    expect(held.server.calls).toEqual([]);
    expect(pass.delivery?.failures.map((failure) => failure.kind)).toEqual(["reserved"]);
  });

  it("sends the line of the entry into the reserve from the reserve, one time, and holds the other messages", async () => {
    const gate = quotaGate(PUSHOVER_QUOTA, { key: "pushover:app", now: () => T0 });
    gate.note({ remaining: 1_000 });
    const notices = quotaGate(PUSHOVER_RESERVE_NOTICES, { key: "pushover:reserve-notices", now: () => T0 });
    // With no hold time for a quota line, the low quota is a message too. By the default rule, it waits in the digest.
    const watching: AlertConfig = { ...CONFIG, systemHolds: [{ kinds: ["system.quota"], hold: 0 }], people: CONFIG.people.map((entry) => ({ ...entry, watch: { ...entry.watch, subjects: [{ system: "alerts.channel" }] } })) };
    const { clock, instance, server } = await open(undefined, watching, undefined, undefined, { pushoverQuota: gate, pushoverReserveNotices: notices });
    // The two quota lines have one level and one time, thus the throttle keeps the one with the smaller id. An id is a hash
    // that holds the time of the line. This start time gives the line of the reserve the smaller id.
    await clock.advance(1000);
    const pass = await finish(clock, instance.runtime.pass());
    // The gaps of the kinds of danger to life that no source claims are one line in its hold time, and it sends no message.
    expect(pass.view.step.reports.map((report) => report.kind.code).filter((code) => !code.startsWith("system.coverage"))).toEqual(["system.quota.low", "system.quota.reserve"]);
    expect(server.calls.map((call) => call.fields["title"])).toEqual([expect.stringContaining("sends only life-safety messages")]);
    // Pushover takes 2 calls at a time, thus the third message waits for the next pass. The reserve holds it there.
    expect(pass.delivery?.failures.map((failure) => failure.kind)).toEqual(["reserved"]);
    await clock.advance(1000);
    const next = await finish(clock, instance.runtime.pass());
    // In the next pass, the throttle (AL-72 part 4) stops the waiting quota line before the reserve. The line of the entry into
    // the reserve went in the window, and the two lines are in the stream of the system lines.
    expect(next.delivery?.failures ?? []).toEqual([]);
    expect(instance.runtime.state().suppressions.map((one) => [one.level, one.reason, one.over])).toEqual([["notice", "same-level", "notice"]]);
    expect(server.calls).toHaveLength(1);
    expect(notices.state().used).toBe(1);
  });

  it("lets the polygon of the warning decide for a place in the county but out of the polygon", async () => {
    // A public point in McMullen County TX, 8.9 km north of the polygon. The buffer of the place is 5 km. The NWS API copy
    // and the IPAWS copy each give the polygon and the county code in one area block, so the polygon decides.
    const outside = { ...CONFIG.places[0]!, at: [LONGITUDE, 28.46] as const };
    const { instance, clock, server } = open(store(SECRETS), { ...CONFIG, places: [outside] });
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold"]);
    expect(server.calls).toHaveLength(0);
    // The USGS and EMSC give earthquake incidents too, the tsunami centers give expired statements, the SWPC gives
    // space weather, and the CERT feeds give advisories. The order of the incidents is the order of their anchors.
    const incident = pass.view.incidents.find((one) => !["geo.earthquake", "geo.tsunami", ...SWPC_KINDS, ...KEV_KINDS, ...CERT_PROVIDERS.flatMap((provider) => provider.kinds)].includes(one.kind.code));
    expect(incident?.areas.some((area) => area.type === "polygon")).toBe(true);
    expect(matchPlaces(incident!, [outside])).toEqual([]);
    // With a buffer of 10 km, the polygon is in the buffer of the place, and the distance decides the match.
    const [near] = matchPlaces(incident!, [{ ...outside, bufferKm: 10 }]);
    expect(near?.codes).toEqual([]);
    expect(near?.distanceKm).toBeGreaterThan(8);
    expect(near?.distanceKm).toBeLessThan(10);
  });

  it("sends the warning when each exchange takes real time, as on a busy runner", async () => {
    // This test keeps the default limit, the interval. Before the fix of `finish`, a delay of 5 ms moved the fake clock past it.
    const { instance, clock, server } = open(store(SECRETS), CONFIG, 15, "interval");
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.view?.health.map((health) => [health.source, health.state])).toEqual([
      ["nws-api", "healthy"],
      ["ipaws", "healthy"],
      ["usgs", "healthy"],
      ["emsc", "healthy"],
      ["tsunami-ntwc", "healthy"],
      ["tsunami-ptwc", "healthy"],
      ["swpc", "healthy"],
      ["gfz", "healthy"],
      ["gfz-hp30", "healthy"],
      ["energy-charts", "healthy"],
      ["faa-nas-status", "healthy"],
      ["ndw", "healthy"],
      ["digitraffic-rail", "healthy"],
      ["cisa-kev", "healthy"],
      ["csaf-cisa-ics", "healthy"],
      ["csaf-siemens", "healthy"],
      ["csaf-abb", "healthy"],
      ["cisa-advisories-rss", "healthy"],
      ["cert-se-rss", "healthy"],
      ["cert-fr-cti-rss", "healthy"],
      ["ncsc-uk-rss", "healthy"],
      ["cert-ua-rss", "healthy"],
      ["jpcert-rss-en", "healthy"],
      ["osv-export-malicious", "healthy"],
      ["ossf-malicious-packages", "healthy"],
      ["ransomlook-api", "healthy"],
      ["ransomfeed-rss", "healthy"],
      ["california-ag-breach-list", "healthy"],
      ["washington-ag-breach-data", "healthy"],
      ["nasdaq-halts", "healthy"],
      ["fdic-failures", "healthy"],
      ["fed-rss", "healthy"],
      ["ecb-exchange-rates", "healthy"],
      ["cboe-vix", "healthy"],
      ["manifold", "healthy"],
    ]);
    expect(server.calls.map((call) => call.fields["title"])).toEqual([expect.stringContaining("Flood Warning")]);
  });

  it("stops each fetch at the limit of the options", async () => {
    const { instance, clock } = open(store(SECRETS), CONFIG, Infinity, 5000);
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.view?.health.map((health) => [health.source, health.lastFailure?.failure.message])).toEqual([
      ["nws-api", "The fetch took longer than 5000 ms."],
      ["ipaws", "The fetch took longer than 5000 ms."],
      ["usgs", "The fetch took longer than 5000 ms."],
      ["emsc", "The fetch took longer than 5000 ms."],
      ["tsunami-ntwc", "The fetch took longer than 5000 ms."],
      ["tsunami-ptwc", "The fetch took longer than 5000 ms."],
      ["swpc", "The fetch took longer than 5000 ms."],
      ["gfz", "The fetch took longer than 5000 ms."],
      ["gfz-hp30", "The fetch took longer than 5000 ms."],
      ["energy-charts", "The fetch took longer than 5000 ms."],
      ["faa-nas-status", "The fetch took longer than 5000 ms."],
      ["ndw", "The fetch took longer than 5000 ms."],
      ["digitraffic-rail", "The fetch took longer than 5000 ms."],
      ["cisa-kev", "The fetch took longer than 5000 ms."],
      ["csaf-cisa-ics", "The fetch took longer than 5000 ms."],
      ["csaf-siemens", "The fetch took longer than 5000 ms."],
      ["csaf-abb", "The fetch took longer than 5000 ms."],
      ["cisa-advisories-rss", "The fetch took longer than 5000 ms."],
      ["cert-se-rss", "The fetch took longer than 5000 ms."],
      ["cert-fr-cti-rss", "The fetch took longer than 5000 ms."],
      ["ncsc-uk-rss", "The fetch took longer than 5000 ms."],
      ["cert-ua-rss", "The fetch took longer than 5000 ms."],
      ["jpcert-rss-en", "The fetch took longer than 5000 ms."],
      ["osv-export-malicious", "The fetch took longer than 5000 ms."],
      ["ossf-malicious-packages", "The fetch took longer than 5000 ms."],
      ["ransomlook-api", "The fetch took longer than 5000 ms."],
      ["ransomfeed-rss", "The fetch took longer than 5000 ms."],
      ["california-ag-breach-list", "The fetch took longer than 5000 ms."],
      ["washington-ag-breach-data", "The fetch took longer than 5000 ms."],
      ["nasdaq-halts", "The fetch took longer than 5000 ms."],
      ["fdic-failures", "The fetch took longer than 5000 ms."],
      ["fed-rss", "The fetch took longer than 5000 ms."],
      ["ecb-exchange-rates", "The fetch took longer than 5000 ms."],
      ["cboe-vix", "The fetch took longer than 5000 ms."],
      ["manifold", "The fetch took longer than 5000 ms."],
    ]);
  });

  it("keeps the counts of the airport status of the FAA for the state of the place and the country (AL-163)", async () => {
    const folder = mkdtempSync(join(tmpdir(), "alerts-faa-"));
    const readings = openReadingStore(join(folder, READINGS_FILE));
    try {
      const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { readings });
      await finish(clock, instance.runtime.pass());
      // The place of the tests is in the state TX. The fake status has one delay, at IAH in Texas, and no program.
      const refs = readings.refs().filter((ref) => ref.source === FAA_DESCRIPTOR.id);
      const values = refs.map((ref) => [ref.measure, ref.series, readings.series(ref, 0).map((reading) => [reading.value, reading.at])]);
      expect(values).toEqual([
        [AIRPORTS_DELAYED_MEASURE, "TX", [[1, T0]]],
        [AIRPORTS_DELAYED_MEASURE, "US", [[1, T0]]],
        [AIRPORTS_HELD_MEASURE, "TX", [[0, T0]]],
        [AIRPORTS_HELD_MEASURE, "US", [[0, T0]]],
      ]);
    } finally {
      readings.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("keeps the grid frequency of Energy-Charts in the store of the readings, and gives the breadth of the signals", async () => {
    const folder = mkdtempSync(join(tmpdir(), "alerts-readings-"));
    const readings = openReadingStore(join(folder, READINGS_FILE));
    try {
      const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { readings });
      const pass = await finish(clock, instance.runtime.pass());
      const refs = readings.refs().filter((ref) => ref.source === ENERGY_CHARTS_SOURCE);
      expect(refs.map((ref) => ref.measure)).toEqual(ENERGY_CHARTS_MEASURES.map((measure) => measure.id).sort());
      // The fake network gives 50 Hz for each second, thus the lowest and the highest value of each whole minute are 50 Hz.
      for (const ref of refs) expect(readings.series(ref, 0).map((reading) => reading.value)).toEqual(Array.from({ length: WINDOW_MINUTES }, () => 50));
      expect(pass.breadth).toBeDefined();
    } finally {
      readings.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("gives an incident with no area for the live entry of the KEV catalog, and no call to a person with no work", async () => {
    const { instance, clock, server } = open();
    const pass = await finish(clock, instance.runtime.pass());
    const flaws = pass.view.incidents.filter((incident) => KEV_KINDS.includes(incident.kind.code));
    expect(flaws.map((incident) => [incident.areas, incident.about.map((subject) => subject.system)])).toEqual([[[], ["cve"]]]);
    expect(flaws[0]?.expires).toBe(Date.parse(new Date(T0 + 15 * 86_400_000).toISOString().slice(0, 10)));
    expect(server.calls.map((call) => call.fields["title"])).toEqual([expect.stringContaining("Flood Warning")]);
  });

  it("reads a source for each topic of the work software, and the routing topic needs the token of Cloudflare Radar", async () => {
    const software: AlertConfig = { ...CONFIG, people: CONFIG.people.map((entry) => ({ ...entry, defaults: { works: ["software"] } })) };
    const known = [...INSTANCE_SOURCES, ...STATUS_PAGES.map(statusPageDescriptor), HIJACKS_DESCRIPTOR, LEAKS_DESCRIPTOR, DNS_DESCRIPTOR];
    const under = (kind: string, topic: string) => kind === topic || kind.startsWith(`${topic}.`);
    const missing = async (secrets: Parameters<typeof store>[0]) => {
      const { instance, clock } = open(store(secrets), software);
      const read = new Set((await finish(clock, instance.runtime.pass())).fetched);
      const kinds = known.filter(({ id }) => read.has(id)).flatMap((descriptor) => descriptor.kinds);
      return WORK_DEFAULTS["software"]!.topics.filter((topic) => !kinds.some((kind) => under(kind, topic)));
    };
    expect(await missing({ ...SECRETS, [CLOUDFLARE_RADAR_KEY]: "fake-radar-token" })).toEqual([]);
    expect(await missing(SECRETS)).toEqual(["infra.internet.bgp"]);
  });

  it("measures the weight of a topic of the work from the answers of the log at the next start, and sends the same alerts", async () => {
    const software: AlertConfig = { ...CONFIG, people: CONFIG.people.map((entry) => ({ ...entry, defaults: { works: ["software"] } })) };
    const log = openRuntimeLog(":memory:");
    const first = open(store(SECRETS), software, 0, TEST_FETCH_LIMIT, { log });
    const pass = await finish(first.clock, first.instance.runtime.pass());
    const person = CONFIG.people[0]!.watch.person;
    // The exploited flaw has no area. It reaches the phone of the person only through the topic of the work.
    const flaw = pass.view.incidents.find(({ kind }) => KEV_KINDS.includes(kind.code))!;
    // The id of a report of the catalog has the time of its fetch. Thus the two copies compare by the kind of each alert.
    const routes = (view: typeof pass.view, instance: Instance) => instance.runtime.state().merge.deliveries.map(({ incident, level, person: to, channel }) => [view.incidents.find(({ reports }) => reports.includes(incident))?.kind.code, level, to, channel].join(" ")).sort();
    expect(routes(pass.view, first.instance)).toContain(`${flaw.kind.code} notice ${person} pushover`);
    expect(first.instance.runtime.answerTouch({ person, incident: flaw.anchor, touched: false })).toBe("counted");
    const row = (instance: Instance) => instance.interests().people[0]!.rows.filter(({ edge }) => edge.from === "topic:cyber.vulnerability.exploited").map(({ edge, replacedBy }) => [edge.origin, edge.source, replacedBy !== undefined]);
    expect(row(first.instance)).toEqual([["work", "work:software", false]]);

    // The log of the second copy holds only the answer. Thus each route of its pass comes from the measured weight.
    const fresh = openRuntimeLog(":memory:");
    fresh.appendAll([...log.read(["touched"])].map((event) => ({ ...event, time: T0 - 1000 })), () => {});
    const second = open(store(SECRETS), software, 0, TEST_FETCH_LIMIT, { log: fresh });
    expect(row(second.instance)).toEqual([["measured", "answers:0/1", false], ["work", "work:software", true]]);
    const again = await finish(second.clock, second.instance.runtime.pass());
    expect(routes(again.view, second.instance)).toEqual(routes(pass.view, first.instance));
    log.close();
    fresh.close();
  });

  it("reads the status pages and the feeds of Google Cloud, Firebase, AWS and Azure that a person with the work software can get, with the services, the endpoints and the regions as subjects", async () => {
    const software: AlertConfig = { ...CONFIG, people: CONFIG.people.map((entry) => ({ ...entry, defaults: { works: ["software"] } })) };
    const { instance, clock, net } = open(store(SECRETS), software);
    const pass = await finish(clock, instance.runtime.pass());
    const pages = STATUS_PAGES.filter((page) => ["infra.saas.outage", "infra.cloud.outage", "infra.internet.dns-cdn"].includes(page.kind));
    expect(pages.length).toBeGreaterThan(20);
    expect(pass.fetched).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold", "gcp-status", "firebase-status", "aws-health", "azure-status", ...pages.map((page) => page.id)]);
    for (const source of ["gcp-status", "firebase-status", "aws-health", "azure-status"]) expect(pass.view.health.find((health) => health.source === source)?.state, source).toBe("healthy");
    expect(pass.view.health.filter((health) => health.source.startsWith("statuspage-")).map((health) => [health.source, health.state])).toEqual(pages.map((page) => [page.id, "healthy"]));
    const asked = new Set(net.exchanges.map((exchange) => new URL(exchange.url)).filter((url) => STATUS_HOSTS.has(url.hostname)).map((url) => url.origin + url.pathname));
    expect(asked).toEqual(new Set(pages.map((page) => `${page.base}${pagePath(page)}`)));
    expect(asked).toContain("https://status.pushover.net/rss");
    const outages = pass.view.incidents.filter((incident) => incident.kind.code === "infra.saas.outage").sort((a, b) => a.about[0]!.id.localeCompare(b.about[0]!.id));
    // The merge gives the subjects of an incident in the order of their canonical text.
    expect(outages.map((incident) => [incident.areas, incident.about])).toEqual([
      [
        [],
        [
          { system: "domain", id: "api.pushover.net", label: "Pushover: Outbound Message Queue" },
          { system: "domain", id: "pushover.net", label: "Pushover" },
        ],
      ],
      [[], [{ system: "domain", id: "github.com", label: "GitHub" }]],
    ]);
    const clouds = pass.view.incidents.filter((incident) => incident.kind.code === "infra.cloud.outage").sort((a, b) => a.about[0]!.id.localeCompare(b.about[0]!.id));
    expect(clouds.map((incident) => [incident.areas, incident.about])).toEqual([
      [
        [],
        [
          { system: "domain", id: "aws.amazon.com", label: "Amazon Web Services" },
          { system: "provider-region", id: "aws/eu-west-1" },
        ],
      ],
      [
        [],
        [
          { system: "domain", id: "azure.microsoft.com", label: "Microsoft Azure" },
          { system: "provider-region", id: "azure/westeurope", label: "West Europe" },
        ],
      ],
      [
        [],
        [
          { system: "domain", id: "cloud.google.com", label: "Google Cloud" },
          { system: "provider-region", id: "gcp/asia-south2", label: "Delhi (asia-south2)" },
        ],
      ],
      [
        [],
        [
          { system: "domain", id: "fcm.googleapis.com", label: "Firebase: Cloud Messaging" },
          { system: "domain", id: "firebase.google.com", label: "Firebase" },
        ],
      ],
    ]);
  });

  it("reads only the feed of Firebase and the page of Pushover for a person who names only the endpoint of its push messages", async () => {
    const push: AlertConfig = { ...CONFIG, people: CONFIG.people.map((entry) => ({ ...entry, defaults: { services: ["domain:fcm.googleapis.com"] } })) };
    const { instance, clock } = open(store(SECRETS), push);
    const pass = await finish(clock, instance.runtime.pass());
    // The layer delivery adds the API of Pushover, because the person has a contact on Pushover.
    expect(pass.fetched).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold", "firebase-status", "statuspage-pushover"]);
    const clouds = pass.view.incidents.filter((incident) => incident.kind.code === "infra.cloud.outage");
    // The merge gives the subjects of an incident in the order of their canonical text.
    expect(clouds.map((incident) => incident.about.map((subject) => subject.id))).toEqual([["fcm.googleapis.com", "firebase.google.com"]]);
  });

  it("reads the page of Pushover for a person with a contact on Pushover by the layer delivery, and names its API in an outage of its queue", async () => {
    const delivery: AlertConfig = { ...CONFIG, people: CONFIG.people.map((entry) => ({ ...entry, defaults: {} })) };
    const { instance, clock, net } = open(store(SECRETS), delivery);
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold", "statuspage-pushover"]);
    expect(net.exchanges.map((exchange) => exchange.url).filter((url) => STATUS_HOSTS.has(new URL(url).hostname))).toEqual(["https://status.pushover.net/rss"]);
    expect(pass.view.health.find((health) => health.source === "statuspage-pushover")?.state).toBe("healthy");
    const outages = pass.view.incidents.filter((incident) => incident.kind.code === "infra.saas.outage");
    expect(outages.map((incident) => [incident.severity, incident.about.map((subject) => subject.id)])).toEqual([["severe", ["api.pushover.net", "pushover.net"]]]);
  });

  it("reads no page of a channel for a person who turns off the layer delivery", async () => {
    const quiet: AlertConfig = { ...CONFIG, people: CONFIG.people.map((entry) => ({ ...entry, defaults: { delivery: false } })) };
    const { instance, clock } = open(store(SECRETS), quiet);
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched.filter((source) => source.startsWith("statuspage-"))).toEqual([]);
  });

  it("reads no status page and no feed of a cloud provider for persons with no work, no service and no subject watch", async () => {
    const { instance, clock, net } = open();
    await finish(clock, instance.runtime.pass());
    expect(net.exchanges.filter((exchange) => STATUS_HOSTS.has(new URL(exchange.url).hostname) || ["status.cloud.google.com", "status.firebase.google.com", "status.aws.amazon.com", "rssfeed.azure.status.microsoft"].includes(new URL(exchange.url).hostname))).toEqual([]);
    expect(instance.runtime.config.sources.some((source) => source.id.startsWith("statuspage-") || ["gcp-status", "firebase-status", "aws-health", "azure-status"].includes(source.id))).toBe(false);
  });

  it("reads BoM only when the secrets have its key, and the key goes only into the body of each POST to BoM", async () => {
    const key = "bom-test-key-5d1f";
    const { instance, clock, net } = open(store({ ...SECRETS, [BOM_SWS_KEY]: key }));
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "bom-sws", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold"]);
    expect(instance.runtime.config.sources.map((source) => source.id)).toContain(BOM_SWS_DESCRIPTOR.id);
    expect(pass.view.health.find((health) => health.source === BOM_SWS_DESCRIPTOR.id)?.state).toBe("healthy");
    const bom = net.exchanges.filter((exchange) => new URL(exchange.url).hostname === "sws-data.sws.bom.gov.au");
    expect(bom.map((exchange) => [exchange.method, new URL(exchange.url).pathname])).toEqual([
      ["POST", "/api/v1/get-mag-alert"],
      ["POST", "/api/v1/get-mag-warning"],
      ["POST", "/api/v1/get-k-index"],
    ]);
    for (const exchange of bom) expect((JSON.parse(exchange.body ?? "{}") as { api_key?: unknown }).api_key).toBe(key);
    for (const exchange of net.exchanges.filter((exchange) => !bom.includes(exchange))) expect(JSON.stringify(exchange)).not.toContain(key);
    // The files of the runtime log hold no key: no observation, no failure and no record.
    const folder = opened.at(-1)!.folder;
    for (const name of readdirSync(folder)) expect(readFileSync(join(folder, name)).includes(key), name).toBe(false);
  });

  it("reads EIA-930 only when the secrets have its key, keeps its readings, and the key goes only into the query of each URL to EIA", async () => {
    const key = "eia-test-key-3b9a";
    const folder = mkdtempSync(join(tmpdir(), "alerts-readings-"));
    const readings = openReadingStore(join(folder, READINGS_FILE));
    try {
      const { instance, clock, net } = open(store({ ...SECRETS, [EIA_KEY]: key }), CONFIG, 0, TEST_FETCH_LIMIT, { readings });
      const pass = await finish(clock, instance.runtime.pass());
      expect(pass.fetched).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", EIA_930_DESCRIPTOR.id, FUEL_PROVIDER.descriptor.id, "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold"]);
      expect(pass.view.health.find((health) => health.source === EIA_930_DESCRIPTOR.id)?.state).toBe("healthy");
      // The first fetch of EIA-930 reads the past hours and one day of history. The fetch of the fuel prices is two requests.
      const eia = net.exchanges.filter((exchange) => new URL(exchange.url).hostname === "api.eia.gov");
      expect(eia).toHaveLength(4);
      for (const exchange of eia) expect(new URL(exchange.url).searchParams.get("api_key")).toBe(key);
      for (const exchange of eia) expect(JSON.stringify(exchange.headers)).not.toContain(key);
      for (const exchange of net.exchanges.filter((exchange) => !eia.includes(exchange))) expect(JSON.stringify(exchange)).not.toContain(key);
      // The store keeps the hours of PJM, with the forecast as the expected value. The sum US48 gives no reading.
      const refs = readings.refs().filter((ref) => ref.source === EIA_930_DESCRIPTOR.id);
      expect(refs.map((ref) => ref.series)).toEqual(["PJM"]);
      const series = readings.series(refs[0]!, 0);
      expect(series.length).toBeGreaterThan(24);
      for (const reading of series) expect(reading.value - (reading.expected ?? 0)).toBe(1000);
      // The files of the runtime log and of the readings hold no key.
      for (const where of [opened.at(-1)!.folder, folder]) for (const name of readdirSync(where)) expect(readFileSync(join(where, name)).includes(key), name).toBe(false);
    } finally {
      readings.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  /** The ids of the sources of Radar, in the order of the fetches. */
  const RADAR_IDS = [RADAR_OUTAGES, RADAR_ANOMALIES, HIJACKS_DESCRIPTOR, LEAKS_DESCRIPTOR, ATTACKS_L7_DESCRIPTOR, ATTACKS_L3_DESCRIPTOR, DNS_DESCRIPTOR].map((descriptor) => descriptor.id);

  it("reads Cloudflare Radar only when the secrets have its token, and the token goes only into the header authorization", async () => {
    const token = "radar-test-token-7c2e";
    const { instance, clock, net } = open(store({ ...SECRETS, [CLOUDFLARE_RADAR_KEY]: token }));
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold", ...RADAR_IDS]);
    for (const id of RADAR_IDS) expect(pass.view.health.find((health) => health.source === id)?.state, id).toBe("healthy");
    const radar = net.exchanges.filter((exchange) => new URL(exchange.url).hostname === "api.cloudflare.com");
    expect(radar.map((exchange) => new URL(exchange.url).pathname)).toEqual(["annotations/outages", "traffic_anomalies", "bgp/hijacks/events", "bgp/leaks/events", "attacks/layer7/timeseries", "attacks/layer3/timeseries", "dns/timeseries_groups/RESPONSE_CODE"].map((path) => `/client/v4/radar/${path}`));
    for (const exchange of radar) expect(exchange.headers["authorization"]).toBe(`Bearer ${token}`);
    for (const exchange of radar) expect(exchange.url).not.toContain(token);
    for (const exchange of net.exchanges.filter((exchange) => !radar.includes(exchange))) expect(JSON.stringify(exchange)).not.toContain(token);
    // The files of the runtime log hold no token: no observation, no failure and no record.
    const folder = opened.at(-1)!.folder;
    for (const name of readdirSync(folder)) expect(readFileSync(join(folder, name)).includes(token), name).toBe(false);
  });

  describe("the news reader of a copy", () => {
    const NEWS_COPY = (news: NonNullable<CopySettings["news"]>): CopySettings => ({ ...ONLY_COPY, news });
    const model = () => {
      const calls: AskRequest[] = [];
      const ask: Ask = async (request) => {
        calls.push(request);
        return { answer: { kind: "met.flood.flash", place: "a river valley town", probability: 0.9, reason: "roads closed by water" }, usage: { inputTokens: 1000, outputTokens: 100 } };
      };
      return { ask, calls };
    };
    const newsHosts = (net: ReturnType<typeof network>): string[] => net.exchanges.map((exchange) => new URL(exchange.url).hostname).filter((host) => host === "api.gdeltproject.org" || host === "nominatim.openstreetmap.org");

    it("is no source of a copy with no field news", async () => {
      const { instance, clock, net } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { newsAsk: model().ask, spendStore: memoryQuotaStore() });
      const pass = await finish(clock, instance.runtime.pass());
      expect(pass.fetched).not.toContain(NEWS_DESCRIPTOR.id);
      expect(newsHosts(net)).toEqual([]);
    });

    it("reads the news with the free rules and no model when the field has no cap", async () => {
      const { ask, calls } = model();
      const { instance, clock, net } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { copy: NEWS_COPY({}), newsAsk: ask, spendStore: memoryQuotaStore() });
      const pass = await finish(clock, instance.runtime.pass());
      expect(pass.fetched).toContain(NEWS_DESCRIPTOR.id);
      expect(newsHosts(net)).toEqual(["api.gdeltproject.org"]);
      expect(calls).toEqual([]);
      expect(pass.view.health.find((health) => health.source === NEWS_DESCRIPTOR.id)?.state).toBe("healthy");
    });

    it("reads the news with the ladder under the cap, asks the geocoder one time, and counts the spend in the store", async () => {
      const { ask, calls } = model();
      const spendStore = memoryQuotaStore();
      const { instance, clock, net } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { copy: NEWS_COPY({ cap: 25, geocode: true }), newsAsk: ask, spendStore });
      const pass = await finish(clock, instance.runtime.pass());
      expect(pass.fetched).toContain(NEWS_DESCRIPTOR.id);
      expect(calls.map((call) => call.model)).toEqual(["claude-haiku-5-5"]);
      expect(newsHosts(net)).toEqual(["api.gdeltproject.org", "nominatim.openstreetmap.org"]);
      // 1000 input tokens at 0.10 and 100 output tokens at 0.50 for each million: 150 millionths of a dollar.
      const spend = quotaSpendStore(quotaGate(newsSpendQuota(25), { key: NEWS_SPEND_KEY, store: spendStore, now: () => clock.now() }));
      expect(spend.total(clock.now())).toBeCloseTo(0.00015, 9);
      const report = instance.runtime.state().merge.reports.find((one) => one.source === NEWS_DESCRIPTOR.id);
      expect(report?.kind.code).toBe("met.flood.flash");
    });

    it("does not start with a cap and no language model, or with a geocoder and no cap", () => {
      const message = messageOf(() => open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { copy: NEWS_COPY({ cap: 25 }), spendStore: memoryQuotaStore() }));
      expect(message).toContain("The file copy.json: the field news has a cap, and this runtime has no language model.");
      expect(copyNewsProblems(NEWS_COPY({ cap: 25 }), true)).toEqual([]);
      // The check of the files knows the port from the keys: a cap with the two ids passes, and a rule with no organization stops the start.
      const check = (keys: Readonly<Record<string, string>>, copy: CopySettings): readonly string[] => {
        const secret = store({ ...SECRETS, ...keys });
        const parsed = parseConfig(JSON.stringify(CONFIG), INSTANCE_CHANNELS, secret);
        if (parsed.tag === "err") throw new Error(parsed.error.join("\n"));
        return instanceCheck(copy).problems(parsed.value, secret);
      };
      const rule = { [NEWS_MODEL_KEYS.federationRuleId]: "rule-1", [NEWS_MODEL_KEYS.organizationId]: "org-1" };
      expect(check({}, NEWS_COPY({ cap: 25 }))).toEqual([expect.stringContaining("this runtime has no language model")]);
      expect(check(rule, NEWS_COPY({ cap: 25 }))).toEqual([]);
      const half = { [NEWS_MODEL_KEYS.federationRuleId]: "rule-1" };
      expect(check(half, NEWS_COPY({ cap: 25 }))).toEqual([expect.stringContaining("no value for ANTHROPIC_ORGANIZATION_ID")]);
      // A copy with no cap asks no model. Thus a bad rule does not stop it.
      expect(check(half, NEWS_COPY({}))).toEqual([]);
      expect(copyNewsProblems(NEWS_COPY({ geocode: true }), true)).toEqual([expect.stringContaining("the geocoder and no cap")]);
      expect(copyNewsProblems(ONLY_COPY, false)).toEqual([]);
      expect(() => newsFactory({ copy: NEWS_COPY({ cap: 25 }), newsAsk: model().ask }, () => T0)).toThrow("no store for its count");
    });
  });

  describe("the reader of the edits of Wikipedia of a copy", () => {
    const stream = () => {
      const opened: string[] = [];
      const streamOpen: NonNullable<InstanceOptions["streamOpen"]> = async (url) => {
        opened.push(url);
        const text = [T0 - 60_000, T0].map((at, index) => `id: ${String(index)}\ndata: ${JSON.stringify({ meta: { dt: new Date(at).toISOString() }, type: "edit", namespace: 0, bot: false, title: "A", user: "a", wiki: "enwiki", server_name: "en.wikipedia.org" })}\n\n`);
        return new Response(text.join(""), { headers: { "content-type": "text/event-stream" } });
      };
      return { opened, streamOpen };
    };

    it("opens no stream on a copy with no field attention", async () => {
      const { opened, streamOpen } = stream();
      const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { streamOpen });
      const pass = await finish(clock, instance.runtime.pass());
      expect(pass.fetched).not.toContain(WIKIMEDIA_DESCRIPTOR.id);
      expect(opened).toEqual([]);
    });

    it("reads the stream on the copy with the field, and the source is healthy", async () => {
      const { opened, streamOpen } = stream();
      const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { streamOpen, copy: { ...ONLY_COPY, attention: { megabytesPerDay: 5000 } } });
      const pass = await finish(clock, instance.runtime.pass());
      expect(pass.fetched).toContain(WIKIMEDIA_DESCRIPTOR.id);
      expect(opened).toEqual([expect.stringContaining("https://stream.wikimedia.org/v2/stream/recentchange?since=")]);
      expect(pass.view.health.find((health) => health.source === WIKIMEDIA_DESCRIPTOR.id)?.state).toBe("healthy");
    });
  });

  it("keeps the times of the loop with each status page: each page has a longer interval than the shortest of the list", () => {
    const shortest = Math.min(...INSTANCE_SOURCES.map((source) => source.interval));
    for (const descriptor of [GCP_DESCRIPTOR, FIREBASE_DESCRIPTOR, AWS_DESCRIPTOR, AZURE_DESCRIPTOR, BOM_SWS_DESCRIPTOR, EIA_930_DESCRIPTOR, RADAR_OUTAGES, RADAR_ANOMALIES, HIJACKS_DESCRIPTOR]) {
      expect(descriptor.interval, descriptor.id).toBeGreaterThanOrEqual(shortest);
      expect(INSTANCE_FETCH_LIMIT(descriptor), descriptor.id).toBe(shortest);
    }
    for (const page of STATUS_PAGES) {
      expect(statusPageDescriptor(page).interval, page.id).toBeGreaterThanOrEqual(shortest);
      expect(INSTANCE_FETCH_LIMIT(statusPageDescriptor(page)), page.id).toBe(shortest);
    }
  });

  it("gives no contact in the User-Agent without a contact in the configuration, and no request holds a position or an account", async () => {
    const { instance, clock, net } = await open();
    await finish(clock, instance.runtime.pass());
    const hosts = new Set(net.exchanges.map((exchange) => new URL(exchange.url).hostname));
    expect(hosts).toEqual(new Set(["api.weather.gov", "apps.fema.gov", "earthquake.usgs.gov", "www.seismicportal.eu", "www.tsunami.gov", "services.swpc.noaa.gov", "kp.gfz.de", "api.energy-charts.info", "nasstatus.faa.gov", "opendata.ndw.nu", "rata.digitraffic.fi", "www.cisa.gov", "raw.githubusercontent.com", "cert-portal.siemens.com", "psirt.abb.com", "www.cert.se", "cert.cyber.gouv.fr", "www.ncsc.gov.uk", "cert.gov.ua", "www.jpcert.or.jp", "osv-vulnerabilities.storage.googleapis.com", "api.github.com", "www.ransomlook.io", "feeds.ransomfeed.it", "oag.ca.gov", "data.wa.gov", "www.nasdaqtrader.com", "api.fdic.gov", "www.federalreserve.gov", "api.frankfurter.dev", "cdn-api.cboe.com", "api.manifold.markets"]));
    for (const exchange of net.exchanges) {
      expect(exchange.headers["user-agent"]).toBe(USER_AGENT_NAME);
      const text = JSON.stringify(exchange);
      expect(text).not.toContain(String(LONGITUDE));
      expect(text).not.toContain(String(LATITUDE));
      // The old default contact was a page on github.com. The OSV source reads the GitHub API, so only the headers are checked.
      expect(JSON.stringify(exchange.headers)).not.toContain("github.com");
    }
  });

  it("gets the outlines of the state of the place after a pass, at the pace and with the User-Agent of the instance", async () => {
    const outcomes: ShapeOutcome[] = [];
    let closed = 0;
    const cache = memoryCache();
    const counted: ShapeCache = { ...cache, close: () => (closed += 1) };
    const { instance, clock, net } = open(store(SECRETS), { ...CONFIG, contact: CONTACT }, 0, TEST_FETCH_LIMIT, { shapes: counted, onShapes: (outcome) => outcomes.push(outcome) });
    const pass = await finish(clock, instance.runtime.pass());
    await finish(clock, instance.shapes.idle());
    const zones = net.exchanges.filter((exchange) => new URL(exchange.url).pathname.startsWith("/zones"));
    expect(zones.map((exchange) => exchange.url)).toContain("https://api.weather.gov/zones?area=TX&type=county");
    expect(new Set(net.exchanges.map((exchange) => exchange.headers["user-agent"]))).toEqual(new Set([`${USER_AGENT_NAME} (+${CONTACT})`]));
    // The refresh starts after the pass, and it starts no request that can end after the next fetch of a source.
    const next = Math.min(...instance.runtime.config.sources.map((source) => nextFetch(instance.runtime.state(), source)));
    expect(clock.now()).toBeLessThanOrEqual(next);
    expect(pass.fetched).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold"]);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.ok).toBe(true);
    await instance.shapes.close();
    expect(closed).toBe(1);
  });

  it("adds the codes of the zones near a place from the outlines of the cache, and asks the NWS API by state only", async () => {
    // The records are older than the period of the refresh. Thus the refresh asks again, and gets the same outlines.
    const old = T0 - 8 * 24 * 60 * 60 * 1000;
    const shapeOf = (path: string) => (JSON.parse(ZONE_ANSWERS[path]!) as { geometry: { coordinates: [number, number][][] } }).geometry.coordinates;
    const cache = memoryCache({
      lists: [
        { state: "TX", kind: "county", fetched: old, ids: ["TXC311"] },
        { state: "TX", kind: "forecast", fetched: old, ids: ["TXZ230"] },
      ],
      zones: [
        { kind: "county", id: "TXC311", state: "TX", name: "County", fetched: old, shapes: [{ type: "polygon", rings: shapeOf("/zones/county/TXC311") }] },
        { kind: "forecast", id: "TXZ230", state: "TX", name: "Zone", fetched: old, shapes: [{ type: "polygon", rings: shapeOf("/zones/forecast/TXZ230") }] },
      ],
    });
    const net = network();
    const outcomes: ShapeOutcome[] = [];
    let told = 0;
    const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport: withZones(net), shapes: cache, onShapes: (outcome) => outcomes.push(outcome), onPlaceCodes: () => (told += 1) });
    // The 4 codes near the place are TXC311, its SAME code, the state and TXZ230. The file has each code but the forecast zone TXZ230.
    expect(instance.zones).toEqual({ placed: 1, outlined: 1, near: 4, added: 1 });
    expect(instance.runtime.config.places[0]?.codes.at(-1)).toEqual({ system: "ugc", code: "TXZ230" });
    await finish(clock, instance.runtime.pass());
    await finish(clock, instance.shapes.idle());
    // The refresh asked again, and the outlines did not change. Thus the codes of the place did not change.
    expect(outcomes).toEqual([{ ok: true, refreshed: expect.objectContaining({ stop: "done", failures: [] }) }]);
    expect(outcomes[0]?.ok === true && outcomes[0].refreshed.requests).toBeGreaterThan(0);
    expect(told).toBe(0);
    const alerts = net.exchanges.map((exchange) => new URL(exchange.url)).filter((url) => url.pathname === "/alerts/active");
    expect(alerts.map((url) => url.search)).toContain("?area=TX");
    expect(alerts.filter((url) => url.searchParams.has("zone"))).toEqual([]);
    // A place with only a position gets its state from the outlines. Its regions follow, for an alert with an area that has no readable form.
    const bare = open(store(SECRETS), { ...CONFIG, places: [{ ...CONFIG.places[0]!, codes: [] }] }, 0, TEST_FETCH_LIMIT, { transport: withZones(network()), shapes: cache });
    expect(bare.instance.runtime.config.places[0]?.codes).toEqual(expect.arrayContaining([{ system: "ugc", code: "TXZ230" }, { system: "source-region", code: "US" }]));
  });

  it("starts no refresh of the shapes before a pass after the good start (AL-75)", async () => {
    const net = network();
    const outcomes: ShapeOutcome[] = [];
    let good = false;
    const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport: withZones(net), shapes: memoryCache(), onShapes: (outcome) => outcomes.push(outcome), startGood: () => good });
    const zones = () => net.exchanges.filter((exchange) => new URL(exchange.url).pathname.startsWith("/zones")).length;
    await finish(clock, instance.runtime.pass());
    await finish(clock, instance.shapes.idle());
    expect(outcomes).toEqual([]);
    expect(zones()).toBe(0);
    good = true;
    await finish(clock, instance.runtime.pass());
    await finish(clock, instance.shapes.idle());
    expect(outcomes).toEqual([{ ok: true, refreshed: expect.objectContaining({ stop: "done", failures: [] }) }]);
    expect(zones()).toBeGreaterThan(0);
  });

  it("gives the keeper of shapes the live incidents of a pass before the good start, with no limit of a refresh (AL-176)", async () => {
    const net = network();
    const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport: withZones(net), shapes: memoryCache(), startGood: () => false });
    // The keeper of the instance has the step after each pass. The map of the first pass gives the simplified shapes of the
    // regions of these incidents, not their full outlines.
    const seen = vi.spyOn(instance.shapes as ShapeKeeper, "afterPass");
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.view.incidents.length).toBeGreaterThan(0);
    expect(seen).toHaveBeenCalledWith(pass.view.incidents, undefined);
  });

  it("gives a notice for each family of the store of shapes when the store gets no turn in its window after the start (AL-86)", async () => {
    const net = network();
    // The start does not become good, thus the store gets no turn to fetch.
    const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport: withZones(net), shapes: memoryCache(), startGood: () => false });
    await finish(clock, instance.runtime.pass());
    expect(emptyStores(instance)).toEqual([]);
    await clock.advance(STORE_FILL_WINDOW);
    await finish(clock, instance.runtime.pass());
    expect(emptyStores(instance)).toEqual(["shapes/county", "shapes/fire", "shapes/forecast"]);
    expect(net.exchanges.filter((exchange) => new URL(exchange.url).pathname.startsWith("/zones"))).toEqual([]);
    // The sources of the NWS API feed the store. Thus a person who watches the source gets the notice.
    const line = Object.values(instance.runtime.state().lines.open).find((entry) => entry.kind.code === "system.store.empty");
    expect(line?.about.slice(1)).toEqual([{ system: "alerts.source", id: "nws-api", label: expect.any(String) }]);
  });

  it("gives no notice of the store of shapes when each family fills in its window (AL-86)", async () => {
    const net = network();
    const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport: withFire(net), shapes: memoryCache() });
    const families = () => instance.shapes.fill(T0, STORE_FILL_WINDOW, []).map((fill) => [fill.family, fill.entries]);
    for (let pass = 0; pass < 4 && families().some(([, entries]) => entries === 0); pass++) {
      await finish(clock, instance.runtime.pass());
      await finish(clock, instance.shapes.idle());
    }
    expect(families()).toEqual([
      ["county", 1],
      ["forecast", 1],
      ["fire", 1],
    ]);
    await clock.advance(STORE_FILL_WINDOW);
    await finish(clock, instance.runtime.pass());
    expect(emptyStores(instance)).toEqual([]);
  });

  it("tells one time when new outlines change the codes of a place", async () => {
    const net = network();
    const outcomes: ShapeOutcome[] = [];
    let told = 0;
    const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport: withZones(net), shapes: memoryCache(), onShapes: (outcome) => outcomes.push(outcome), onPlaceCodes: () => (told += 1) });
    expect(instance.zones).toEqual({ placed: 1, outlined: 0, near: 0, added: 0 });
    for (let pass = 0; pass < 4 && told === 0; pass++) {
      await finish(clock, instance.runtime.pass());
      await finish(clock, instance.shapes.idle());
    }
    expect(told).toBe(1);
    expect(outcomes.at(-1)).toEqual({ ok: true, refreshed: expect.objectContaining({ stop: "done", failures: [] }) });
    // The instance keeps the codes of its start, with the GeoNames codes of its regions (AL-66). The supervisor starts a
    // new instance with the new codes.
    expect(instance.runtime.config.places[0]?.codes).toEqual(withRegionAliases(CONFIG).places[0]?.codes);
    await finish(clock, instance.runtime.pass());
    await finish(clock, instance.shapes.idle());
    expect(told).toBe(1);
  });

  describe("the transit feeds (AL-60)", () => {
    // The header of the real catalog (CC0 1.0), and two feeds of service alerts of these tests. The box of the first holds the place.
    const HEADER = fixture("alerts-source-gtfs-alerts", "mobility-database-20261117.csv").split("\n")[0] ?? "";
    const row = (id: string, url: string, [west, south, east, north]: readonly number[]): string => {
      const cells: Record<string, string> = {
        id,
        data_type: "gtfs_rt",
        entity_type: "sa",
        provider: `Transit ${id}`,
        "urls.direct_download": url,
        "urls.authentication_type": "0",
        "location.bounding_box.minimum_longitude": String(west),
        "location.bounding_box.minimum_latitude": String(south),
        "location.bounding_box.maximum_longitude": String(east),
        "location.bounding_box.maximum_latitude": String(north),
        status: "active",
      };
      return HEADER.split(",").map((column) => cells[column] ?? "").join(",");
    };
    const NEAR = "https://transit.example.test/near.pb";
    const CATALOG = [HEADER, row("mdb-9001", NEAR, [-99, 28, -98, 29]), row("mdb-9002", "https://transit.example.test/far.pb", [14.4, 53.3, 14.8, 53.6]), ""].join("\n");
    // An empty feed with the header time T0. The census of the feed passes the canary.
    const varint = (value: number): number[] => {
      const out: number[] = [];
      let rest = value;
      while (rest >= 0x80) {
        out.push((rest % 0x80) | 0x80);
        rest = Math.floor(rest / 0x80);
      }
      return [...out, rest];
    };
    const header = [0x0a, 3, ...new TextEncoder().encode("2.0"), 0x18, ...varint(Math.floor(T0 / 1000))];
    const EMPTY_FEED = new Uint8Array([0x0a, header.length, ...header]);
    const withTransit = (net: ReturnType<typeof network>): Transport => async (exchange, signal) => {
      const url = new URL(exchange.url);
      if (url.hostname === "transit.example.test") {
        net.exchanges.push(exchange);
        return { status: 200, statusText: "OK", headers: { "content-type": "application/x-protobuf" }, body: "", bytes: EMPTY_FEED };
      }
      if (exchange.url === CATALOG_URL) {
        net.exchanges.push(exchange);
        return { status: 200, statusText: "OK", headers: { "content-type": "text/csv", etag: '"c1"' }, body: CATALOG };
      }
      return net.transport(exchange, signal);
    };
    const cacheOf = (copy: CatalogCopy | undefined) => {
      const written: CatalogCopy[] = [];
      const cache: TransitCache = { read: () => written.at(-1) ?? copy, write: (next) => void written.push(next) };
      return { cache, written };
    };

    it("starts each fetch of a live copy at once: a copy with the most transit feeds has far fewer sources than FETCHES_AT_ONCE (AL-136)", () => {
      const near = Array.from({ length: MAX_TRANSIT_FEEDS + 1 }, (_, index) => row(`mdb-${String(9100 + index)}`, `https://transit.example.test/${String(index)}.pb`, [-99, 28, -98, 29]));
      const { cache } = cacheOf({ text: [HEADER, ...near, ""].join("\n"), fetched: T0 });
      const { instance } = open(store({ ...SECRETS, [BOM_SWS_KEY]: "bom", [EIA_KEY]: "eia", [CLOUDFLARE_RADAR_KEY]: "radar" }), CONFIG, 0, TEST_FETCH_LIMIT, { transit: cache });
      expect(instance.transit?.chosen.feeds).toHaveLength(MAX_TRANSIT_FEEDS);
      // The persons choose the status pages. Thus the largest copy reads each page too. The factor covers the sources of the settings of a copy.
      expect(4 * (instance.runtime.config.sources.length + STATUS_PAGES.length)).toBeLessThan(FETCHES_AT_ONCE);
    });

    it("reads each transit feed of the copy whose box meets a place, and no request holds a position", async () => {
      const net = network();
      const { cache, written } = cacheOf({ text: CATALOG, fetched: T0 });
      const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport: withTransit(net), transit: cache });
      expect(instance.transit?.chosen.feeds.map((feed) => feed.id)).toEqual(["mdb-9001"]);
      expect(instance.transit?.copied).toBe(true);
      const id = sourceIdOf({ id: "mdb-9001" });
      expect(instance.runtime.config.sources.find((source) => source.id === id)?.kinds).toEqual(["transport.transit.service-alert"]);
      const pass = await finish(clock, instance.runtime.pass());
      expect(pass.fetched).toContain(id);
      expect(pass.view?.health.find((health) => health.source === id)?.state).toBe("healthy");
      // A kind of context needs no source, so the place has no gap of coverage for it.
      expect(pass.view?.coverage.filter((entry) => entry.kind === "transport.transit.service-alert")).toMatchObject([{ required: 0, sources: [id] }]);
      const transit = net.exchanges.filter((exchange) => new URL(exchange.url).hostname === "transit.example.test");
      expect(transit.map((exchange) => exchange.url)).toEqual([NEAR]);
      for (const exchange of transit) {
        expect(JSON.stringify(exchange)).not.toContain(String(LONGITUDE));
        expect(JSON.stringify(exchange)).not.toContain(String(LATITUDE));
      }
      // The copy is fresh, so the keeper does not read the catalog.
      await finish(clock, instance.transit!.idle());
      expect(written).toEqual([]);
      expect(net.exchanges.some((exchange) => exchange.url === CATALOG_URL)).toBe(false);
    });

    it("chooses the feeds of the fixed places only: a fix of a moving place in the box of another feed changes no choice (AL-40)", async () => {
      const net = network();
      const { cache, written } = cacheOf({ text: CATALOG, fetched: T0 });
      // A made-up fix in the box of the far feed. The fix is in the intake before the open, thus before the choice.
      const position = createPositionIntake({ config: MOVING_CONFIG });
      position.take({ _type: "location", lat: 53.412345, lon: 14.612345, acc: 20, tst: Math.floor(T0 / 1000) - 60, tid: MOVING_DEVICE });
      const { instance, clock } = open(store(SECRETS), MOVING_CONFIG, 0, TEST_FETCH_LIMIT, { transport: withTransit(net), transit: cache, position });
      expect(instance.transit?.chosen.feeds.map((feed) => feed.id)).toEqual(["mdb-9001"]);
      await finish(clock, instance.runtime.pass());
      await finish(clock, instance.transit!.idle());
      expect(net.exchanges.filter((exchange) => new URL(exchange.url).hostname === "transit.example.test").map((exchange) => exchange.url)).toEqual([NEAR]);
      expect(written).toEqual([]);
      await instance.transit!.close();
    });

    it("reads the catalog after the first pass with no copy, and tells one time that the feeds changed", async () => {
      const net = network();
      const { cache, written } = cacheOf(undefined);
      const outcomes: TransitOutcome[] = [];
      let told = 0;
      const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport: withTransit(net), transit: cache, onTransit: (outcome) => outcomes.push(outcome), onTransitFeeds: () => (told += 1) });
      expect(instance.transit?.chosen.feeds).toEqual([]);
      expect(instance.transit?.copied).toBe(false);
      await finish(clock, instance.runtime.pass());
      await finish(clock, instance.transit!.idle());
      expect(outcomes).toEqual([{ ok: true, changed: true, feeds: 1, cut: 0 }]);
      expect(written.map((copy) => copy.text)).toEqual([CATALOG]);
      expect(told).toBe(1);
      const catalog = net.exchanges.filter((exchange) => exchange.url === CATALOG_URL);
      expect(catalog).toHaveLength(1);
      expect(catalog[0]?.headers["user-agent"]).toBe(USER_AGENT_NAME);
      // The instance keeps the feeds of its open. The supervisor starts a new instance with the new feeds.
      expect(instance.runtime.config.sources.some((source) => source.id === sourceIdOf({ id: "mdb-9001" }))).toBe(false);
      await instance.transit!.close();
    });

    it("reads no catalog before a pass after the good start, also with a copy that is one day old (AL-75)", async () => {
      const net = network();
      const { cache, written } = cacheOf({ text: CATALOG, fetched: T0 - CATALOG_REFRESH });
      const outcomes: TransitOutcome[] = [];
      let good = false;
      const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport: withTransit(net), transit: cache, onTransit: (outcome) => outcomes.push(outcome), startGood: () => good });
      const reads = () => net.exchanges.filter((exchange) => exchange.url === CATALOG_URL).length;
      await finish(clock, instance.runtime.pass());
      await finish(clock, instance.transit!.idle());
      expect(reads()).toBe(0);
      expect(outcomes).toEqual([]);
      expect(written).toEqual([]);
      good = true;
      await finish(clock, instance.runtime.pass());
      await finish(clock, instance.transit!.idle());
      expect(reads()).toBe(1);
      expect(outcomes).toHaveLength(1);
      await instance.transit!.close();
    });
  });

  it("gets no outline without a cache of shapes", async () => {
    const { instance, clock, net } = open();
    await finish(clock, instance.runtime.pass());
    await instance.shapes.idle();
    expect(net.exchanges.filter((exchange) => new URL(exchange.url).pathname.startsWith("/zones"))).toEqual([]);
    expect(instance.shapes.basemap()).toEqual([]);
    expect(instance.shapes.lookup({ system: "ugc", code: "TXC311" })).toBeUndefined();
  });

  it("gives the contact of the configuration in the User-Agent of each request", async () => {
    const { instance, clock, net } = await open(store(SECRETS), { ...CONFIG, contact: CONTACT });
    await finish(clock, instance.runtime.pass());
    expect(net.exchanges.length).toBeGreaterThan(0);
    expect(new Set(net.exchanges.map((exchange) => exchange.headers["user-agent"]))).toEqual(new Set(["alerts-runtime (+mailto:operator@example.org)"]));
  });

  it("gives the time of the requests of each polled source to the store, and gives a slow source a longer limit", async () => {
    const reader = new PullMetricReader();
    const requestTimes = openRequestTimes(undefined);
    const slow = [NWS_DESCRIPTOR.id, EIA_930_DESCRIPTOR.id];
    for (const source of slow) for (let index = 0; index < REQUEST_TIMES_NEEDED; index += 1) requestTimes.note(source, null, T0);
    const { instance, clock } = open(store({ ...SECRETS, [EIA_KEY]: "a".repeat(40) }), CONFIG, 0, TEST_FETCH_LIMIT, { requestTimes, meter: new MeterProvider({ readers: [reader] }).getMeter("test") });
    const pass = await finish(clock, instance.runtime.pass());
    const { readings } = await collectReadings(reader, T0);
    const limits = new Map(readings.map((reading) => [reading.series, reading.value]));
    const seriesOf = (source: SourceId): string => `${REQUEST_LIMIT_METRIC}{${REQUEST_SOURCE_ATTRIBUTE}="${source}"}`;
    // The hand limit of the NWS is 15 s, and its ceiling is 30 s. EIA-930 stops at 55 s, before the limit of a fetch.
    expect(limits.get(seriesOf(NWS_DESCRIPTOR.id))).toBe(30);
    expect(limits.get(seriesOf(EIA_930_DESCRIPTOR.id))).toBe(55);
    expect(limits.get(seriesOf(USGS_DESCRIPTOR.id))).toBe(15);
    expect([...limits.keys()].filter((series) => series.startsWith(REQUEST_LIMIT_METRIC)).sort()).toEqual(pass.fetched.map(seriesOf).sort());
    for (const source of slow) expect(requestTimes.times(source).length, source).toBeGreaterThan(REQUEST_TIMES_NEEDED);
  });

  it("gives the signals of each request of the sources, and the host that rests to GET /hosts", async () => {
    const reader = new PullMetricReader();
    const net = network();
    const busy = new URL(USGS_BASE_URL).hostname;
    const transport: Transport = async (exchange, signal) =>
      new URL(exchange.url).hostname === busy ? { status: 429, statusText: "Too Many Requests", headers: { "retry-after": "1800" }, body: "" } : net.transport(exchange, signal);
    const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport, meter: new MeterProvider({ readers: [reader] }).getMeter("test") });
    expect(instance.hosts().hosts).toEqual([]);
    await finish(clock, instance.runtime.pass());
    const series = (await collectReadings(reader, T0)).readings.map((reading) => reading.series);
    const ofUsgs = series.filter((name) => name.includes(`${REQUEST_SOURCE_ATTRIBUTE}="${USGS_DESCRIPTOR.id}"`) && name.includes(`${REQUEST_OUTCOME_ATTRIBUTE}="rate-limited"`));
    for (const metric of [REQUEST_COUNT_METRIC, REQUEST_WAIT_METRIC, REQUEST_DURATION_METRIC]) expect(ofUsgs.some((name) => name.startsWith(metric)), metric).toBe(true);
    const { hosts } = instance.hosts();
    expect(hosts).toContainEqual({ host: busy, until: expect.any(Number), kind: "rate-limited", reason: expect.stringContaining("429") });
    // The entry gives each function of the instance to its route.
    expect(routesOf(instance).hosts().hosts).toEqual(hosts);
    expect(apiProcedures({ port: 0, loop: instance.loop, ...routesOf(instance) }).map((procedure) => `/${procedure.path.join(".")}`).sort()).toEqual([...API_PATHS].sort());
  });

  it("gives the host of a kept page that refused its direct read to GET /hosts", async () => {
    const page = KEPT_PAGES[0]!;
    const net = network();
    const transport: Transport = async (exchange, signal) =>
      new URL(exchange.url).hostname === page.host ? { status: 403, statusText: "Forbidden", headers: {}, body: "" } : net.transport(exchange, signal);
    const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { transport, keptReports: { pages: [page], reports: { state: () => undefined, add: () => undefined } } });
    const { signal } = new AbortController();
    await instance.loop.worker.start(signal, detachedLifecycle(clock));
    try {
      const rest = (): unknown => instance.hosts().hosts.find(({ host }) => host === page.host);
      for (let step = 0; step < 30 && rest() === undefined; step += 1) await clock.advance(1000);
      expect(rest()).toEqual({ host: page.host, until: expect.any(Number), kind: "refused", reason: "stopped: blocked" });
    } finally {
      await instance.loop.worker.stopIntake();
      await finish(clock, Promise.resolve(instance.loop.worker.drain(clock.now() + instance.loop.times.passLimit, signal)));
      await instance.loop.worker.close();
    }
  });

  it("gives the loop the times of the sources and of the channel", async () => {
    const { instance } = await open();
    const intervals = instance.runtime.config.sources.map((source) => source.interval);
    expect(instance.runtime.config.sources.map((source) => source.id)).toEqual(["nws-api", "ipaws", "usgs", "emsc", "tsunami-ntwc", "tsunami-ptwc", "swpc", "gfz", "gfz-hp30", "energy-charts", "faa-nas-status", "ndw", "digitraffic-rail", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold"].map((id) => id as SourceId));
    // The limit of a fetch is its interval, up to the shortest interval. Thus the 10 minutes of GFZ do not make the pass long.
    expect(instance.runtime.config.sources.map(INSTANCE_FETCH_LIMIT)).toEqual(intervals.map(() => 60_000));
    expect(instance.loop.times).toEqual({
      passLimit: 60_000 + 2 * PUSHOVER_TIMEOUT_MS,
      retryBase: Math.min(PUSHOVER_TIMEOUT_MS, ...intervals),
      retryCap: Math.min(...intervals),
    });
    // The host reads the times before a start. They agree with the times of the loop.
    expect(instance.loop.times).toEqual(INSTANCE_TIMES);
  });

  it("does not start without the token of the application or the key of the person, and no message holds a value of a secret", () => {
    const { PUSHOVER_APP_TOKEN, PUSHOVER_USER_KEY } = SECRETS;
    const noToken = (): unknown => open(store({ PUSHOVER_USER_KEY }));
    expect(noToken).toThrow("The secret store has no value for PUSHOVER_APP_TOKEN");
    const noUser = (): unknown => open(store({ PUSHOVER_APP_TOKEN }));
    expect(noUser).toThrow("PUSHOVER_USER_KEY");
    for (const start of [noToken, noUser]) expect(messageOf(start)).not.toMatch(/t{30}|u{30}/);
  });

  it("does not start when no regional source covers a place", () => {
    // A marine zone is in no state and no country, so no code of a country holds it. The coverage of each regional source is a list of countries.
    // The SWPC and GFZ cover the whole Earth, so they cover the place with no code. The check does not count them.
    // A place with a position gets the states near it (AL-17). Thus this place has no position.
    const { at: _at, ...place } = CONFIG.places[0]!;
    const config: AlertConfig = { ...CONFIG, places: [{ ...place, codes: [{ system: "ugc", code: "GMZ550" }] }] };
    expect(messageOf(() => open(store(SECRETS), config))).toContain("No regional source covers the place place-1.");
  });

  it("does not start with a key that is not a key of Pushover, and no message holds the bad value", () => {
    // The load of the configuration checks the user key with the address fields of the channel. The instance checks the token.
    const badUser = messageOf(() => open(store({ ...SECRETS, PUSHOVER_USER_KEY: "bad-user-value" })));
    expect(badUser).toContain("The person person-1: The field user of the address on pushover is not a key of Pushover: 30 letters and digits.");
    const badToken = messageOf(() => open(store({ ...SECRETS, PUSHOVER_APP_TOKEN: "bad-token-value" })));
    expect(badToken).toContain("The value of PUSHOVER_APP_TOKEN is not a key of Pushover");
    for (const message of [badUser, badToken]) expect(message).not.toMatch(/bad-token-value|bad-user-value/);
  });

  it("does not start with a phone number with a missing digit, or a step on the call channel before its sender", () => {
    const call = "twilio-call" as ChannelId;
    const withPhone = (steps: EscalationPolicy["steps"]): AlertConfig => ({
      ...CONFIG,
      contacts: [...CONFIG.contacts, { person, channel: call, address: { to: { secret: "PHONE" } } }],
      policies: [{ ...policy("life-safety"), steps }, policy("urgent"), policy("notice")],
    });
    // Fake numbers: the area code 555 of the plan has no phones.
    const phone = (to: string): SecretLookup => store({ ...SECRETS, PHONE: to });
    const pushOnly = [{ channel: pushover, at: 0 }];
    const missing = messageOf(() => open(phone("+1555555012"), withPhone(pushOnly)));
    expect(missing).toContain("The person person-1: The field to of the address on twilio-call is not a phone number in E.164 form");
    expect(missing).not.toContain("+1555555012");
    // A good number on a step loads. Without the keys of Twilio, the instance has no sender on the channel, thus it does not start.
    const steps = [...pushOnly, { channel: call, at: 5 * MINUTE }];
    expect(parseConfig(JSON.stringify(withPhone(steps)), INSTANCE_CHANNELS, phone("+15555550123")).tag).toBe("ok");
    expect(messageOf(() => open(phone("+15555550123"), withPhone(steps)))).toContain("Step 1 of life-safety of person-1 uses the channel twilio-call, and the instance has no sender on it.");
    // A number with no step only waits for its sender. The instance starts.
    expect(() => open(phone("+15555550123"), withPhone(pushOnly))).not.toThrow();
  });
});

describe("the GDELT source of the instance (AL-19)", () => {
  // The recorded file of 2026-11-23 20:00 UTC holds 5 real events. Each is far from the place of the tests.
  const STAMP = "20261123200000";
  const zip = new Uint8Array(readFileSync(join(dirname(createRequire(import.meta.url).resolve("@mark1russell7/alerts-source-gdelt/package.json")), "fixtures", `${STAMP}.export.CSV.zip`)));
  const md5 = createHash("md5").update(zip).digest("hex");
  const withGdelt = (net: ReturnType<typeof network>): Transport => async (exchange, signal) => {
    const url = new URL(exchange.url);
    if (url.hostname !== "data.gdeltproject.org") return net.transport(exchange, signal);
    net.exchanges.push(exchange);
    if (url.pathname === "/gdeltv2/lastupdate.txt") return { status: 200, statusText: "OK", headers: { "content-type": "text/plain" }, body: `${zip.length} ${md5} http://data.gdeltproject.org/gdeltv2/${STAMP}.export.CSV.zip
` };
    if (url.pathname === `/gdeltv2/${STAMP}.export.CSV.zip`) return { status: 200, statusText: "OK", headers: { "content-type": "application/zip" }, body: "", bytes: zip };
    return { status: 404, statusText: "Not Found", headers: {}, body: "" };
  };
  const sharing: AlertConfig = { ...CONFIG, places: CONFIG.places.map((one) => ({ ...one, sharePosition: [GDELT_DESCRIPTOR.id] })) };

  it("reads GDELT only when a place shares its position with it", () => {
    expect(readsGdelt(CONFIG)).toBe(false);
    expect(readsGdelt(sharing)).toBe(true);
    expect(readsGdelt({ ...CONFIG, places: CONFIG.places.map((one) => ({ ...one, sharePosition: ["nws-api" as SourceId] })) })).toBe(false);
  });

  it("reads FIRMS when a fixed place has a position and the secrets have its key, with no share (AL-229)", () => {
    // The match is on the machine of the instance, thus a place does not share its position with FIRMS.
    expect(readsFirms(CONFIG)).toBe(true);
    const noPosition: AlertConfig = { ...CONFIG, places: CONFIG.places.map(({ at: _at, ...one }) => one) };
    expect(readsFirms(noPosition)).toBe(false);
    const ids = (secrets: Readonly<Record<string, string>>, config: AlertConfig) => open(store(secrets), config, 0, TEST_FETCH_LIMIT).instance.runtime.config.sources.map((source) => String(source.id));
    const key = "f".repeat(32);
    expect(ids({ ...SECRETS, [FIRMS_KEY]: key }, CONFIG)).toContain("firms");
    expect(ids(SECRETS, CONFIG)).not.toContain("firms");
    expect(ids({ ...SECRETS, [FIRMS_KEY]: key }, noPosition)).not.toContain("firms");
  });

  it("reads the newest file of GDELT, gives no report far from the places, and no request holds a position", async () => {
    const net = network();
    // The clock starts 5 minutes after the time of the recorded file. A file from after the fetch fails the canary.
    const { instance, clock } = open(store(SECRETS), sharing, 0, TEST_FETCH_LIMIT, { transport: withGdelt(net) }, Date.UTC(2026, 10, 23, 20, 5));
    expect(instance.runtime.config.sources.map((source) => source.id)).toContain(GDELT_DESCRIPTOR.id);
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).toContain(GDELT_DESCRIPTOR.id);
    expect(pass.view?.health.find((health) => health.source === GDELT_DESCRIPTOR.id)?.state).toBe("healthy");
    const gdelt = net.exchanges.filter((exchange) => new URL(exchange.url).hostname === "data.gdeltproject.org");
    expect(gdelt.map((exchange) => new URL(exchange.url).pathname)).toEqual(["/gdeltv2/lastupdate.txt", `/gdeltv2/${STAMP}.export.CSV.zip`]);
    for (const exchange of gdelt) for (const value of [LONGITUDE, LATITUDE]) expect(JSON.stringify(exchange)).not.toContain(String(value));
    expect(pass.view?.incidents.filter((incident) => incident.kind.code.startsWith("security.")) ?? []).toEqual([]);
  });

  it("does not read GDELT when the copy leaves the source to the other copies (AL-160)", async () => {
    const net = network();
    const copy: CopySettings = { ...CLOUD, leaveSources: [GDELT_DESCRIPTOR.id] };
    const { instance, clock } = open(store(SECRETS), sharing, 0, TEST_FETCH_LIMIT, { transport: withGdelt(net), copy });
    expect(instance.runtime.config.sources.map((source) => source.id)).not.toContain(GDELT_DESCRIPTOR.id);
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).not.toContain(GDELT_DESCRIPTOR.id);
    expect(net.exchanges.filter((exchange) => new URL(exchange.url).hostname === "data.gdeltproject.org")).toEqual([]);
    // An id that names no source of the instance changes nothing.
    const other = open(store(SECRETS), sharing, 0, TEST_FETCH_LIMIT, { transport: withGdelt(network()), copy: { ...CLOUD, leaveSources: ["no-such-source" as SourceId] } });
    expect(other.instance.runtime.config.sources.map((source) => source.id)).toContain(GDELT_DESCRIPTOR.id);
    // The instance gives the stray id, and the start writes one line that names it (AL-219).
    expect(instance.strayLeaves).toEqual([]);
    expect(other.instance.strayLeaves).toEqual(["no-such-source"]);
    expect(strayLeavesText(other.instance.strayLeaves)).toContain("names no-such-source, and this copy makes no source with that id.");
    expect(strayLeavesText([])).toBeUndefined();
  });

  it("takes the route line of the copy from the heap limit of its process (AL-249)", () => {
    expect(open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { heapLimit: 1_174_405_120 }).instance.routeLine).toMatchObject({ heapLimit: 1_174_405_120, limit: 183_000 });
    // Below the lowest measured point, the copy keeps the fixed line.
    expect(open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { heapLimit: 268_435_456 }).instance.routeLine).toEqual({ heapLimit: 268_435_456, limit: 40_000 });
    // With no value, the instance reads the heap limit of this process.
    expect(open().instance.routeLine.heapLimit).toBeGreaterThan(0);
  });

  it("gives the ids of leaveSources that name no made source, in the order of the field (AL-219)", () => {
    const copy: CopySettings = { ...CLOUD, leaveSources: ["b" as SourceId, "a" as SourceId, "c" as SourceId] };
    expect(strayLeaveIds(copy, ["a"])).toEqual(["b", "c"]);
    expect(strayLeaveIds(copy, ["a", "b", "c"])).toEqual([]);
    expect(strayLeaveIds(CLOUD, [])).toEqual([]);
  });

  it("keeps the census of the state of the place in the store of the readings (AL-142)", async () => {
    const folder = mkdtempSync(join(tmpdir(), "alerts-gdelt-census-"));
    const readings = openReadingStore(join(folder, READINGS_FILE));
    try {
      const { instance, clock } = open(store(SECRETS), sharing, 0, TEST_FETCH_LIMIT, { readings, transport: withGdelt(network()) });
      await finish(clock, instance.runtime.pass());
      // The place of the tests is in the state TX. The recorded file has no event in that state, thus its count is 0.
      const refs = readings.refs().filter((ref) => ref.source === GDELT_DESCRIPTOR.id);
      expect(refs.map((ref) => [ref.measure, ref.series])).toEqual([[CONFLICT_EVENTS_MEASURE, "TX"]]);
      expect(readings.series(refs[0]!, 0).map((reading) => [reading.value, reading.at, reading.area])).toEqual([[0, Date.UTC(2026, 10, 23, 20), { type: "code", system: "state", code: "TX" }]]);
    } finally {
      readings.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("the moving places of the instance (AL-40)", () => {
  // Made-up fixes near the public point of the tests, in the polygon of the recorded Flood Warning. Each test looks for their digits.
  const FIX_LON = -98.551234;
  const FIX_LAT = 28.301234;
  const location = (at: number, fields: Record<string, unknown> = {}) => ({ _type: "location", lat: FIX_LAT, lon: FIX_LON, acc: 30, tst: Math.floor(at / 1000), tid: MOVING_DEVICE, ...fields });
  const holdsNoFix = (value: unknown): void => {
    const text = JSON.stringify(value);
    expect(text).not.toContain("98.5512");
    expect(text).not.toContain("28.3012");
  };
  const apiUrls = (net: ReturnType<typeof network>): string[] => net.exchanges.map((exchange) => exchange.url).filter((url) => new URL(url).hostname === HOST).sort();
  const staleLines = (instance: Instance) => Object.values(instance.runtime.state().lines.open).filter((line) => line.kind.code === "system.place.stale");

  it("sends the warning at the fix of a moving place, by the label of the place, and sends nothing with no fix", async () => {
    const position = createPositionIntake({ config: MOVING_CONFIG });
    position.take(location(T0 - MINUTE));
    const { instance, clock, server } = open(store(SECRETS), MOVING_CONFIG, 0, TEST_FETCH_LIMIT, { position });
    const pass = await finish(clock, instance.runtime.pass());
    expect(server.calls).toHaveLength(1);
    expect(server.calls[0]?.fields["message"]).toMatch(/^Why: Phone is in the area\n\n\S/);
    expect(pass.delivery?.sent).toHaveLength(1);
    holdsNoFix(server.calls);
    // The fixed place is out of the polygon. Thus with no fix, no place matches, and a copy with no fix tells no stale place.
    const quiet = open(store(SECRETS), MOVING_CONFIG, 0, TEST_FETCH_LIMIT, { position: createPositionIntake({ config: MOVING_CONFIG }) });
    await finish(quiet.clock, quiet.instance.runtime.pass());
    expect(quiet.server.calls).toHaveLength(0);
    expect(staleLines(quiet.instance)).toEqual([]);
  });

  it("changes no fetch of a source and no request of the store of shapes with a fix", async () => {
    const run = async (fix: boolean) => {
      const net = network();
      const position = createPositionIntake({ config: MOVING_CONFIG });
      // A made-up fix in another state. The sources and the store keep the states of the file.
      if (fix) position.take(location(T0 - MINUTE, { lat: 35.512345, lon: -97.512345 }));
      const { instance, clock } = open(store(SECRETS), MOVING_CONFIG, 0, TEST_FETCH_LIMIT, { transport: withZones(net), shapes: memoryCache(), position });
      const pass = await finish(clock, instance.runtime.pass());
      await finish(clock, instance.shapes.idle());
      await instance.shapes.close();
      return { urls: apiUrls(net), fetched: pass.fetched, net };
    };
    const without = await run(false);
    const withFix = await run(true);
    expect(withFix.fetched).toEqual(without.fetched);
    expect(withFix.urls).toEqual(without.urls);
    expect(withFix.urls).toContain("https://api.weather.gov/zones?area=TX&type=county");
    for (const exchange of withFix.net.exchanges) {
      expect(JSON.stringify(exchange)).not.toContain("35.5123");
      expect(JSON.stringify(exchange)).not.toContain("97.5123");
    }
  });

  it("puts the moving place at its fix into the coverage of the pass, with the outlines of the store", async () => {
    const net = network();
    const position = createPositionIntake({ config: MOVING_CONFIG });
    position.take(location(T0 - MINUTE));
    const shapeOf = (path: string) => (JSON.parse(ZONE_ANSWERS[path]!) as { geometry: { coordinates: [number, number][][] } }).geometry.coordinates;
    const cache = memoryCache({
      lists: [
        { state: "TX", kind: "county", fetched: T0, ids: ["TXC311"] },
        { state: "TX", kind: "forecast", fetched: T0, ids: ["TXZ230"] },
      ],
      zones: [
        { kind: "county", id: "TXC311", state: "TX", name: "County", fetched: T0, shapes: [{ type: "polygon", rings: shapeOf("/zones/county/TXC311") }] },
        { kind: "forecast", id: "TXZ230", state: "TX", name: "Zone", fetched: T0, shapes: [{ type: "polygon", rings: shapeOf("/zones/forecast/TXZ230") }] },
      ],
    });
    const { instance, clock, server } = open(store(SECRETS), MOVING_CONFIG, 0, TEST_FETCH_LIMIT, { transport: withZones(net), shapes: cache, position });
    const pass = await finish(clock, instance.runtime.pass());
    expect(new Set(pass.view?.coverage.map((entry) => entry.place)).has(MOVING_PLACE)).toBe(true);
    expect(server.calls).toHaveLength(1);
    await instance.shapes.close();
  });

  it("gives a private notice with the label of a stale moving place, and keeps the place out of the pass", async () => {
    const position = createPositionIntake({ config: MOVING_CONFIG });
    // The fix is older than the age limit of 30 minutes.
    position.take(location(T0 - 31 * MINUTE));
    const { instance, clock, server } = open(store(SECRETS), MOVING_CONFIG, 0, TEST_FETCH_LIMIT, { position });
    await finish(clock, instance.runtime.pass());
    const stale = staleLines(instance);
    expect(stale.map((line) => [line.about[0]?.label, line.addresses])).toEqual([["Phone", [person]]]);
    // The warning does not reach the person: the place is not in the pass.
    expect(server.calls.filter((call) => call.fields["title"]?.includes("Flood Warning") === true)).toEqual([]);
    holdsNoFix(stale);
    holdsNoFix(server.calls);
    expect(instance.health().reads).toEqual(expect.arrayContaining([{ what: `fixes of the moving place ${MOVING_PLACE}`, at: T0 - 31 * MINUTE, failed: true, next: T0 - MINUTE }]));
  });

  it("uses a fresh fix, drops the place when the fix passes its age limit, and takes the place back at the next fix", async () => {
    const position = createPositionIntake({ config: MOVING_CONFIG });
    position.take(location(T0 - MINUTE));
    const { instance, clock, server } = open(store(SECRETS), MOVING_CONFIG, 0, TEST_FETCH_LIMIT, { position });
    const inPass = (pass: Awaited<ReturnType<Instance["runtime"]["pass"]>>): boolean => new Set(pass.view?.coverage.map((entry) => entry.place)).has(MOVING_PLACE);
    // The first pass: the fix is one minute old, so the warning reaches the person at the fix.
    const fresh = await finish(clock, instance.runtime.pass());
    expect(inPass(fresh)).toBe(true);
    expect(server.calls).toHaveLength(1);
    expect(staleLines(instance)).toEqual([]);
    // Thirty minutes later, the fix is 31 minutes old: over the age limit of 30 minutes.
    await clock.advance(30 * MINUTE);
    const aged = await finish(clock, instance.runtime.pass());
    expect(inPass(aged)).toBe(false);
    expect(staleLines(instance).map((line) => [line.about[0]?.label, line.addresses])).toEqual([["Phone", [person]]]);
    expect(instance.health().reads).toEqual(expect.arrayContaining([expect.objectContaining({ what: `fixes of the moving place ${MOVING_PLACE}`, failed: true })]));
    // A new fix of the phone gives the place again, and the stale notice ends.
    position.take(location(clock.now()));
    const back = await finish(clock, instance.runtime.pass());
    expect(inPass(back)).toBe(true);
    expect(staleLines(instance)).toEqual([]);
    holdsNoFix(server.calls);
    holdsNoFix(instance.health());
  });

  it("carries no fix in the exchange page, the config files, the map, the history and the health", async () => {
    const position = createPositionIntake({ config: MOVING_CONFIG });
    position.take(location(T0 - MINUTE));
    const { instance, clock } = open(store(SECRETS), MOVING_CONFIG, 0, TEST_FETCH_LIMIT, { position });
    await finish(clock, instance.runtime.pass());
    const page = instance.runtime.share(0);
    expect(page.items.length).toBeGreaterThan(0);
    holdsNoFix(page);
    holdsNoFix(instance.map());
    const history = await instance.history(null);
    expect(history.format).toBe("alerts-history/1");
    holdsNoFix(history);
    const health = instance.health();
    holdsNoFix(health);
    expect(health.reads).toEqual(expect.arrayContaining([{ what: `fixes of the moving place ${MOVING_PLACE}`, at: T0 - MINUTE, failed: false, next: T0 + 29 * MINUTE }]));
    const texts = { config: { text: JSON.stringify(MOVING_CONFIG) }, secrets: { text: "" }, copy: { text: "{}" }, parts: NO_PARTS };
    holdsNoFix(configFilesOf({ copy: ONLY_COPY, use: "files", texts, configHash: "hash-1" }));
  });
});

describe("the webhook channel of the instance (AL-55)", () => {
  // Fake secrets: fixed bytes in the whsec_ form of Standard Webhooks. A test looks for them in each problem.
  const SECRET = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
  const NEXT = `whsec_${Buffer.alloc(32, 9).toString("base64")}`;
  const HOOK_URL = "https://hooks.example.test/alerts";
  // Each policy sends the alert to the receiver at once, next to the Pushover message. Without steps, the contact only waits.
  const hooked = (steps = true): AlertConfig => ({
    ...CONFIG,
    contacts: [...CONFIG.contacts, { person, channel: WEBHOOK_CHANNEL, address: { url: HOOK_URL } }],
    policies: steps ? CONFIG.policies.map((entry) => ({ ...entry, steps: [...entry.steps, { channel: WEBHOOK_CHANNEL, at: 0 }] })) : CONFIG.policies,
  });

  /** A fake receiver. It takes each request with the status 204. */
  function receiver() {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const fetch: WebhookFetch = async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body ?? "" });
      return { status: 204, text: async () => "", headers: { get: () => null } };
    };
    return { fetch, calls };
  }

  it("sends the alert to the URL of the contact as one request with a signature of each secret", async () => {
    const hooks = receiver();
    const { instance, clock, server } = open(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: `${SECRET} ${NEXT}` }), hooked(), undefined, undefined, { webhook: hooks.fetch });
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.delivery?.sent).toHaveLength(2);
    expect(server.calls).toHaveLength(1);
    expect(hooks.calls).toHaveLength(1);
    const [call] = hooks.calls;
    expect(call?.url).toBe(HOOK_URL);
    // The receiver gets the name of the runtime, and no contact of the configuration.
    expect(call?.headers["user-agent"]).toBe(WEBHOOK_USER_AGENT);
    expect(call?.headers["webhook-signature"]?.split(" ")).toHaveLength(2);
    const event = JSON.parse(call?.body ?? "{}") as { type: string; data: { key: string; person: string; title: string; quiet: boolean } };
    expect(event).toMatchObject({ type: WEBHOOK_EVENT, data: { person: "person-1", quiet: false } });
    expect(event.data.title).toContain("Flood Warning");
    // The id of the request is the key of the delivery. Thus the requests of two copies have one id.
    expect(call?.headers["webhook-id"]).toBe(event.data.key);
  });

  it("has a sender on the channel only with a good value of the key", () => {
    expect(instanceSenders(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: SECRET }))).toContain(WEBHOOK_CHANNEL);
    expect(instanceSenders(store(SECRETS))).not.toContain(WEBHOOK_CHANNEL);
    expect(instanceSenders(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: "whsec_bad-secret-value!" }))).not.toContain(WEBHOOK_CHANNEL);
    expect(webhookSetup(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: "  " }))).toEqual({ tag: "ok", value: undefined });
  });

  it("does not start with a bad secret, and no message holds its value", () => {
    const bad = messageOf(() => open(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: `${SECRET} whsec_bad-secret-value!` }), hooked(false), undefined, undefined, { webhook: receiver().fetch }));
    expect(bad).toContain(`The value of ${WEBHOOK_SECRET_KEY} is not a list of secrets of Standard Webhooks. Secret 2 of 2:`);
    expect(bad).not.toContain("bad-secret-value");
    expect(bad).not.toContain(SECRET);
  });

  it("does not start with a step on the channel before its sender, and starts with a contact that has no step", () => {
    expect(messageOf(() => open(store(SECRETS), hooked()))).toContain("Step 1 of life-safety of person-1 uses the channel webhook, and the instance has no sender on it.");
    expect(() => open(store(SECRETS), hooked(false))).not.toThrow();
  });

  it("starts with a step on the channel and no secret when the copy leaves the channel to the other copies", async () => {
    const noDelay: AlertConfig = { ...hooked(), rankDelay: { digest: 0, notice: 0, urgent: 0, "life-safety": 0 } };
    const leaves: CopySettings = { ...CLOUD, leaveChannels: [WEBHOOK_CHANNEL] };
    expect(() => open(store(SECRETS), noDelay, undefined, undefined, { copy: leaves })).not.toThrow();
    // With the secret, the copy has a sender on the channel, and it still sends nothing on it. The other copy sends to the receiver.
    const hooks = receiver();
    const { instance, clock, server } = open(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: SECRET }), noDelay, undefined, undefined, { webhook: hooks.fetch, copy: leaves });
    const pass = await finish(clock, instance.runtime.pass());
    expect(server.calls).toHaveLength(1);
    expect(hooks.calls).toEqual([]);
    expect(pass.delivery?.failures).toEqual([]);
  });

  it("does not start with a name in the field leaveChannels that is not a channel of the instance", () => {
    const copy: CopySettings = { ...CLOUD, leaveChannels: ["web-hook" as ChannelId] };
    expect(messageOf(() => open(store(SECRETS), hooked(false), undefined, undefined, { copy }))).toContain("the field leaveChannels names the channel web-hook.");
  });

  describe("with a receiver on the computer of the home copy", () => {
    const MACHINE = { channelReach: { [WEBHOOK_CHANNEL]: "machine" } } as const;
    const LOCAL_URL = "http://127.0.0.1:8099/hooks/receiver";
    const local: AlertConfig = { ...hooked(), ...MACHINE, contacts: [...CONFIG.contacts, { person, channel: WEBHOOK_CHANNEL, address: { url: LOCAL_URL } }] };
    const relayed: CopySettings = { ...CLOUD, peers: [{ id: "home", url: "http://home.example:4751", relayUrl: "http://home.example:4753" }] };
    const token = "fake-copy-token-".padEnd(32, "0");
    const secret = store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: SECRET, [COPY_TOKEN_KEY]: token });

    it("sends the alert of the cloud copy through the relay when the home copy is down, after the wait of its rank", async () => {
      const hooks = receiver();
      const parsed = parseWebhookSecrets(SECRET);
      if (!parsed.ok) throw new Error(parsed.problem);
      let wall = T0;
      // The supervisor of the home copy serves the relay. The home copy has no runtime in this test.
      const relay = await openRelay({ listen: { host: "127.0.0.1", port: 0 }, token, receiver: { url: LOCAL_URL, secrets: parsed.secrets }, fetch: hooks.fetch, userAgent: "supervisor (test)", wall: () => wall }, (declared) => declared.run({ process: embeddedProcess(), telemetry: false }));
      try {
        const relayUrl = new URL(relay.address).origin;
        const direct: WebhookFetch = async () => {
          throw new Error("The request went direct.");
        };
        const { instance, clock } = open(secret, local, undefined, undefined, { copy: { ...relayed, peers: [{ ...relayed.peers![0]!, relayUrl }] }, webhook: direct, relay: fetch });
        await finish(clock, instance.runtime.pass());
        expect(hooks.calls).toEqual([]);
        for (let pass = 0; pass < 15 && hooks.calls.length === 0; pass += 1) {
          await clock.advance(MINUTE);
          wall = clock.now();
          await finish(clock, instance.runtime.pass());
        }
        expect(hooks.calls.map((call) => call.url)).toEqual([LOCAL_URL]);
        const event = JSON.parse(hooks.calls[0]!.body) as { data: { key: string; title: string } };
        expect(event.data.title).toContain("Flood Warning");
        expect(hooks.calls[0]!.headers["webhook-id"]).toBe(event.data.key);
      } finally {
        await relay.stop();
      }
    });

    it("does not start a copy that serves the relay with no URL of the receiver, or with a URL that no webhook contact has", () => {
      const copy: CopySettings = { ...ONLY_COPY, relayListen: { host: "100.64.0.1", port: 4753 } };
      const start = (url: string) => () => open(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: SECRET, [SUPERVISOR_WEBHOOK_KEY]: url }), local, undefined, undefined, { webhook: receiver().fetch, copy });
      expect(start(LOCAL_URL)).not.toThrow();
      expect(messageOf(start(""))).toContain("needs the key SUPERVISOR_WEBHOOK_URL");
      const other = messageOf(start(LOCAL_URL.replace("127.0.0.1", "localhost")));
      expect(other).toContain("is not the URL of a contact of the channel webhook.");
      expect(other).not.toContain("localhost");
    });

    it("does not start with a relay and the channel in leaveChannels, or with no reach machine of the channel", () => {
      const start = (copy: CopySettings, config: AlertConfig): string => messageOf(() => open(secret, config, undefined, undefined, { webhook: receiver().fetch, relay: fetch, copy }));
      expect(() => open(secret, local, undefined, undefined, { webhook: receiver().fetch, relay: fetch, copy: relayed })).not.toThrow();
      // An entry that gives no fetch of the relay does not start. Without this rule, the copy sends to its own loopback host.
      expect(messageOf(() => open(secret, local, undefined, undefined, { webhook: receiver().fetch, copy: relayed }))).toContain("the instance has no fetch of the relay");
      expect(start({ ...relayed, leaveChannels: [WEBHOOK_CHANNEL] }, local)).toContain("A copy that leaves the channel sends nothing through the relay.");
      const { channelReach: _reach, ...unstated } = local;
      expect(start(relayed, unstated)).toContain("needs the value machine for the channel webhook in channelReach.");
      expect(() => open(secret, unstated, undefined, undefined, { webhook: receiver().fetch, copy: CLOUD })).not.toThrow();
    });
  });

  it("gives each life-safety message the acknowledgment link of the copy, only with the token and the phone origin", async () => {
    // A failure of a drill needs a channel other than its path, thus the configuration also has the webhook channel.
    // A drill with a window of the full day sends its run on Pushover in the first pass.
    const drill: DrillConfig = { id: "push-daily", person, path: { kind: "channel", channel: pushover }, every: 20 * 60 * 60 * 1000, window: { zone: "UTC", start: "00:00", end: "23:59" }, ackWithin: 30 * 60 * 1000 };
    const config: AlertConfig = { ...hooked(), people: [{ watch: { person, places: [place], rules: [], subjects: [{ system: "alerts.drill" }] } }], drills: [drill] };
    const token = "fake-ack-token-".padEnd(43, "0");
    const copy = { ...ONLY_COPY, phoneIntake: "https://intake.example.net" };
    const emergencies = async (more: Partial<InstanceOptions>) => {
      const { instance, clock, server } = open(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: SECRET }), config, 0, TEST_FETCH_LIMIT, { webhook: receiver().fetch, ...more });
      await finish(clock, instance.runtime.pass());
      return server.calls.filter((call) => call.fields["priority"] === "2").map((call) => call.fields);
    };
    const [linked, ...others] = await emergencies({ copy, ackToken: token });
    expect(others).toEqual([]);
    expect(linked).toMatchObject({ url_title: "Acknowledge" });
    const url = new URL(linked!["url"]!);
    expect(url.origin + url.pathname).toBe("https://intake.example.net/ack");
    expect(Object.fromEntries(new URLSearchParams(url.hash.slice(1)))).toEqual({ token, key: linked!["tags"]!.split(",")[0], title: linked!["title"] });
    for (const more of [{ copy }, { ackToken: token }]) expect((await emergencies(more))[0]).not.toHaveProperty("url_title");
  });

  describe("while the receiver takes no request", () => {
    const MACHINE = { channelReach: { [WEBHOOK_CHANNEL]: "machine" } } as const;
    const URL_OF_CHECK = "https://hc-ping.com/00000000-0000-4000-8000-000000000000";
    const checks: Readonly<Record<string, string>> = { [PING_URL_KEY]: URL_OF_CHECK, [LOUD_PING_URL_KEY]: `${URL_OF_CHECK}-loud` };

    /**
     * This function runs passes of an instance, one in each minute, and gives the pings of each check in the last pass. The
     * last pass is after the time that makes a send overdue.
     */
    async function stuck(config: AlertConfig, webhook: number, push?: Partial<InstanceOptions>) {
      const fetch: WebhookFetch = async () => ({ status: webhook, text: async () => "", headers: { get: () => null } });
      const { instance, clock } = open(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: SECRET }), config, 0, TEST_FETCH_LIMIT, { webhook: fetch, ...push });
      const wall: WallClock = { time: "wall", now: () => clock.now(), after: (ms, run) => clock.after(ms, run) };
      let last: { first?: string; loud?: string } = {};
      const beats = pingTargets((key) => checks[key]).map((target) =>
        heartbeat({
          url: target.url,
          clock: wall,
          userAgent: "alerts-runtime (test)",
          successOnly: target.successOnly,
          ...pingReach(target, config),
          fetch: async (url) => {
            last[target.successOnly ? "loud" : "first"] = url;
            return { status: 200 };
          },
          onError: (message) => {
            throw new Error(message);
          },
        }),
      );
      for (let pass = 0; pass < 4; pass += 1) {
        last = {};
        const done = await finish(clock, instance.runtime.pass());
        for (const beat of beats) beat(done);
        await clock.advance(MINUTE);
      }
      return { instance, last };
    }

    it.each([401, 500])("keeps the loud check up and fails the first check, with the machine channel as data (status %i)", async (status) => {
      const { instance, last } = await stuck({ ...hooked(), ...MACHINE }, status);
      expect(last).toEqual({ first: `${URL_OF_CHECK}/fail`, loud: `${URL_OF_CHECK}-loud` });
      // The health tells the stuck sends, also with `down` false. The text holds no address, no person and no message.
      const health = instance.health();
      expect(healthPayloadSchema.safeParse(JSON.parse(JSON.stringify(health))).success).toBe(true);
      const [push, hook] = [pushover, WEBHOOK_CHANNEL].map((id) => health.channels.find((entry) => entry.channel === id));
      expect(push).toMatchObject({ reach: "person" });
      expect(push).not.toHaveProperty("overdue");
      expect(hook).toMatchObject({ reach: "machine", overdue: { sends: 1 } });
      expect(hook?.overdue?.text).toMatch(/^1 send is overdue\. The oldest is \d+ minutes after its due time\.$/u);
    });

    it("stops the success pings with no stated reach", async () => {
      const { instance, last } = await stuck(hooked(), 401);
      expect(last).toEqual({ first: `${URL_OF_CHECK}/fail` });
      expect(instance.health().channels.find((entry) => entry.channel === WEBHOOK_CHANNEL)).toMatchObject({ reach: "person" });
    });

    it("stops the success pings while the push channel is stuck, also with the machine channel as data", async () => {
      const { last } = await stuck({ ...hooked(), ...MACHINE }, 204, { pushover: async () => ({ status: 500, text: async () => "", headers: { get: () => null } }) });
      expect(last).toEqual({ first: `${URL_OF_CHECK}/fail` });
    });

    it("gives the machine channels to the loud check only, and gives none for a config with no reach", () => {
      const [first, loud] = pingTargets((key) => checks[key]);
      const config = { channelReach: { [WEBHOOK_CHANNEL]: "machine", [pushover]: "person" } } as const;
      expect(pingReach(first!, config)).toEqual({});
      expect(pingReach(loud!, config)).toEqual({ machineChannels: [WEBHOOK_CHANNEL] });
      expect(pingReach(loud!, {})).toEqual({ machineChannels: [] });
    });

    it("does not start with a push channel as a machine channel, or with a name that is no channel", () => {
      const start = (channelReach: AlertConfig["channelReach"]) => messageOf(() => open(store(SECRETS), { ...hooked(false), channelReach: channelReach! }));
      expect(start({ [pushover]: "machine" })).toContain("The field channelReach gives the channel pushover the reach machine, and the channel reaches a person.");
      expect(start({ "web-hook": "machine" })).toContain("The field channelReach names the channel web-hook, and the instance has no such channel.");
    });
  });

  it("does not start with the key and no fetch of the channel", () => {
    expect(messageOf(() => open(store({ ...SECRETS, [WEBHOOK_SECRET_KEY]: SECRET }), hooked()))).toContain("the instance has no fetch for it");
  });
});

describe("the email channel of the instance", () => {
  // Made-up values of the reserved domains example.com and .test (RFC 2606). No real account has them.
  const READER = "alert.reader@example.com";
  const PASSWORD = "app-password-value";
  const KEYS = { [EMAIL_KEYS.host]: "smtp.example.test", [EMAIL_KEYS.user]: "alerts.sender@example.com", [EMAIL_KEYS.password]: PASSWORD };
  // Each policy sends the alert as an email at once, next to the Pushover message. The reader agreed before the test.
  const mailed = (listed = true): AlertConfig => ({
    ...CONFIG,
    contacts: [...CONFIG.contacts, { person, channel: EMAIL_CHANNEL, address: { address: READER } }],
    optIn: listed ? [{ email: READER.toUpperCase(), at: "2026-11-01T00:00:00Z", way: "written", words: "email-consent/1" }] : [],
    policies: CONFIG.policies.map((entry) => ({ ...entry, steps: [...entry.steps, { channel: EMAIL_CHANNEL, at: 0 }] })),
  });

  /** A fake mail server. It keeps the connection and each raw message, and it accepts each message. */
  function mailServer() {
    const connections: SmtpConnection[] = [];
    const sent: EmailRaw[] = [];
    const email = (connection: SmtpConnection): EmailTransport => {
      connections.push(connection);
      return async (raw) => {
        sent.push(raw);
        return { accepted: raw.envelope.to, rejected: [] };
      };
    };
    return { email, connections, sent };
  }

  it("sends the alert as one email to the address on the opt-in list, from the sender account of the keys", async () => {
    const mail = mailServer();
    const { instance, clock, server } = open(store({ ...SECRETS, ...KEYS }), mailed(), undefined, undefined, { email: mail.email });
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.delivery?.sent).toHaveLength(2);
    expect(server.calls).toHaveLength(1);
    expect(mail.connections).toEqual([{ host: "smtp.example.test", port: 465, secure: true, user: "alerts.sender@example.com", password: PASSWORD }]);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.envelope).toEqual({ from: "alerts.sender@example.com", to: [READER] });
    expect(mail.sent[0]?.text).toContain("Flood Warning");
  });

  it("has a sender on the channel only with all the keys, and a problem names keys and no value", () => {
    expect(instanceSenders(store({ ...SECRETS, ...KEYS }))).toContain(EMAIL_CHANNEL);
    expect(instanceSenders(store(SECRETS))).not.toContain(EMAIL_CHANNEL);
    expect(emailSetup(store(SECRETS))).toEqual({ tag: "ok", value: undefined });
    expect(emailSetup(store({ ...KEYS, [EMAIL_KEYS.port]: "587" }))).toMatchObject({ tag: "ok", value: { port: 587, secure: false } });
    const problems = (secrets: Record<string, string>): string => {
      const setup = emailSetup(store(secrets));
      return setup.tag === "err" ? setup.error.join(" ") : "";
    };
    expect(problems({ [EMAIL_KEYS.password]: PASSWORD })).toBe(`The secret store has some keys of the email channel, and it has no value for ${EMAIL_KEYS.host}, ${EMAIL_KEYS.user}. Give all the keys, or none.`);
    expect(problems({ ...KEYS, [EMAIL_KEYS.port]: "25x" })).toContain(`The value of ${EMAIL_KEYS.port} is not a port`);
    expect(problems({ ...KEYS, [EMAIL_KEYS.port]: "70000" })).toContain(`The value of ${EMAIL_KEYS.port} is not a port`);
    expect(problems({ ...KEYS, [EMAIL_KEYS.user]: "no-address" })).toContain(`The value of ${EMAIL_KEYS.user} is not an email address.`);
    expect(problems({ [EMAIL_KEYS.password]: PASSWORD })).not.toContain(PASSWORD);
  });

  it("does not start with some keys and not all, or with a step on the channel and no keys", () => {
    const half = messageOf(() => open(store({ ...SECRETS, [EMAIL_KEYS.password]: PASSWORD }), mailed(), undefined, undefined, { email: mailServer().email }));
    expect(half).toContain("The secret store has some keys of the email channel");
    expect(half).not.toContain(PASSWORD);
    expect(messageOf(() => open(store(SECRETS), mailed()))).toContain(`uses the channel ${EMAIL_CHANNEL}, and the instance has no sender on it.`);
  });

  it("does not start with an address of the channel that is not on the opt-in list", () => {
    expect(messageOf(() => open(store({ ...SECRETS, ...KEYS }), mailed(false), undefined, undefined, { email: mailServer().email }))).toContain("opt-in");
  });
});

describe("the sounder channel of the instance (AL-41)", () => {
  // A made-up program. A test looks for its arguments in each problem.
  const SOUND = ["beep-tool", "--private-arg"];
  // One sound for each level. Thus the play ends after the first sound, and no timer stays after a test.
  const ONE = { "life-safety": 1, urgent: 1, notice: 1, digest: 1 } as const;
  const SOUNDER: CopySounder = { devices: { desk: { sound: SOUND } }, sounds: ONE };
  const SOUNDING: CopySettings = { ...ONLY_COPY, sounder: SOUNDER };
  // Each policy sends the alert to the sounder at once, next to the Pushover message.
  const sounded = (steps = true): AlertConfig => ({
    ...CONFIG,
    contacts: [...CONFIG.contacts, { person, channel: SOUNDER_CHANNEL, address: { device: "desk" } }],
    policies: steps ? CONFIG.policies.map((entry) => ({ ...entry, steps: [...entry.steps, { channel: SOUNDER_CHANNEL, at: 0 }] })) : CONFIG.policies,
  });

  /** A fake runner of the programs. Each program ends with the exit code 0. */
  function runner() {
    const runs: (readonly string[])[] = [];
    const run: CommandRunner = async (argv) => {
      runs.push(argv);
      return { exitCode: 0 };
    };
    return { run, runs };
  }

  it("makes the sound of the device of the copy for an alert, with the program of copy.json", async () => {
    const sounds = runner();
    const { instance, clock } = open(store(SECRETS), sounded(), undefined, undefined, { copy: SOUNDING, sounderRunner: sounds.run });
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.delivery?.sent.map((sent) => sent.channel)).toContain(SOUNDER_CHANNEL);
    expect(sounds.runs).toEqual([SOUND]);
  });

  it("has a sender on the channel only for a copy with the field sounder", () => {
    expect(instanceSenders(store(SECRETS), SOUNDING)).toContain(SOUNDER_CHANNEL);
    expect(instanceSenders(store(SECRETS))).not.toContain(SOUNDER_CHANNEL);
    expect(sounderOptions(ONLY_COPY, runner().run)).toBeUndefined();
    expect(Object.keys(sounderOptions(SOUNDING, runner().run)?.sounders ?? {})).toEqual(["desk"]);
  });

  it("does not start with a bad field sounder, and no message holds a program or an argument", () => {
    const bad: CopySettings = { ...ONLY_COPY, sounder: { devices: { "Bad Name": { sound: SOUND } } } };
    const message = messageOf(() => open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { copy: bad, sounderRunner: runner().run }));
    expect(message).toContain("The file copy.json: the field sounder:");
    for (const arg of SOUND) expect(message).not.toContain(arg);
    expect(copySounderProblems({ ...CLOUD, leaveChannels: [SOUNDER_CHANNEL], sounder: SOUNDER })).toEqual([
      "The file copy.json: the copy has the field sounder, and its field leaveChannels names the channel sounder. Remove one of the two.",
    ]);
    expect(copySounderProblems(SOUNDING)).toEqual([]);
  });

  it("does not start with a step on the channel and no sounder, and starts when the copy leaves the channel", () => {
    expect(messageOf(() => open(store(SECRETS), sounded()))).toContain("uses the channel sounder, and the instance has no sender on it.");
    expect(() => open(store(SECRETS), sounded(false))).not.toThrow();
    expect(copySounderProblems({ ...CLOUD, leaveChannels: [SOUNDER_CHANNEL] })).toEqual([]);
  });
});

describe("the mesh channel of the instance (AL-41-wire)", () => {
  // Made-up programs. A test looks for their arguments in each problem.
  const SEND = ["mesh-send-tool", "--private-send"];
  const LISTEN = ["mesh-listen-tool", "--private-listen"];
  // Each level sounds. Thus the test does not depend on the level of the recorded alert.
  const MESH: CopyMesh = { node: "bed-node", send: SEND, listen: LISTEN, levels: ["digest", "notice", "urgent", "life-safety"] };
  const MESHED: CopySettings = { ...ONLY_COPY, mesh: MESH };
  // Each policy sends the alert to the bed node at once, next to the Pushover message.
  const meshed = (steps = true): AlertConfig => ({
    ...CONFIG,
    contacts: [...CONFIG.contacts, { person, channel: MESH_CHANNEL, address: {} }],
    policies: steps ? CONFIG.policies.map((entry) => ({ ...entry, steps: [...entry.steps, { channel: MESH_CHANNEL, at: 0 }] })) : CONFIG.policies,
  });

  /** Fake programs of the link: each send ends with the exit code 0, and the listen program gives no line. */
  function programs() {
    const sends: (readonly string[])[] = [];
    const listens: (readonly string[])[] = [];
    const run: LinkRunner = async (argv) => {
      sends.push(argv);
      return { exitCode: 0 };
    };
    const read: LineReader = async function* (argv) {
      listens.push(argv);
    };
    return { run, read, sends, listens };
  }

  it("writes an alarm frame with the program send of copy.json for an alert, and has a receiver worker", async () => {
    const link = programs();
    const { instance, clock } = open(store(SECRETS), meshed(), undefined, undefined, { copy: MESHED, meshPrograms: link });
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.delivery?.sent.map((sent) => sent.channel)).toContain(MESH_CHANNEL);
    // The channel writes the frame again on its backoff until the ack. Thus the first send is the frame of the alarm.
    expect(link.sends[0]?.slice(0, SEND.length)).toEqual(SEND);
    expect(link.sends[0]?.at(-1)).toMatch(/^M1 A /u);
    expect(instance.mesh).toBeDefined();
  });

  it("has a sender and a worker on the channel only for a copy with the field mesh", () => {
    expect(instanceSenders(store(SECRETS), MESHED)).toContain(MESH_CHANNEL);
    expect(instanceSenders(store(SECRETS))).not.toContain(MESH_CHANNEL);
    expect(meshLinkOptions(ONLY_COPY, programs())).toBeUndefined();
    expect(meshLinkOptions(MESHED, programs())?.node).toBe("bed-node");
    expect(open(store(SECRETS)).instance.mesh).toBeUndefined();
  });

  it("does not start with a bad field mesh, and no message holds a program or an argument", () => {
    const bad: CopySettings = { ...ONLY_COPY, mesh: { ...MESH, node: "Bad Node" } };
    const message = messageOf(() => open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { copy: bad, meshPrograms: programs() }));
    expect(message).toContain("The file copy.json: the field mesh:");
    for (const arg of [...SEND, ...LISTEN]) expect(message).not.toContain(arg);
    expect(copyMeshProblems({ ...ONLY_COPY, mesh: { ...MESH, send: [""] } })).toEqual(["The file copy.json: the field mesh: a program of the link is empty."]);
    expect(copyMeshProblems({ ...CLOUD, leaveChannels: [MESH_CHANNEL], mesh: MESH })).toEqual([
      "The file copy.json: the copy has the field mesh, and its field leaveChannels names the channel mesh. Remove one of the two.",
    ]);
    expect(copyMeshProblems(MESHED)).toEqual([]);
  });

  it("does not start with a step on the channel and no field mesh, and starts when the copy leaves the channel", () => {
    expect(messageOf(() => open(store(SECRETS), meshed()))).toContain("uses the channel mesh, and the instance has no sender on it.");
    expect(() => open(store(SECRETS), meshed(false))).not.toThrow();
    expect(copyMeshProblems({ ...CLOUD, leaveChannels: [MESH_CHANNEL] })).toEqual([]);
  });
});

describe("the Twilio call channel of the instance", () => {
  const call = "twilio-call" as ChannelId;
  // Fake keys and fake numbers: the country code +999 has no country. A test looks for the values in each problem.
  const TWILIO = {
    TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`,
    TWILIO_API_KEY_SID: `SK${"1".repeat(32)}`,
    TWILIO_API_KEY_SECRET: "s".repeat(32),
    TWILIO_FROM: "+99900000001",
    PHONE: "+99900000002",
  };
  const SPEND: SpendConfig = { provider: "provider:twilio", monthlyUsd: 10, reserveUsd: 3, floor: 5, timeZone: "America/Chicago" };
  // Each policy calls the person at once, next to the Pushover message.
  const calling = (spend?: readonly SpendConfig[]): AlertConfig => ({
    ...CONFIG,
    contacts: [...CONFIG.contacts, { person, channel: call, address: { to: { secret: "PHONE" } } }],
    policies: CONFIG.policies.map((entry) => ({ ...entry, steps: [...entry.steps, { channel: call, at: 0 }] })),
    ...(spend === undefined ? {} : { spend }),
  });

  /** A fake Twilio server. It accepts each call and each text, and it gives a balance of 12.50 US dollars. */
  function twilioServer() {
    const calls: Array<{ url: string; method: string; authorization: string | undefined; fields: Record<string, string> }> = [];
    const fetch: TwilioFetch = async (url, init) => {
      calls.push({ url, method: init.method, authorization: init.headers["authorization"], fields: Object.fromEntries(new URLSearchParams(init.body ?? "")) });
      const body = url.endsWith("/Balance.json")
        ? { balance: "12.50", currency: "USD" }
        : url.endsWith("/Messages.json")
          ? { sid: `SM${"b".repeat(32)}`, status: "queued" }
          : { sid: `CA${"a".repeat(32)}`, status: "queued" };
      return { status: url.endsWith("/Calls.json") || url.endsWith("/Messages.json") ? 201 : 200, text: async () => JSON.stringify(body), headers: { get: () => null } };
    };
    const posts = (resource: string) => calls.filter((entry) => entry.method === "POST" && entry.url.endsWith(resource));
    return { fetch, calls, made: () => posts("/Calls.json"), texts: () => posts("/Messages.json") };
  }

  it("takes a drill of the call path only with the switch callAck, and asks for no key before a deploy of the Functions", async () => {
    const base = calling([SPEND]);
    const person0 = base.people[0]!;
    const watch = { ...person0.watch, subjects: [...(person0.watch.subjects ?? []), { system: DRILL_SUBJECT }] };
    const drill = { id: "call-weekly", person, path: { kind: "channel" as const, channel: call }, every: 6 * 24 * 3_600_000, window: { zone: "America/Chicago", start: "11:00", end: "17:00", days: [6] }, ackWithin: 30 * 60_000 };
    const config: AlertConfig = { ...base, people: [{ ...person0, watch }, ...base.people.slice(1)], drills: [drill], outage: { people: [{ person, chain: { steps: [call] } }] } };
    const secrets = store({ ...SECRETS, ...TWILIO, OUTAGE_TOKEN: "t".repeat(64) });
    const more = (twilio: ReturnType<typeof twilioServer>) => ({ twilio: twilio.fetch, spendStore: memoryQuotaStore() });
    expect(messageOf(() => open(secrets, config, undefined, undefined, more(twilioServer())))).toContain("The drill call-weekly");
    const twilio = twilioServer();
    const { instance, clock } = open(secrets, { ...config, callAck: true }, undefined, undefined, more(twilio));
    await finish(clock, instance.runtime.pass());
    expect(twilio.made().length).toBeGreaterThan(0);
    for (const made of twilio.made()) {
      expect(made.fields["Twiml"]).toContain(CALL_LAST_SENTENCE);
      expect(made.fields["Twiml"]).not.toContain("<Gather");
    }
  });

  it("calls the person with the keys of the secrets, counts the call in the cap, and reads the balance", async () => {
    const twilio = twilioServer();
    const { instance, clock, server } = open(store({ ...SECRETS, ...TWILIO }), calling([SPEND]), undefined, undefined, { twilio: twilio.fetch, spendStore: memoryQuotaStore() });
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.delivery?.sent).toHaveLength(2);
    expect(server.calls).toHaveLength(1);
    const [made] = twilio.made();
    expect(twilio.made()).toHaveLength(1);
    expect(made?.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO.TWILIO_ACCOUNT_SID}/Calls.json`);
    expect(made?.fields).toMatchObject({ To: TWILIO.PHONE, From: TWILIO.TWILIO_FROM, MachineDetection: "Enable" });
    expect(made?.fields["Twiml"]).toContain("Flood Warning");
    // The API key signs each request, not the account SID.
    expect(made?.authorization).toBe(`Basic ${btoa(`${TWILIO.TWILIO_API_KEY_SID}:${TWILIO.TWILIO_API_KEY_SECRET}`)}`);
    // The cap is 10 US dollars with a reserve of 3, in cents. One call takes 4 cents.
    expect(instance.quotas()).toContainEqual({ channel: call, limit: 1_000, reserve: 300, used: 4, unit: "cents", resetAt: expect.any(Number) });
    expect(twilio.calls.filter((entry) => entry.method === "GET" && entry.url.endsWith("/Balance.json"))).toHaveLength(1);
    expect(instance.balances.map((watch) => [watch.provider, watch.balance()?.read?.balance, watch.balance()?.floors])).toEqual([["provider:twilio", 12.5, [5]]]);
    // The use reads have the cost of the call of this copy (AL-91). The fake server gives no usage, thus the account has no read.
    expect(instance.useReads?.()).toEqual([{ part: "meter:twilio-only", source: "count", amount: 0.04, date: "2026-11-14" }]);
  });

  it("calls from a copy with rank 1 one rank floor after its push, also with no rank delay at the level (AL-15)", async () => {
    const twilio = twilioServer();
    const noDelay: AlertConfig = { ...calling([SPEND]), rankDelay: { digest: 0, notice: 0, urgent: 0, "life-safety": 0 } };
    const { instance, clock, server } = open(store({ ...SECRETS, ...TWILIO }), noDelay, undefined, undefined, { twilio: twilio.fetch, spendStore: memoryQuotaStore(), copy: CLOUD });
    const first = await finish(clock, instance.runtime.pass());
    // The push goes at once. The call waits for the call of rank 0.
    expect(server.calls).toHaveLength(1);
    expect(twilio.made()).toEqual([]);
    const route = first.delivery?.routes[0];
    expect(route?.plan.wakeAt).toBe((route?.plan.start ?? 0) + RANK_FLOOR);
    await clock.advance(RANK_FLOOR);
    await finish(clock, instance.runtime.pass());
    expect(twilio.made()).toHaveLength(1);
    expect(server.calls).toHaveLength(1);
  });

  it("takes the rank floor of the configuration", async () => {
    const twilio = twilioServer();
    const floor: AlertConfig = { ...calling([SPEND]), rankDelay: { digest: 0, notice: 0, urgent: 0, "life-safety": 0 }, rankFloor: 45_000 };
    const { instance, clock } = open(store({ ...SECRETS, ...TWILIO }), floor, undefined, undefined, { twilio: twilio.fetch, spendStore: memoryQuotaStore(), copy: CLOUD });
    const first = await finish(clock, instance.runtime.pass());
    const route = first.delivery?.routes[0];
    expect(route?.plan.wakeAt).toBe((route?.plan.start ?? 0) + 45_000);
    expect(twilio.made()).toEqual([]);
  });

  it("keeps the reserve of the cap for life-safety: a call below life-safety in the reserve does not go", async () => {
    const twilio = twilioServer();
    const spendStore = memoryQuotaStore();
    // An earlier run used 700 of the 1000 cents. The last 300 cents are the reserve.
    spendGates(spendQuota({ name: "Twilio spend", ...SPEND }), { key: "provider:twilio:spend", store: spendStore, now: () => T0 }).gate.take(700);
    const { instance, clock, server } = open(store({ ...SECRETS, ...TWILIO }), calling([SPEND]), undefined, undefined, { twilio: twilio.fetch, spendStore });
    const pass = await finish(clock, instance.runtime.pass());
    expect(server.calls).toHaveLength(1);
    expect(twilio.made()).toEqual([]);
    expect(pass.delivery?.failures.map((failure) => [failure.channel, failure.kind])).toEqual([[call, "reserved"]]);
    expect(instance.quotas().find((quota) => quota.channel === call)?.used).toBe(700);
  });

  describe("the text channel", () => {
    const text = "twilio-text" as ChannelId;
    // A fake number of the texts. The number of a real sender needs a registration at Twilio.
    const TEXTS = { ...TWILIO, TWILIO_TEXT_FROM: "+99900000003" };
    // Each policy texts the person at once, next to the Pushover message.
    const texting = (spend?: readonly SpendConfig[]): AlertConfig => ({
      ...CONFIG,
      contacts: [...CONFIG.contacts, { person, channel: text, address: { to: { secret: "PHONE" } } }],
      // The person agreed to the texts before the start of the test.
      optIn: [{ number: { secret: "PHONE" }, at: "2026-11-01T00:00:00Z", way: "written", words: "texts-consent/1" }],
      policies: CONFIG.policies.map((entry) => ({ ...entry, steps: [...entry.steps, { channel: text, at: 0 }] })),
      ...(spend === undefined ? {} : { spend }),
    });

    it("texts the person from the number of the texts, counts the text in the cap of the calls, and watches one balance", async () => {
      const twilio = twilioServer();
      const { instance, clock, server } = open(store({ ...SECRETS, ...TEXTS }), texting([SPEND]), undefined, undefined, { twilio: twilio.fetch, spendStore: memoryQuotaStore() });
      const pass = await finish(clock, instance.runtime.pass());
      expect(pass.delivery?.sent).toHaveLength(2);
      expect(server.calls).toHaveLength(1);
      expect(twilio.made()).toEqual([]);
      const [sent] = twilio.texts();
      expect(twilio.texts()).toHaveLength(1);
      expect(sent?.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO.TWILIO_ACCOUNT_SID}/Messages.json`);
      expect(sent?.fields).toMatchObject({ To: TWILIO.PHONE, From: TEXTS.TWILIO_TEXT_FROM });
      expect(sent?.fields["Body"]).toContain("Flood Warning");
      expect([...(sent?.fields["Body"] ?? "")].length).toBeLessThanOrEqual(160);
      expect(sent?.authorization).toBe(`Basic ${btoa(`${TWILIO.TWILIO_API_KEY_SID}:${TWILIO.TWILIO_API_KEY_SECRET}`)}`);
      // The text takes 4 cents from the one cap of the account. The quota of the text is the quota of the calls.
      expect(instance.quotas()).toContainEqual({ channel: call, limit: 1_000, reserve: 300, used: 4, unit: "cents", resetAt: expect.any(Number) });
      expect(instance.quotas().map((quota) => quota.channel)).not.toContain(text);
      expect(instance.balances.map((watch) => watch.provider)).toEqual(["provider:twilio"]);
      // The own count of the copy has the text too (AL-91).
      expect(instance.useReads?.().map((read) => [read.part, read.amount])).toEqual([["meter:twilio-only", 0.04]]);
    });

    it("does not start with a text step and no number of the texts, a number of a bad form, a number with no keys, no cap, or no opt-in", () => {
      const more = () => ({ twilio: twilioServer().fetch, spendStore: memoryQuotaStore() });
      const noFrom = messageOf(() => open(store({ ...SECRETS, ...TWILIO }), texting([SPEND]), undefined, undefined, more()));
      expect(noFrom).toContain("uses the channel twilio-text, and the instance has no sender on it.");
      const badFrom = messageOf(() => open(store({ ...SECRETS, ...TWILIO, TWILIO_TEXT_FROM: "+1-bad-value" }), texting([SPEND]), undefined, undefined, more()));
      expect(badFrom).toContain("The keys of Twilio have a problem: The number that texts is not a phone number in E.164 form.");
      const alone = messageOf(() => open(store({ ...SECRETS, TWILIO_TEXT_FROM: TEXTS.TWILIO_TEXT_FROM })));
      expect(alone).toContain("The secret store has a value for TWILIO_TEXT_FROM, and no keys of Twilio.");
      const noCap = messageOf(() => open(store({ ...SECRETS, ...TEXTS }), texting(), undefined, undefined, more()));
      expect(noCap).toContain("The channel twilio-text costs money, and the configuration has no spend entry for its provider.");
      const noOptIn = messageOf(() => open(store({ ...SECRETS, ...TEXTS }), { ...texting([SPEND]), optIn: [] }, undefined, undefined, more()));
      expect(noOptIn).toContain(`The field to of the contact of ${person} on twilio-text is not on the opt-in list. The channel sends nothing to it.`);
      for (const problem of [noFrom, badFrom, alone, noCap, noOptIn]) expect(problem).not.toMatch(/bad-value|s{32}|0{32}|1{32}|\+999/u);
      // With the number of the texts and no step on the channel, the instance starts.
      expect(() => open(store({ ...SECRETS, ...TEXTS }), CONFIG, undefined, undefined, more())).not.toThrow();
    });

    it("gives the number of the texts in the setup of Twilio, so the outage call gets it too", () => {
      const setup = twilioSetup(store({ ...SECRETS, ...TEXTS }));
      expect(setup).toEqual({ tag: "ok", value: expect.objectContaining({ from: TWILIO.TWILIO_FROM, textFrom: TEXTS.TWILIO_TEXT_FROM }) });
      expect(twilioSetup(store({ ...SECRETS, ...TWILIO }))).toEqual({ tag: "ok", value: expect.not.objectContaining({ textFrom: expect.anything() }) });
    });
  });

  it("makes no call channel without the keys, and the heartbeat has only the Pushover quota", () => {
    const gate = quotaGate(PUSHOVER_QUOTA, { key: "pushover:app", now: () => T0 });
    const { instance } = open(undefined, undefined, undefined, undefined, { pushoverQuota: gate });
    expect(instance.quotas().map((quota) => quota.channel)).toEqual([pushover]);
    expect(instance.balances).toEqual([]);
  });

  it("makes one watch for each limit of GitHub with the token, and does not start without the token (AL-111)", () => {
    const limit = { id: "github:example/actions", provider: "provider:github", title: "GitHub Actions", accountKind: "organization", account: "example", products: ["actions"] } as const;
    const config: AlertConfig = { ...CONFIG, limits: [limit] };
    const { instance } = open(store({ ...SECRETS, GITHUB_BILLING_TOKEN: "test-token" }), config);
    expect(instance.uses.map((watch) => watch.id)).toEqual([limit.id]);
    // The health has the state of the reads of each limit, with no amount and no message.
    expect(instance.health().reads).toContainEqual({ what: `use of ${limit.id}`, at: null, failed: false, next: null });
    const problem = messageOf(() => open(store(SECRETS), config));
    expect(problem).toContain(`The watch of the limit ${limit.id} needs a token in the key GITHUB_BILLING_TOKEN, and the secret store has no value for it.`);
    expect(open().instance.uses).toEqual([]);
  });

  it("makes the watch of the joint down time only with the key of the API and the loud check (AL-148)", () => {
    // Made-up values. The fake transport answers no request, and the test starts no pass.
    const keys = { HEALTHCHECKS_API_KEY: "key-test-0000", HEALTHCHECKS_LOUD_PING_URL: "https://hc-ping.com/00000000-0000-4000-8000-000000000001" };
    const checks: Transport = async () => ({ status: 401, statusText: "Unauthorized", headers: {}, body: "" });
    const { instance } = open(store({ ...SECRETS, ...keys }), undefined, undefined, undefined, { checks });
    expect(instance.joint).toBeDefined();
    // The health has the state of the reads, with no sum and no message.
    expect(instance.health().reads).toContainEqual({ what: "joint down time", at: null, failed: false, next: null });
    expect(open(store({ ...SECRETS, HEALTHCHECKS_API_KEY: keys.HEALTHCHECKS_API_KEY })).instance.joint).toBeUndefined();
    expect(open(store({ ...SECRETS, HEALTHCHECKS_LOUD_PING_URL: keys.HEALTHCHECKS_LOUD_PING_URL })).instance.joint).toBeUndefined();
  });

  it("makes the drift watch only with the field drift of the settings of the copy (AL-139)", () => {
    // The fake runner starts no program, and the test starts no pass.
    const driftRunner = async () => ({ exitCode: 0, stdout: "" });
    const drift = { commands: [{ name: "host-a", kind: "setup", argv: ["check-host"] }] } as const;
    const { instance } = open(store(SECRETS), CONFIG, undefined, undefined, { copy: { ...ONLY_COPY, drift }, driftRunner });
    expect(instance.drift).toBeDefined();
    // The health has the state of the reads of each check, with no change and no message.
    expect(instance.health().reads).toContainEqual({ what: "drift of host-a", at: null, failed: false, next: null });
    expect(open().instance.drift).toBeUndefined();
    // A mirror takes the configuration of another copy. A copy with no checks of its own makes no watch, with each other field of the configuration.
    const mirror: CopySettings = { ...CLOUD, configFrom: "home" };
    const exchange = { call: async () => Promise.reject(new Error("The copy is down.")), configHash: "hash-1" };
    expect(open(store(SECRETS), { ...CONFIG, throttle: {} }, undefined, undefined, { copy: mirror, exchange, driftRunner }).instance.drift).toBeUndefined();
    expect(open(store(SECRETS), CONFIG, undefined, undefined, { copy: { ...mirror, drift }, exchange, driftRunner }).instance.drift).toBeDefined();
  });

  it("makes the drift watch with the commit of the stage too, for the age of the code", () => {
    const { instance } = open(store(SECRETS), CONFIG, undefined, undefined, { codeCommit: "0123456789abcdef0123456789abcdef01234567" });
    expect(instance.health().reads).toContainEqual({ what: "drift of commits-behind-main", at: null, failed: false, next: null });
  });

  it("reads and keeps a status page with no history only when the entry gives its settings", () => {
    const reports = { state: () => undefined, add: () => undefined };
    const line = { what: "kept reports of status.hetzner.com", at: null, failed: false, next: null };
    expect(open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { keptReports: { pages: KEPT_PAGES, reports } }).instance.health().reads).toContainEqual(line);
    expect(open().instance.health().reads).not.toContainEqual(line);
  });

  it("makes the billing watch only for a peer with the field billing, and the watches of the copies carry its reads (AL-70)", () => {
    // The fake runner and the fake exchange start no program and no call, and the test starts no pass.
    const billingRunner = async () => ({ exitCode: 0, stdout: '{"enabled":false}' });
    const exchange = { call: async () => Promise.reject(new Error("The copy is down.")), configHash: "hash-1" };
    const billing = { argv: ["cloudctl", "billing"], field: "enabled", stoppedWhen: [false] };
    const copy: CopySettings = { ...CLOUD, peers: [{ id: "home", url: "http://home.example:4751", billing }] };
    const { instance } = open(store(SECRETS), CONFIG, undefined, undefined, { copy, exchange, billingRunner });
    expect(instance.billing).toBeDefined();
    expect(instance.billing?.watches().map((watch) => watch.copy)).toEqual(["home"]);
    // The health has the state of the reads of each copy, with no state and no message.
    expect(instance.health().reads).toContainEqual({ what: "billing of home", at: null, failed: false, next: null });
    expect(open(store(SECRETS), CONFIG, undefined, undefined, { copy: CLOUD, exchange, billingRunner }).instance.billing).toBeUndefined();
    expect(open(store(SECRETS), CONFIG, undefined, undefined, { copy, billingRunner }).instance.billing).toBeUndefined();
  });

  it("does not start with some keys of Twilio, a key of a bad form, or a call with no cap, and no problem holds a value", () => {
    const keys = (extra: Readonly<Record<string, string>>): SecretLookup => store({ ...SECRETS, ...TWILIO, ...extra });
    const partial = messageOf(() => open(keys({ TWILIO_API_KEY_SECRET: "" }), calling([SPEND])));
    expect(partial).toContain("it has no value for TWILIO_API_KEY_SECRET. Give all the keys, or none.");
    const badAccount = messageOf(() => open(keys({ TWILIO_ACCOUNT_SID: "AC-bad-value" }), calling([SPEND])));
    expect(badAccount).toContain("The keys of Twilio have a problem: The account SID is not AC and 32 hexadecimal digits.");
    const badKey = messageOf(() => open(keys({ TWILIO_API_KEY_SID: "SK-bad-value" }), calling([SPEND])));
    expect(badKey).toContain("The API key SID is not SK and 32 hexadecimal digits.");
    const badFrom = messageOf(() => open(keys({ TWILIO_FROM: "+1-bad-value" }), calling([SPEND])));
    expect(badFrom).toContain("The number that calls is not a phone number in E.164 form.");
    const noCap = messageOf(() => open(keys({}), calling()));
    expect(noCap).toContain("The channel twilio-call costs money, and the configuration has no spend entry for its provider.");
    for (const problem of [partial, badAccount, badKey, badFrom, noCap]) expect(problem).not.toMatch(/bad-value|s{32}|0{32}|1{32}|\+999/);
    // With the keys and no step on the channel, no cap is needed.
    expect(() => open(keys({}), CONFIG, undefined, undefined, { twilio: twilioServer().fetch })).not.toThrow();
  });

  it("needs the fetch of the channel and the store of the cap from the entry", () => {
    const keys = store({ ...SECRETS, ...TWILIO });
    expect(messageOf(() => open(keys, calling([SPEND]), undefined, undefined, { spendStore: memoryQuotaStore() }))).toContain("no fetch for the call channel");
    expect(messageOf(() => open(keys, calling([SPEND]), undefined, undefined, { twilio: twilioServer().fetch }))).toContain("no store for its count");
  });

  it("makes the worker of the deploy of the outage call, bound by the pass limit, and its problems hold no value", () => {
    const config: AlertConfig = { ...calling([SPEND]), outage: { people: [{ person, chain: { steps: [call, call] } }] } };
    const keys = (extra: Readonly<Record<string, string>> = {}): SecretLookup => store({ ...SECRETS, ...TWILIO, OUTAGE_TOKEN: "o".repeat(40), ...extra });
    const more = () => ({ twilio: twilioServer().fetch, spendStore: memoryQuotaStore() });
    const { instance } = open(keys(), config, undefined, undefined, more());
    expect(instance.outage?.state()).toEqual({ state: "pending" });
    expect(instance.outage?.worker.knobs.unit_processing_time).toEqual({ value: instance.loop.times.passLimit, unit: "ms" });
    // Without an outage call, the instance has no worker of the deploy.
    expect(open(keys(), calling([SPEND]), undefined, undefined, more()).instance.outage).toBeUndefined();
    const noToken = messageOf(() => open(keys({ OUTAGE_TOKEN: "" }), config, undefined, undefined, more()));
    expect(noToken).toContain("the secret store has no value for OUTAGE_TOKEN");
    const badToken = messageOf(() => open(keys({ OUTAGE_TOKEN: "bad-value" }), config, undefined, undefined, more()));
    expect(badToken).toContain("The value of OUTAGE_TOKEN is not 32 to 128");
    const noKeys = messageOf(() => open(store({ ...SECRETS, OUTAGE_TOKEN: "o".repeat(40), PHONE: TWILIO.PHONE }), config));
    expect(noKeys).toContain("the secret store has no keys of Twilio that pass the check");
    for (const problem of [noToken, badToken, noKeys]) expect(problem).not.toMatch(/bad-value|o{40}|s{32}|\+999/u);
  });
});

describe("the NWWS-OI source of the instance", () => {
  // Fake keys of two accounts. A test looks for them in each message.
  const ACCOUNT_1 = { NWWS_OI_USER_1: "operator-one", NWWS_OI_PASSWORD_1: "password-one" };
  const ACCOUNT_2 = { NWWS_OI_USER_2: "operator-two", NWWS_OI_PASSWORD_2: "password-two" };
  const VALUES = [...Object.values(ACCOUNT_1), ...Object.values(ACCOUNT_2)];
  const SECOND: CopySettings = { ...ONLY_COPY, accounts: { nwws: 2 } };

  it("names the keys of each account, and only the stream has an account", () => {
    expect(nwwsKeys(1)).toEqual({ username: "NWWS_OI_USER_1", password: "NWWS_OI_PASSWORD_1" });
    expect(nwwsKeys(2)).toEqual({ username: "NWWS_OI_USER_2", password: "NWWS_OI_PASSWORD_2" });
    expect(ACCOUNT_SOURCES).toEqual([NWWS_DESCRIPTOR.id]);
  });

  it("adds the stream with the keys of account 1, fetches it in a pass, and ends its session at the close of the runtime", async () => {
    const fake = fakeSessions((session) => session.join());
    const { instance, clock } = open(store({ ...SECRETS, ...ACCOUNT_1 }), CONFIG, 0, TEST_FETCH_LIMIT, { nwwsOpen: fake.open });
    expect(instance.runtime.config.sources.map((source) => source.id)).toEqual([...INSTANCE_SOURCES.map((source) => source.id), NWWS_DESCRIPTOR.id]);
    // The first fetch opens the session, not the start.
    expect(fake.sessions).toHaveLength(0);
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).toContain(NWWS_DESCRIPTOR.id);
    expect(fake.sessions).toHaveLength(1);
    expect(fake.last().options).toMatchObject({ username: "operator-one", password: "password-one" });
    expect(fake.last().closed).toBe(false);
    await instance.runtime.close();
    expect(fake.last().closed).toBe(true);
    await expect(instance.runtime.pass()).rejects.toThrow("The runtime is closed");
    expect(fake.sessions).toHaveLength(1);
  });

  it("uses the keys of the account of the copy", async () => {
    const fake = fakeSessions((session) => session.join());
    const { instance, clock } = open(store({ ...SECRETS, ...ACCOUNT_1, ...ACCOUNT_2 }), CONFIG, 0, TEST_FETCH_LIMIT, { nwwsOpen: fake.open, copy: SECOND });
    await finish(clock, instance.runtime.pass());
    expect(fake.last().options).toMatchObject({ username: "operator-two", password: "password-two" });
    await instance.runtime.close();
  });

  it("has no stream without the keys of account 1 and with no account in the copy", () => {
    const { instance } = open();
    expect(instance.runtime.config.sources.map((source) => source.id)).not.toContain(NWWS_DESCRIPTOR.id);
    expect(nwwsSetup(store(SECRETS))).toEqual({ tag: "ok", value: undefined });
    // The keys of account 2 alone give no stream to a copy with the default account.
    expect(nwwsSetup(store({ ...SECRETS, ...ACCOUNT_2 }))).toEqual({ tag: "ok", value: undefined });
  });

  it("does not start with one key of a pair, an account of the copy with no keys, or an account of a source with no account, and no problem holds a value", () => {
    const half = messageOf(() => open(store({ ...SECRETS, NWWS_OI_USER_1: "operator-one" })));
    expect(half).toContain("The secret store has one key of the NWWS-OI account 1, and it has no value for NWWS_OI_PASSWORD_1. Give the two keys, or none.");
    const noKeys = messageOf(() => open(store({ ...SECRETS, ...ACCOUNT_1 }), CONFIG, 0, TEST_FETCH_LIMIT, { copy: SECOND }));
    expect(noKeys).toContain("The file copy.json gives the NWWS-OI account 2 to this copy, and the secret store has no value for NWWS_OI_USER_2, NWWS_OI_PASSWORD_2.");
    const unknown = messageOf(() => open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { copy: { ...ONLY_COPY, accounts: { usgs: 1 } } }));
    expect(unknown).toContain("The file copy.json: the field accounts names the source usgs. Only these sources have an account: nwws.");
    for (const message of [half, noKeys, unknown]) for (const value of VALUES) expect(message).not.toContain(value);
  });

  it("checks the account of the copy before the start, as the start does", () => {
    const secret = store({ ...SECRETS, ...ACCOUNT_1 });
    const parsed = parseConfig(JSON.stringify(CONFIG), INSTANCE_CHANNELS, secret);
    if (parsed.tag === "err") throw new Error(parsed.error.join("\n"));
    const problem = "The file copy.json gives the NWWS-OI account 2 to this copy, and the secret store has no value for NWWS_OI_USER_2, NWWS_OI_PASSWORD_2.";
    expect(INSTANCE_CHECK.problems(parsed.value, secret)).toEqual([]);
    expect(instanceCheck(SECOND).problems(parsed.value, secret)).toEqual([problem]);
    expect(daemonCheck(SECOND).problems(parsed.value, secret)).toContain(problem);
    expect(instanceProblems(parsed.value, secret, INSTANCE_SOURCES, T0, SECOND)).toEqual([problem]);
  });

  it("keeps the times of the host: the stream makes only the cap of the retry shorter, thus the gap of the heartbeat stays a bound", () => {
    const { instance } = open(store({ ...SECRETS, ...ACCOUNT_1 }), CONFIG, 0, TEST_FETCH_LIMIT, { nwwsOpen: fakeSessions().open });
    expect(instance.loop.times).toEqual({ ...INSTANCE_TIMES, retryCap: NWWS_DESCRIPTOR.interval });
    expect(heartbeatGap(instance.loop.times)).toBeLessThan(heartbeatGap(INSTANCE_TIMES));
  });
});

describe("the weather radio of a copy", () => {
  const RADIO: CopySettings = { ...ONLY_COPY, weatherRadio: { frequency: 162_550_000, coverage: ["029095"] } };
  // A program that writes nothing and stops at a kill.
  const quiet = (stops: string[]): NonNullable<InstanceOptions["radioStart"]> => (command) => {
    const child = new EventEmitter();
    return Object.assign(child, {
      stdin: null,
      stdout: null,
      stderr: null,
      kill: () => {
        stops.push(command);
        return queueMicrotask(() => child.emit("exit", null, "SIGTERM")) === undefined;
      },
    });
  };

  it("adds the source with the field of copy.json, fetches it in a pass, and stops the two programs at the close of the runtime", async () => {
    const stops: string[] = [];
    const { instance, clock } = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { copy: RADIO, radioStart: quiet(stops) });
    expect(instance.runtime.config.sources.map((source) => source.id)).toEqual([...INSTANCE_SOURCES.map((source) => source.id), NWR_SOURCE]);
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).toContain(NWR_SOURCE);
    expect(stops).toEqual([]);
    await instance.runtime.close();
    expect(stops.toSorted()).toEqual(["multimon-ng", "rtl_fm"]);
  });

  it("has no source without the field, or when the copy leaves the source, and does not start with a wrong channel", () => {
    expect(open().instance.runtime.config.sources.map((source) => source.id)).not.toContain(NWR_SOURCE);
    const left = open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { copy: { ...CLOUD, ...RADIO, leaveSources: [NWR_SOURCE] } });
    expect(left.instance.runtime.config.sources.map((source) => source.id)).not.toContain(NWR_SOURCE);
    const wrong: CopySettings = { ...ONLY_COPY, weatherRadio: { frequency: 101_100_000, coverage: ["029095"] } };
    expect(messageOf(() => open(store(SECRETS), CONFIG, 0, TEST_FETCH_LIMIT, { copy: wrong }))).toContain("The file copy.json: the field weatherRadio: The frequency 101100000 Hz is not a channel");
  });
});

describe("the keys of the status check", () => {
  // Fake values only. The test looks for them in each problem.
  const KEY = "k".repeat(32);
  const URL_OF_CHECK = "https://hc-ping.com/00000000-0000-4000-8000-000000000000";

  it("gives the key of the management API and the ping URL of secrets.env", () => {
    expect(checksKeys({ text: `${CHECKS_KEY}=${KEY}\n${PING_URL_KEY}=${URL_OF_CHECK}\n` })).toEqual({ tag: "ok", value: { key: KEY, url: URL_OF_CHECK } });
  });

  it("gives the URL of the loud check when secrets.env has one, and no field for an empty value", () => {
    const loud = `${URL_OF_CHECK}-loud`;
    expect(checksKeys({ text: `${CHECKS_KEY}=${KEY}\n${PING_URL_KEY}=${URL_OF_CHECK}\n${LOUD_PING_URL_KEY}=${loud}\n` })).toEqual({
      tag: "ok",
      value: { key: KEY, url: URL_OF_CHECK, loudUrl: loud },
    });
    expect(checksKeys({ text: `${CHECKS_KEY}=${KEY}\n${PING_URL_KEY}=${URL_OF_CHECK}\n${LOUD_PING_URL_KEY}=\n` })).toEqual({ tag: "ok", value: { key: KEY, url: URL_OF_CHECK } });
  });

  it("gives the watches of the loud check and of the first check of the copy, with one key of the management API (AL-303)", () => {
    const loud = `${URL_OF_CHECK}-loud`;
    const clock = fakeClock(T0);
    const wall: WallClock = { time: "wall", now: () => clock.now(), after: (ms, run) => clock.after(ms, run) };
    const lookup = (values: Record<string, string>): Pick<InstanceOptions, "secret" | "checks" | "transport"> => ({ secret: (key) => values[key], transport: (() => Promise.reject(new Error("no fetch"))) as unknown as InstanceOptions["transport"] });
    const cloud = { ...ONLY_COPY, id: "cloud", pingKey: "CLOUD_PING_URL" };
    const all = checkWatches(lookup({ [CHECKS_KEY]: KEY, [LOUD_PING_URL_KEY]: loud, CLOUD_PING_URL: URL_OF_CHECK }), cloud, clock, wall);
    expect(all.joint?.health().what).toBe("joint down time");
    expect(all.copyCheck?.check).toBe("cloud");
    expect(all.copyCheck?.watch.health().what).toBe("up time of the copy cloud");
    // No key of the management API: no watch. No loud check: only the watch of the copy.
    expect(checkWatches(lookup({ [LOUD_PING_URL_KEY]: loud, CLOUD_PING_URL: URL_OF_CHECK }), cloud, clock, wall)).toEqual({});
    expect(Object.keys(checkWatches(lookup({ [CHECKS_KEY]: KEY, CLOUD_PING_URL: URL_OF_CHECK }), cloud, clock, wall))).toEqual(["copyCheck"]);
    // A copy with the id of the shared check gets no watch of its own: its events then mix with the events of the shared check.
    expect(Object.keys(checkWatches(lookup({ [CHECKS_KEY]: KEY, [LOUD_PING_URL_KEY]: loud, CLOUD_PING_URL: URL_OF_CHECK }), { ...cloud, id: "joint" }, clock, wall))).toEqual(["joint"]);
  });

  it("makes the group of the repeated ends only with another copy, the watch of the first check and the loud check", () => {
    const clock = fakeClock(T0);
    const wall: WallClock = { time: "wall", now: () => clock.now(), after: (ms, run) => clock.after(ms, run) };
    const cloud = { ...ONLY_COPY, id: "cloud", pingKey: "CLOUD_PING_URL" };
    const lookup = (values: Record<string, string>) => (key: string) => values[key];
    const transport = (() => Promise.reject(new Error("no fetch"))) as unknown as InstanceOptions["transport"];
    const values = { [CHECKS_KEY]: KEY, [LOUD_PING_URL_KEY]: `${URL_OF_CHECK}-loud`, CLOUD_PING_URL: URL_OF_CHECK };
    const { copyCheck } = checkWatches({ secret: lookup(values), transport }, cloud, clock, wall);
    const copies = { watches: () => [] };
    expect(firstCheckGroup(lookup(values), copyCheck, copies)).toBeDefined();
    expect(firstCheckGroup(lookup({ ...values, [LOUD_PING_URL_KEY]: "" }), copyCheck, copies)).toBeUndefined();
    expect(firstCheckGroup(lookup(values), undefined, copies)).toBeUndefined();
    expect(firstCheckGroup(lookup(values), copyCheck, undefined)).toBeUndefined();
    // The instance of a copy with an exchange has the group. The only copy has none, thus it pings as before.
    const keys = { ...SECRETS, [CHECKS_KEY]: KEY, [LOUD_PING_URL_KEY]: `${URL_OF_CHECK}-loud`, [pingKeyOf(CLOUD)]: URL_OF_CHECK };
    const exchange = { call: async () => Promise.reject(new Error("The copy is down.")), configHash: "hash-1" };
    expect(open(store(keys), CONFIG, undefined, undefined, { copy: CLOUD, exchange }).instance.endGroup).toBeDefined();
    expect(open(store({ ...keys, [PING_URL_KEY]: URL_OF_CHECK })).instance.endGroup).toBeUndefined();
  });

  it("gives the checks of the ledger of the gaps: only the checks whose flips are in the log, each with its wait after a start", () => {
    const cloud = { ...ONLY_COPY, id: "cloud", pingKey: "CLOUD_PING_URL" };
    const config = { channelReach: { [WEBHOOK_CHANNEL]: "machine" } } as const;
    const values: Record<string, string> = { [CHECKS_KEY]: KEY, [LOUD_PING_URL_KEY]: `${URL_OF_CHECK}-loud`, CLOUD_PING_URL: URL_OF_CHECK };
    const checksOf = (secrets: Record<string, string>, copy = cloud) => ledgerChecks((key) => secrets[key], pingTargets((key) => secrets[key], copy), copy, config);
    const loud = { check: "joint", settle: LOUD_STEADY, ignores: [WEBHOOK_CHANNEL] };
    expect(checksOf(values)).toEqual([{ check: "cloud", settle: 60 * 60_000 }, loud]);
    // With no loud check, the first check has no hold of its pings.
    expect(checksOf({ ...values, [LOUD_PING_URL_KEY]: "" })).toEqual([{ check: "cloud", settle: 0 }]);
    expect(checksOf(values, { ...cloud, id: "joint" })).toEqual([loud]);
    expect(checksOf({ ...values, [CHECKS_KEY]: "" })).toEqual([]);
  });

  it("gives the hold of the group of the repeated ends to the first check only, and never to the loud check", () => {
    const [first, loud] = pingTargets((key) => ({ [PING_URL_KEY]: URL_OF_CHECK, [LOUD_PING_URL_KEY]: `${URL_OF_CHECK}-loud` })[key]);
    expect(pingHold(first!, () => () => true).hold?.(T0, 0)).toBe(true);
    expect(pingHold(first!, () => undefined).hold?.(T0, 0)).toBe(false);
    expect(pingHold(loud!, () => () => true)).toEqual({});
  });

  it("gives the checks of the heartbeat: the check with each ping, then the loud check with only the success pings, and none for a missing or empty key", () => {
    const loud = `${URL_OF_CHECK}-loud`;
    const lookup = (values: Record<string, string>) => (key: string) => values[key];
    expect(pingTargets(lookup({ [LOUD_PING_URL_KEY]: loud, [PING_URL_KEY]: URL_OF_CHECK }))).toEqual([
      { key: PING_URL_KEY, url: URL_OF_CHECK, successOnly: false, steadyAfter: 0 },
      { key: LOUD_PING_URL_KEY, url: loud, successOnly: true, steadyAfter: LOUD_STEADY },
    ]);
    expect(pingTargets(lookup({ [PING_URL_KEY]: URL_OF_CHECK }))).toEqual([{ key: PING_URL_KEY, url: URL_OF_CHECK, successOnly: false, steadyAfter: 0 }]);
    expect(pingTargets(lookup({ [PING_URL_KEY]: URL_OF_CHECK, [LOUD_PING_URL_KEY]: "" }))).toEqual([{ key: PING_URL_KEY, url: URL_OF_CHECK, successOnly: false, steadyAfter: 0 }]);
    expect(pingTargets(lookup({ [LOUD_PING_URL_KEY]: loud }))).toEqual([{ key: LOUD_PING_URL_KEY, url: loud, successOnly: true, steadyAfter: LOUD_STEADY }]);
    expect(pingTargets(lookup({}))).toEqual([]);
  });

  it("gives a problem with no value and no path for a missing key, a bad line and a failed read", () => {
    const problems = [
      checksKeys({ text: `${CHECKS_KEY}=${KEY}\n` }),
      checksKeys({ text: `${CHECKS_KEY}=${KEY}\n${PING_URL_KEY}=\n` }),
      checksKeys({ text: `${CHECKS_KEY}=${KEY}\n${PING_URL_KEY}=${URL_OF_CHECK}\nnot a line\n` }),
      checksKeys({ code: "ENOENT" }),
    ].map((result) => (result.tag === "err" ? result.error.join(" ") : "ok"));
    expect(problems[0]).toBe(`The file secrets.env needs ${CHECKS_KEY} and ${PING_URL_KEY} for this check.`);
    expect(problems[1]).toBe(problems[0]);
    expect(problems[2]).toMatch(/^The file secrets\.env: /);
    expect(problems[3]).toBe("The file secrets.env cannot be read (ENOENT).");
    for (const problem of problems) {
      expect(problem).not.toContain(KEY);
      expect(problem).not.toContain(URL_OF_CHECK);
    }
  });
});

describe("the check of the instance", () => {
  const parse = (config: AlertConfig, secret: SecretLookup) => {
    const parsed = parseConfig(JSON.stringify(config), INSTANCE_CHECK.channels, secret);
    if (parsed.tag === "err") throw new Error(parsed.error.join("\n"));
    return parsed.value;
  };

  it("has the descriptors that the sources of the instance give", () => {
    const { instance } = open();
    expect(instance.runtime.config.sources).toEqual(INSTANCE_SOURCES);
  });

  it("finds each problem that stops the start, and no message holds a value of a secret", () => {
    // A place with a position gets the states near it (AL-17). Thus this place has no position.
    const { at: _at, ...place } = CONFIG.places[0]!;
    const uncovered: AlertConfig = { ...CONFIG, places: [{ ...place, codes: [{ system: "ugc", code: "GMZ550" }] }] };
    const bad = store({ ...SECRETS, PUSHOVER_APP_TOKEN: "bad-token-value" });
    const problems = INSTANCE_CHECK.problems(parse(uncovered, bad), bad);
    expect(problems).toEqual([expect.stringContaining("The value of PUSHOVER_APP_TOKEN is not a key of Pushover"), expect.stringContaining("No regional source covers the place place-1.")]);
    expect(problems.join("\n")).not.toMatch(/bad-token-value|bad-user-value/);
    expect(messageOf(() => open(bad, uncovered))).toContain(problems.join("\n- "));
  });

  it("finds no problem in a configuration that starts", () => {
    expect(instanceProblems(parse(CONFIG, store(SECRETS)), store(SECRETS), INSTANCE_SOURCES, 0)).toEqual([]);
  });

  it("counts the states near the position of a place with no code as its cover (AL-17)", () => {
    const fresh: AlertConfig = { ...CONFIG, places: [{ ...CONFIG.places[0]!, codes: [] }] };
    expect(instanceProblems(parse(fresh, store(SECRETS)), store(SECRETS), INSTANCE_SOURCES, 0)).toEqual([]);
    const { at: _at, ...noPosition } = CONFIG.places[0]!;
    const lost: AlertConfig = { ...CONFIG, places: [{ ...noPosition, codes: [{ system: "ugc", code: "GMZ550" }] }] };
    expect(instanceProblems(parse(lost, store(SECRETS)), store(SECRETS), INSTANCE_SOURCES, 0)).toEqual([expect.stringContaining("No regional source covers the place place-1.")]);
  });

  it("finds no problem in a place that has only its county code, because the county is in a state of the country", () => {
    const place = CONFIG.places[0]!;
    for (const codes of [[{ system: "ugc", code: "TXC311" }], [{ system: "same", code: "048311" }], [{ system: "state", code: "TX" }]]) {
      const config: AlertConfig = { ...CONFIG, places: [{ ...place, codes }] };
      expect(instanceProblems(parse(config, store(SECRETS)), store(SECRETS), INSTANCE_SOURCES, 0)).toEqual([]);
    }
  });

  it("starts the OSV sources in the observe mode, in an instance that knows the earlier sources (AL-79)", () => {
    const earlier = INSTANCE_SOURCES.filter((descriptor) => !OSV_PROVIDERS.some((provider) => provider.id === descriptor.id));
    const modes = Object.fromEntries(earlier.map((descriptor) => [descriptor.id, { live: T0 }]));
    const events = modeEvents({ modes }, INSTANCE_SOURCES, T0 + 1);
    expect(events.map((event) => [event.id, event.mode, event.reason])).toEqual(OSV_PROVIDERS.map((provider) => [`mode:${provider.id}:observe`, "observe", "new source"]));
  });

  it("starts the two sources of ransomware claims in the observe mode, in an instance that knows the earlier sources (AL-80)", () => {
    const earlier = INSTANCE_SOURCES.filter((descriptor) => !RANSOM_PROVIDERS.some((provider) => provider.id === descriptor.id));
    const modes = Object.fromEntries(earlier.map((descriptor) => [descriptor.id, { live: T0 }]));
    const events = modeEvents({ modes }, INSTANCE_SOURCES, T0 + 1);
    expect(events.map((event) => [event.id, event.mode, event.reason])).toEqual(RANSOM_PROVIDERS.map((provider) => [`mode:${provider.id}:observe`, "observe", "new source"]));
  });

  it("starts the two lists of data breach notices in the observe mode, in an instance that knows the earlier sources (AL-80)", () => {
    const earlier = INSTANCE_SOURCES.filter((descriptor) => !NOTICE_PROVIDERS.some((provider) => provider.id === descriptor.id));
    const modes = Object.fromEntries(earlier.map((descriptor) => [descriptor.id, { live: T0 }]));
    const events = modeEvents({ modes }, INSTANCE_SOURCES, T0 + 1);
    expect(events.map((event) => [event.id, event.mode, event.reason])).toEqual(NOTICE_PROVIDERS.map((provider) => [`mode:${provider.id}:observe`, "observe", "new source"]));
  });

  it("starts the source of the trading halts in the observe mode, in an instance that knows the earlier sources (AL-23)", () => {
    const earlier = INSTANCE_SOURCES.filter((descriptor) => descriptor.id !== HALTS_DESCRIPTOR.id);
    const modes = Object.fromEntries(earlier.map((descriptor) => [descriptor.id, { live: T0 }]));
    const events = modeEvents({ modes }, INSTANCE_SOURCES, T0 + 1);
    expect(events.map((event) => [event.id, event.mode, event.reason])).toEqual([[`mode:${HALTS_DESCRIPTOR.id}:observe`, "observe", "new source"]]);
  });

  it("starts the sources of the banks, the central bank, the prices and the forecast markets in the observe mode", () => {
    const added = ["fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold"];
    const earlier = INSTANCE_SOURCES.filter((descriptor) => !added.includes(descriptor.id));
    const modes = Object.fromEntries(earlier.map((descriptor) => [descriptor.id, { live: T0 }]));
    expect(modeEvents({ modes }, INSTANCE_SOURCES, T0 + 1).map((event) => event.id)).toEqual(added.map((id) => `mode:${id}:observe`));
  });

  it("does not count a global source as the cover of a place", () => {
    const global = INSTANCE_SOURCES.filter((descriptor) => descriptor.coverage === "global");
    expect(global.map((descriptor) => descriptor.id)).toEqual(["swpc", "gfz", "gfz-hp30", "cisa-kev", "csaf-cisa-ics", "csaf-siemens", "csaf-abb", "cisa-advisories-rss", "cert-se-rss", "cert-fr-cti-rss", "ncsc-uk-rss", "cert-ua-rss", "jpcert-rss-en", "osv-export-malicious", "ossf-malicious-packages", "ransomlook-api", "ransomfeed-rss", "california-ag-breach-list", "washington-ag-breach-data", "nasdaq-halts", "fdic-failures", "fed-rss", "ecb-exchange-rates", "cboe-vix", "manifold"]);
    expect(instanceProblems(parse(CONFIG, store(SECRETS)), store(SECRETS), global, 0)).toEqual([expect.stringContaining("No regional source covers the place place-1.")]);
  });

  it("checks the settings of the expectations against the expectations of the instance", () => {
    const wea = INSTANCE_EXPECTATIONS[0]!.id;
    const parsed = parse({ ...CONFIG, expectations: [{ id: "other", since: 1_000 }, { id: wea, since: 9_000 }] }, store(SECRETS));
    const unknown = "The configuration sets the expectation other, and the instance has no such expectation.";
    expect(instanceProblems(parsed, store(SECRETS), INSTANCE_SOURCES, 5_000)).toEqual([unknown, `The since of the expectation ${wea} is in the future. The check of the source then has no record until that time.`]);
    expect(instanceProblems(parsed, store(SECRETS), INSTANCE_SOURCES, 9_000)).toEqual([unknown]);
  });

  it("uses only the expectations of its sources, with the since of the settings", () => {
    const ids = (list: readonly { readonly id: string }[]): string[] => list.map((entry) => entry.id);
    expect(ids(INSTANCE_EXPECTATIONS)).toEqual(["nws-api.ipaws", "nws-api.nwws"]);
    // A copy with an account of NWWS-OI checks the copies of NWWS-OI. A copy with no account does not.
    expect(ids(instanceExpectations(undefined, [...INSTANCE_SOURCES, NWWS_DESCRIPTOR]))).toEqual(["nws-api.ipaws", "nws-api.nwws"]);
    expect(ids(instanceExpectations(undefined, INSTANCE_SOURCES))).toEqual(["nws-api.ipaws"]);
    const set = instanceExpectations([{ id: "nws-api.nwws", since: 7_000 }], [...INSTANCE_SOURCES, NWWS_DESCRIPTOR]);
    expect(set.map((expectation) => expectation.since)).toEqual([undefined, 7_000]);
    // The check of NWWS-OI takes only the reports with the key of the CAP message.
    expect(set[1]?.when).toEqual({ statuses: ["actual"], correlation: ["cap"] });
  });

  it("needs the key of the outside heartbeat only for the live instance", () => {
    const parsed = parse(CONFIG, store(SECRETS));
    expect(DAEMON_CHECK.channels).toBe(INSTANCE_CHECK.channels);
    expect(DAEMON_CHECK.problems(parsed, store(SECRETS))).toEqual([`The file secrets.env has no ${PING_URL_KEY}. The live instance needs its outside heartbeat.`]);
    expect(DAEMON_CHECK.problems(parsed, store({ ...SECRETS, [PING_URL_KEY]: "https://hc-ping.example/test" }))).toEqual([]);
  });
});

describe("the copies of the system", () => {
  const URL_OF_CHECK = "https://hc-ping.com/00000000-0000-4000-8000-000000000000";
  const lookup = (values: Record<string, string>) => (key: string) => values[key];

  it("waits 30 s for each rank: the flight limit, one exchange with its time limit, and the clock difference", () => {
    expect(RANK_DELAY).toBe(DELIVERY_TIMES.flightLimit + EXCHANGE_EVERY + EXCHANGE_LIMIT + CLOCK_SKEW_LIMIT);
    expect(RANK_DELAY).toBe(30_000);
    // The delivery of rank 0 comes to rank 1 before its wait ends, also after the longest send and one failed read.
    expect(RANK_DELAY).toBeGreaterThan(DELIVERY_TIMES.flightLimit + 2 * EXCHANGE_EVERY - EXCHANGE_EVERY + EXCHANGE_LIMIT);
  });

  it("waits 31 s for each rank before a call: the delivery of rank 0 comes to rank 1 in the worst case before its due time", () => {
    expect(RANK_FLOOR).toBe(DELIVERY_TIMES.callLimit + 3 * EXCHANGE_EVERY + 2 * EXCHANGE_LIMIT);
    expect(RANK_FLOOR).toBe(31_000);
    const call = "twilio-call" as ChannelId;
    const anchor = "a".repeat(64) as ReportId;
    const steps = [
      { channel: pushover, at: 0 },
      { channel: call, at: 0 },
    ];
    const plan = (rank: number, since: number, deliveries: readonly Delivery[], now: number) =>
      escalate({
        policy: { level: "life-safety", steps, exhaustedAfter: 20 * MINUTE },
        person,
        incident: { anchor, reports: [anchor] },
        since,
        deliveries,
        acknowledgments: [],
        rank,
        rankDelay: 0,
        floors: new Map([[call, RANK_FLOOR]]),
        now,
      });
    const calls = (each: ReturnType<typeof plan>) => each.sends.filter((send) => send.channel === call);
    // Rank 1 sees the incident first, at s1. Rank 0 sees it one exchange later: one interval and one read.
    const s1 = T0;
    const seen = s1 + EXCHANGE_EVERY + EXCHANGE_LIMIT;
    // Rank 0 calls at once, and the send ends in the call limit.
    expect(calls(plan(0, seen, [], seen)).map((send) => send.due)).toEqual([seen]);
    const sent = seen + DELIVERY_TIMES.callLimit;
    // A read in progress misses the delivery. Two intervals and one read bring it to rank 1.
    const merged = sent + 2 * EXCHANGE_EVERY + EXCHANGE_LIMIT;
    const first = plan(1, s1, [], s1);
    expect(first.sends.map((send) => send.channel)).toEqual([pushover]);
    expect(first.wakeAt).toBe(s1 + RANK_FLOOR);
    expect(first.wakeAt).toBeGreaterThanOrEqual(merged);
    // At its due time, rank 1 has the call of rank 0 in its ledger, thus it does not call.
    const delivered: Delivery = { key: "k-call", incident: anchor, level: "life-safety", person, channel: call, step: 1, at: sent };
    expect(calls(plan(1, s1, [delivered], s1 + RANK_FLOOR))).toEqual([]);
    // With no delivery, rank 1 calls at its due time: the system prefers a second call to a missed call.
    expect(calls(plan(1, s1, [], s1 + RANK_FLOOR)).map((send) => send.due)).toEqual([s1 + RANK_FLOOR]);
  });

  it("sends a step of a copy with rank 1 one rank delay after the start of the escalation", async () => {
    const { instance, clock, server } = await open(undefined, undefined, undefined, undefined, { copy: CLOUD });
    const first = await finish(clock, instance.runtime.pass());
    const route = first.delivery?.routes[0];
    expect(route).toBeDefined();
    expect(server.calls).toEqual([]);
    expect(route?.plan.sends).toEqual([]);
    expect(route?.plan.wakeAt).toBe((route?.plan.start ?? 0) + RANK_DELAY);
    await clock.advance(RANK_DELAY);
    const second = await finish(clock, instance.runtime.pass());
    expect(server.calls).toHaveLength(1);
    expect(second.delivery?.sent[0]?.at).toBeGreaterThanOrEqual((route?.plan.start ?? 0) + RANK_DELAY);
  });

  it("sends a step of the only copy at once", async () => {
    const { instance, clock, server } = await open(undefined, undefined, undefined, undefined, { copy: ONLY_COPY });
    await finish(clock, instance.runtime.pass());
    expect(server.calls).toHaveLength(1);
  });

  it("pings the first check of the copy with each ping, and the shared loud check with only the success pings (AL-100)", () => {
    const loud = `${URL_OF_CHECK}-loud`;
    const own = `${URL_OF_CHECK}-cloud`;
    const secrets = lookup({ [PING_URL_KEY]: URL_OF_CHECK, [CLOUD_KEY]: own, [LOUD_PING_URL_KEY]: loud });
    expect(pingKeyOf(ONLY_COPY)).toBe(PING_URL_KEY);
    expect(pingKeyOf(CLOUD)).toBe(CLOUD_KEY);
    expect(pingTargets(secrets, CLOUD)).toEqual([
      { key: CLOUD_KEY, url: own, successOnly: false, steadyAfter: 0 },
      { key: LOUD_PING_URL_KEY, url: loud, successOnly: true, steadyAfter: LOUD_STEADY },
    ]);
    expect(pingTargets(secrets)).toEqual(pingTargets(secrets, ONLY_COPY));
    expect(checksKeys({ text: `${CHECKS_KEY}=${"k".repeat(32)}
${CLOUD_KEY}=${own}
` }, CLOUD)).toEqual({ tag: "ok", value: { key: "k".repeat(32), url: own } });
    const missing = checksKeys({ text: `${CHECKS_KEY}=${"k".repeat(32)}
${PING_URL_KEY}=${URL_OF_CHECK}
` }, CLOUD);
    expect(missing).toEqual({ tag: "err", error: [`The file secrets.env needs ${CHECKS_KEY} and ${CLOUD_KEY} for this check.`] });
  });

  it("needs the first check of the copy, the token of the exchange with other copies, and its own first check", () => {
    const parsed = parseConfig(JSON.stringify(CONFIG), INSTANCE_CHECK.channels, store(SECRETS));
    if (parsed.tag === "err") throw new Error(parsed.error.join("\n"));
    const check = daemonCheck(CLOUD);
    expect(check.channels).toBe(INSTANCE_CHECK.channels);
    expect(check.problems(parsed.value, store({ ...SECRETS, [PING_URL_KEY]: URL_OF_CHECK }))).toEqual([
      `The file secrets.env has no ${CLOUD_KEY}. The live instance needs its outside heartbeat.`,
      `The file secrets.env has no ${COPY_TOKEN_KEY}. A copy with other copies needs the token of the exchange.`,
    ]);
    expect(check.problems(parsed.value, store({ ...SECRETS, [CLOUD_KEY]: URL_OF_CHECK, [COPY_TOKEN_KEY]: "t".repeat(32) }))).toEqual([]);
    // The only copy has no exchange, thus it needs no token.
    expect(daemonCheck(ONLY_COPY).problems(parsed.value, store({ ...SECRETS, [PING_URL_KEY]: URL_OF_CHECK }))).toEqual([]);
    expect(DAEMON_CHECK.problems(parsed.value, store(SECRETS))).toEqual(daemonCheck(ONLY_COPY).problems(parsed.value, store(SECRETS)));
    // The copies share the loud check. It is not the first check of a copy.
    const shared = daemonCheck({ ...ONLY_COPY, pingKey: LOUD_PING_URL_KEY }).problems(parsed.value, store({ ...SECRETS, [LOUD_PING_URL_KEY]: URL_OF_CHECK }));
    expect(shared).toEqual([`The file copy.json: pingKey is ${LOUD_PING_URL_KEY}, the key of the shared loud check. Each copy has its own first check.`]);
  });
});

describe("the delivery times of the instance", () => {
  it("gives a send as overdue after one pass limit and two full tries: 140 s, well inside an outage of 10 minutes", () => {
    expect(DELIVERY_TIMES.overdueAfter).toBe(overdueLimit({ passLimit: INSTANCE_TIMES.passLimit, flightLimit: DELIVERY_TIMES.flightLimit, retry: DELIVERY_TIMES.retry }));
    expect(DELIVERY_TIMES.overdueAfter).toBe(140_000);
    // A send of a healthy channel ends within one pass limit and one flight. It is not overdue.
    expect(DELIVERY_TIMES.overdueAfter).toBeGreaterThan(INSTANCE_TIMES.passLimit + DELIVERY_TIMES.flightLimit + DELIVERY_TIMES.retry);
  });
});

describe("sourcePace", () => {
  it("stops a host after 5 failures for the longest step of the backoff, not for one hour", async () => {
    const clock = fakeClock(T0);
    const wall: WallClock = { time: "wall", now: () => clock.now(), after: (ms, run) => clock.after(ms, run) };
    const pace = sourcePace(clock, wall, 1);
    expect(pace.policy).toBe(SOURCE_POLICY);
    expect(SOURCE_POLICY.failureStopMs).toBe(SOURCE_POLICY.backoffCapMs);
    expect(SOURCE_POLICY.failureStopMs).toBeLessThan(DEFAULT_POLICY.failureStopMs);
    const transport: Transport = async () => ({ status: 500, statusText: "Internal Server Error", headers: {}, body: "" });
    const source = createNwsSource({ pace, transport, userAgent: USER_AGENT_NAME });
    const watch: Watch = { places: [{ id: place, codes: [{ system: "state", code: "TX" }], bufferKm: 0 }] };
    // Each fetch asks for the alerts of the state and for the canary. Each answer of HTTP 500 is one failure.
    for (let fetch = 0; fetch < SOURCE_POLICY.maxFailures && pace.scheduler.stopOf(HOST) === undefined; fetch++) {
      await finish(clock, source.fetch({ watch }));
      // A host that rests gets no request. The next fetch is after the longest backoff.
      if (pace.scheduler.stopOf(HOST) === undefined) await clock.advance(SOURCE_POLICY.backoffCapMs);
    }
    const stop = pace.scheduler.stopOf(HOST);
    expect(stop).toBeDefined();
    expect((stop?.until ?? 0) - clock.now()).toBeGreaterThan(0);
    expect((stop?.until ?? Number.POSITIVE_INFINITY) - clock.now()).toBeLessThanOrEqual(SOURCE_POLICY.backoffCapMs);
  });

  it("gives each request to the observer, and the host that rests with its reason to the payload of GET /hosts", async () => {
    const clock = fakeClock(T0);
    const wall: WallClock = { time: "wall", now: () => clock.now(), after: (ms, run) => clock.after(ms, run) };
    const ends: RequestEnd[] = [];
    const pace = sourcePace(clock, wall, 1, { onRequest: (end) => ends.push(end) });
    expect(hostsPayload(pace.scheduler, clock.now())).toEqual({ at: T0, hosts: [] });
    const transport: Transport = async () => ({ status: 429, statusText: "Too Many Requests", headers: { "retry-after": "120" }, body: "" });
    const requester = createRequester({ source: "test-source" as SourceId, baseUrl: "https://feed.test/", headers: { accept: "application/json", "user-agent": USER_AGENT_NAME }, pace, transport });
    await finish(clock, requester.send({ path: "/a", what: "the list" }));
    expect(ends).toEqual([expect.objectContaining({ source: "test-source", host: "feed.test", kind: "rate-limited", status: 429, sent: true })]);
    const at = clock.now();
    const { hosts } = hostsPayload(pace.scheduler, at);
    expect(hosts).toEqual([{ host: "feed.test", until: expect.any(Number), kind: "rate-limited", reason: expect.stringContaining("429") }]);
    expect(hosts[0]?.until).toBeGreaterThan(at);
    expect(hostsPayload(pace.scheduler, hosts[0]?.until ?? 0).hosts).toEqual([]);
    // A stop from a direct request, for example of the watch of a kept page, is in the payload by the name of its host.
    pace.scheduler.stop("page.test", "HTTP 403", at + 1000);
    expect(hostsPayload(pace.scheduler, at, ["page.test"]).hosts.map(({ host }) => host)).toEqual(["feed.test", "page.test"]);
  });
});

describe("the services of the contacts of the instance", () => {
  const call = "twilio-call" as ChannelId;
  const text = "twilio-text" as ChannelId;
  // The numbers 202-555-0143 and 800-555-0100 are numbers for fiction.
  const US = "+12025550143";
  // Fake keys of Twilio. A number of the texts needs the keys.
  const KEYS = { TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`, TWILIO_API_KEY_SID: `SK${"1".repeat(32)}`, TWILIO_API_KEY_SECRET: "s".repeat(32), TWILIO_FROM: "+99900000001" };
  const noCall: NonNullable<InstanceOptions["twilio"]> = async () => {
    throw new Error("The test makes no call.");
  };

  it("gives the carrier region of the phone of a call or a text, with the type of the text sender, and nothing for another channel", () => {
    const services = instanceServices((name) => (name === "TWILIO_TEXT_FROM" ? "+18005550100" : undefined));
    expect(services(call, { to: US })).toEqual(["provider-region:twilio/north-america/voice"]);
    expect(services(text, { to: US })).toEqual(["provider-region:twilio/north-america/sms/toll-free"]);
    expect(services(pushover, { user: "u".repeat(30) })).toEqual([]);
    expect(instanceServices(() => undefined)(text, { to: US })).toEqual(["provider-region:twilio/north-america/sms"]);
    expect([INSTANCE_CHECK.services, DAEMON_CHECK.services]).toEqual([instanceServices, instanceServices]);
  });

  it("shows a text with no type of the sender, because the type of the real sender is private", () => {
    for (const from of ["12345", "+18005550100", US]) {
      const shown = shownServices((name) => (name === "TWILIO_TEXT_FROM" ? from : undefined));
      expect(shown(text, { to: US })).toEqual(["provider-region:twilio/north-america/sms"]);
    }
    const shown = shownServices(() => undefined);
    expect(shown(call, { to: US })).toEqual(["provider-region:twilio/north-america/voice"]);
    expect(["provider-region:example/region-1/sms/long-code", "provider-region:example/region-1", "domain:api.example.com"].map(shownNode)).toEqual([
      "provider-region:example/region-1/sms",
      "provider-region:example/region-1",
      "domain:api.example.com",
    ]);
  });

  it("adds the carrier nodes of the call and text contacts to the rows of the interests, with no type of the sender", () => {
    // The layer delivery needs the defaults of the person.
    const people = CONFIG.people.map((entry) => ({ ...entry, defaults: {} }));
    const config: AlertConfig = { ...CONFIG, people, contacts: [...CONFIG.contacts, { person, channel: call, address: { to: { secret: "PHONE" } } }, { person, channel: text, address: { to: { secret: "PHONE" } } }],
      optIn: [{ number: { secret: "PHONE" }, at: "2026-11-01T00:00:00Z", way: "written", words: "texts-consent/1" }],
    };
    const { instance } = open(store({ ...SECRETS, ...KEYS, PHONE: US, TWILIO_TEXT_FROM: "+18005550100" }), config, undefined, undefined, { twilio: noCall });
    const rows = instance.interests().people[0]?.rows.map((row) => row.edge.id) ?? [];
    expect(rows).toContain("delivery/provider-region:twilio/north-america/voice>person");
    expect(rows).toContain("delivery/provider-region:twilio/north-america/sms>person");
    expect(rows.filter((id) => /long-code|short-code|toll-free/u.test(id))).toEqual([]);
    // A phone with no country gives no node.
    const unknown = open(store({ ...SECRETS, PHONE: "+15555550123" }), config).instance.interests().people[0]?.rows ?? [];
    expect(unknown.map((row) => row.edge.id).filter((id) => id.includes("provider-region:twilio"))).toEqual([]);
  });

  it("makes the interests at the first read, not at the start, and gives the same object at each read", () => {
    let reads = 0;
    const secret = store(SECRETS);
    const { instance } = open((name) => {
      reads += 1;
      return secret(name);
    }, CONFIG);
    // The payload reads the address of each contact. Thus a payload of the start leaves no read for the first call.
    reads = 0;
    const first = instance.interests();
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    expect(instance.interests()).toBe(first);
    expect(reads).toBe(0);
  });

  it("gives the plan of the person in the interests, with the steps that the rules of the load remove", () => {
    const { instance } = open(store(SECRETS), CONFIG);
    const entry = instance.interests().people[0];
    expect(entry?.plan?.policies.length).toBeGreaterThan(0);
    // The load adds a rule for the report of each down channel. The report does not go out on the channel that is down.
    const channel = entry?.plan?.policies[0]?.steps[0]?.channel;
    expect(entry?.plan?.cases.filter(({ kind, about }) => kind === "system.channel.down" && about?.id === channel).length).toBeGreaterThan(0);
    expect(JSON.stringify(entry?.plan)).not.toContain("address");
  });
});

describe("the messages of the operator (AL-92)", () => {
  // A made-up site: a local origin and a phone origin under a name for examples. The test opens no port.
  const PHONE = "https://site.example.net:10000";
  const TELL: TellConfig = { port: 4799, site: { local: "http://127.0.0.1:4000", phone: PHONE } };
  // The person watches each source and no place. Thus no recorded warning reaches the person, and only the messages do.
  const TELLING: AlertConfig = { ...CONFIG, people: [{ watch: { person, places: [], rules: [], subjects: [{ system: "alerts.source" }] } }], tell: TELL };
  const ASK: TellEvent = { class: "needs-you", item: "AL-92", text: "The deploy waits for your restart.", url: "http://127.0.0.1:4000/a/alerts/" };

  function openTelling() {
    const parsed = parseConfig(JSON.stringify(TELLING), INSTANCE_CHANNELS, store(SECRETS));
    if (parsed.tag === "err") throw new Error(parsed.error.join("\n"));
    let now = (): number => T0;
    const intake = createTellIntake({ config: TELL, recipients: parsed.value.recipients, now: () => now() });
    const opened = open(store(SECRETS), TELLING, undefined, undefined, { tell: intake });
    now = () => opened.clock.now();
    // Each pass after the first waits for the interval of the source tell.
    const pass = async (first = false) => {
      if (!first) await opened.clock.advance(TELL_DESCRIPTOR.interval);
      return finish(opened.clock, opened.instance.runtime.pass());
    };
    const told = () => opened.server.calls.filter((call) => (call.fields["title"] ?? "").includes("AL-92"));
    // The step of the view has only the system reports. The incidents of the view show each report of the source tell.
    const tells = (result: Awaited<ReturnType<typeof pass>>) =>
      result.view.incidents.filter((incident) => incident.kind.code.startsWith("system.tell.")).map((incident) => [incident.kind.code, incident.live, incident.reports.length]);
    return { ...opened, intake, pass, told, tells };
  }

  it("sends a new class once, and a repeat of the same class is no send: the same facts give no report, and new facts update the incident", async () => {
    const { intake, pass, told, tells } = openTelling();
    intake.take(ASK);
    const first = await pass(true);
    expect(first.fetched).toContain("tell");
    expect(tells(first)).toEqual([["system.tell.needs-you", true, 1]]);
    expect(told().map((call) => call.fields["title"])).toEqual([expect.stringContaining("Needs you: AL-92")]);
    intake.take(ASK);
    const same = await pass();
    expect(same.fetched).toContain("tell");
    expect(tells(same)).toEqual([["system.tell.needs-you", true, 1]]);
    intake.take({ ...ASK, text: "The deploy still waits for your restart." });
    const changed = await pass();
    // The update joins the incident of the first report. The throttle sends no second message at the same level.
    expect(tells(changed)).toEqual([["system.tell.needs-you", true, 2]]);
    expect(told()).toHaveLength(1);
    // A new class is a new incident. It sends once.
    intake.take({ class: "live", item: "AL-92", text: "The swap is live." });
    await pass();
    await pass();
    expect(told().map((call) => call.fields["title"])).toEqual([expect.stringContaining("Needs you: AL-92"), expect.stringContaining("Live: AL-92")]);
  });

  it("ends a live needs-you at a message done-you-asked, and sends the done message", async () => {
    const { intake, pass, told, tells } = openTelling();
    intake.take(ASK);
    await pass(true);
    intake.take({ class: "done-you-asked", item: "AL-92", text: "The restart is done." });
    const done = await pass();
    // The cancel joins the incident of the request and ends it. The done message is a new incident.
    expect(tells(done)).toHaveLength(2);
    expect(tells(done)).toContainEqual(["system.tell.done-you-asked", true, 1]);
    expect(tells(done)).toContainEqual(["system.tell.needs-you", false, 2]);
    await pass();
    expect(told().map((call) => call.fields["title"])).toEqual([expect.stringContaining("Needs you: AL-92"), expect.stringContaining("Done: AL-92")]);
  });

  it("never gives a loopback link to Pushover: a link of the local site goes in its phone form, and the intake refuses each other one", async () => {
    const { intake, pass, told, server } = openTelling();
    intake.take(ASK);
    expect(() => intake.take({ ...ASK, item: "AL-93", url: "http://127.0.0.1:9999/a/" })).toThrow(/loopback/u);
    expect(() => intake.take({ ...ASK, item: "AL-94", url: "http://[::ffff:127.0.0.1]:9999/a/" })).toThrow(/loopback/u);
    await pass(true);
    expect(told().map((call) => call.fields["url"])).toEqual([`${PHONE}/a/alerts/`]);
    const loopback = /127\.|localhost|\[::|0\.0\.0\.0/u;
    expect(server.calls.filter((call) => loopback.test(`${call.fields["url"] ?? ""} ${call.fields["message"] ?? ""}`))).toEqual([]);
  });
});

describe("the reports of local producers (AL-242)", () => {
  // The person watches the subjects of the system example, and no place. Thus no recorded warning reaches the person.
  const PRODUCING: AlertConfig = { ...CONFIG, people: [{ watch: { person, places: [], rules: [], subjects: [{ system: "example" }] } }] };
  const KEY = "example-thing-1";
  const CODE = "infra.saas.outage";
  const REPORT: ReportInput = {
    id: reportId({ source: REPORT_SOURCE, key: KEY, sent: T0 }),
    source: REPORT_SOURCE,
    origin: "example",
    key: KEY,
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: CODE, label: "Service outage" },
    categories: [categoryOf(CODE)],
    severity: "severe",
    urgency: "immediate",
    certainty: "observed",
    response: ["monitor"],
    sent: T0,
    received: T0,
    expires: T0 + 60 * MINUTE,
    areas: [],
    about: [{ system: "example", id: "thing" }],
    sender: "example",
    headline: "The example thing is down",
    parameters: {},
  };

  it("routes a report to the watcher of its subject, and a second call with the same report adds no report and no send", async () => {
    const intake = createReportIntake({ recipients: [], now: () => T0 });
    const { instance, clock, server } = open(store(SECRETS), PRODUCING, undefined, undefined, { report: intake });
    const sent = () => server.calls.filter((call) => (call.fields["title"] ?? "").includes("example thing"));
    const produced = (result: Awaited<ReturnType<typeof instance.runtime.pass>>) =>
      result.view.incidents.filter((incident) => incident.kind.code === CODE).map((incident) => [incident.live, incident.reports.length]);
    await intake.take(REPORT);
    const first = await finish(clock, instance.runtime.pass());
    expect(first.fetched).toContain(REPORT_SOURCE);
    expect(produced(first)).toEqual([[true, 1]]);
    expect(sent()).toHaveLength(1);
    // The producer calls again with the same report, for example after a lost answer.
    await intake.take(REPORT);
    await clock.advance(REPORT_DESCRIPTOR.interval);
    const second = await finish(clock, instance.runtime.pass());
    expect(second.fetched).toContain(REPORT_SOURCE);
    expect(produced(second)).toEqual([[true, 1]]);
    expect(sent()).toHaveLength(1);
  });

  // The runtime of one start of the gate below: the log of the home, and an intake with the file of the home (AL-243).
  const startAt = async (home: string) => {
    const log = openRuntimeLog(join(home, "runtime.sqlite"));
    const path = join(home, REPORT_FILE);
    const stored = await readReportFile(path);
    const intake = createReportIntake({ recipients: [], now: () => T0, file: { path, known: (id) => log.has(id), stored } });
    return { log, intake, stored };
  };

  it("keeps a report over a stop before the next fetch, and the merge gets it one time after the start (AL-243)", async () => {
    const home = mkdtempSync(join(tmpdir(), "alerts-report-home-"));
    const first = await startAt(home);
    expect(await first.intake.take(REPORT)).toMatchObject({ id: REPORT.id });
    // The runtime stops after the answer and before the next fetch. No pass reads the buffer.
    first.log.close();
    const second = await startAt(home);
    opened.push({ log: second.log, folder: home });
    expect(second.stored.problems).toEqual([]);
    expect(second.intake.size()).toBe(1);
    const { instance, clock, server } = open(store(SECRETS), PRODUCING, undefined, undefined, { report: second.intake, log: second.log });
    const pass = await finish(clock, instance.runtime.pass());
    expect(pass.fetched).toContain(REPORT_SOURCE);
    expect(pass.view.incidents.filter((incident) => incident.kind.code === CODE).map((incident) => [incident.live, incident.reports.length])).toEqual([[true, 1]]);
    expect(server.calls.filter((call) => (call.fields["title"] ?? "").includes("example thing"))).toHaveLength(1);
  });

  it("does not give a report of the file again after a start when the log has its observation (AL-243)", async () => {
    const home = mkdtempSync(join(tmpdir(), "alerts-report-home-"));
    const first = await startAt(home);
    await first.intake.take(REPORT);
    const run = open(store(SECRETS), PRODUCING, undefined, undefined, { report: first.intake, log: first.log });
    expect((await finish(run.clock, run.instance.runtime.pass())).fetched).toContain(REPORT_SOURCE);
    // The pass wrote the observation to the log. The runtime stops before the next drain drops the line of the file.
    first.log.close();
    expect(readFileSync(join(home, REPORT_FILE), "utf8").split("\n").filter((line) => line !== "")).toHaveLength(1);
    const second = await startAt(home);
    opened.push({ log: second.log, folder: home });
    expect(second.stored.observations).toHaveLength(1);
    expect(second.intake.size()).toBe(0);
    expect(second.intake.drain()).toEqual([]);
    await second.intake.flush();
    expect(readFileSync(join(home, REPORT_FILE), "utf8")).toBe("");
    // A pass of the second start has the report of the log one time, and sends nothing again.
    const again = open(store(SECRETS), PRODUCING, undefined, undefined, { report: second.intake, log: second.log });
    const pass = await finish(again.clock, again.instance.runtime.pass());
    expect(pass.view.incidents.filter((incident) => incident.kind.code === CODE).map((incident) => incident.reports.length)).toEqual([1]);
    expect(again.server.calls.filter((call) => (call.fields["title"] ?? "").includes("example thing"))).toHaveLength(0);
  });
});

describe("the context key of an instance (AL-169)", () => {
  // This function gives the context key of the mode key, and the key of the runtime of an instance with the same options.
  const keys = (secret: SecretLookup) => {
    const { instance, clock, net } = open(secret);
    const parsed = parseConfig(JSON.stringify(CONFIG), INSTANCE_CHANNELS, secret);
    if (parsed.tag === "err") throw new Error(parsed.error.join("\n"));
    const wall: WallClock = { time: "wall", now: () => clock.now(), after: (ms, run) => clock.after(ms, run) };
    return { mode: instanceContextKey({ config: parsed.value, secret, transport: net.transport }, clock, wall), runtime: instance.runtime.contextKey() };
  };

  it("is the key of the fold of the runtime of the instance, with no log", () => {
    const { mode, runtime } = keys(store(SECRETS));
    expect(mode).toBe(runtime);
  });

  it("stays when a key of secrets.env adds a source: the sources are not in the key (AL-306)", () => {
    const without = keys(store(SECRETS));
    const withKey = keys(store({ ...SECRETS, [EIA_KEY]: "a".repeat(40) }));
    expect(withKey.mode).toBe(withKey.runtime);
    expect(withKey.mode).toBe(without.mode);
  });

  it("names each new source of a key of secrets.env in the parts of the key (AL-244)", () => {
    const parts = (secret: SecretLookup) => {
      const { clock, net } = open(secret);
      const parsed = parseConfig(JSON.stringify(CONFIG), INSTANCE_CHANNELS, secret);
      if (parsed.tag === "err") throw new Error(parsed.error.join("\n"));
      const wall: WallClock = { time: "wall", now: () => clock.now(), after: (ms, run) => clock.after(ms, run) };
      return instanceContextKeyParts({ config: parsed.value, secret, transport: net.transport }, clock, wall);
    };
    const changes = partChanges(parts(store(SECRETS)), parts(store({ ...SECRETS, [EIA_KEY]: "a".repeat(40) })));
    // One key of EIA opens two sources: the electric demand and the fuel prices.
    expect(changes).toHaveLength(2);
    for (const change of changes) expect(change).toMatch(/^the new source /u);
  });
});

describe("the markets on the signal stream", () => {
  const other = "person-2" as PersonId;
  const otherKey = "v".repeat(30);
  const secrets = store({ ...SECRETS, PUSHOVER_OTHER_KEY: otherKey });
  // These names are in the answers of the markets below, and in no other answer of the fake network.
  const holdings = { securities: ["ZZHELD"], banks: ["7654321"], currencies: ["JPY"], prices: ["vix"] } satisfies HoldingsConfig;
  const halt =
    "<item><title>ZZHELD</title><pubDate>Fri, 13 Nov 2026 05:00:00 GMT</pubDate><ndaq:HaltDate>11/13/2026</ndaq:HaltDate><ndaq:HaltTime>16:50:00.000</ndaq:HaltTime>" +
    "<ndaq:IssueSymbol>ZZHELD</ndaq:IssueSymbol><ndaq:IssueName>Sample Corp</ndaq:IssueName><ndaq:Market>NASDAQ</ndaq:Market><ndaq:ReasonCode>T1</ndaq:ReasonCode></item>";
  const bank = { NAME: "Sample Bank", CERT: 7654321, CITY: "SAMPLE", PSTALP: "TX", FAILDATE: "11/13/2026", RESTYPE: "FAILURE" };
  const [lastDay = ""] = PRICE_DAYS.slice(-1);

  /** This function opens an instance of two persons. Only the first person has holdings. Each market has one event of a holding. */
  function openMarkets(failure: () => Readonly<Record<string, string | number>>) {
    const net = network();
    const transport: Transport = async (exchange, signal) => {
      const url = new URL(exchange.url);
      const answer = await net.transport(exchange, signal);
      switch (url.hostname) {
        case "api.fdic.gov":
          return { ...answer, body: JSON.stringify({ data: [{ data: failure(), score: 0 }] }) };
        case "www.nasdaqtrader.com":
          return { ...answer, body: haltsAnswer().replace("</channel>", `${halt}</channel>`) };
        case "api.frankfurter.dev":
          // The yen moves from 1.5 to 1.6 on the last day: more than 3%.
          return { ...answer, body: JSON.stringify((JSON.parse(answer.body) as { date: string; quote: string }[]).map((row) => (row.date === lastDay && row.quote === "JPY" ? { ...row, rate: 1.6 } : row))) };
        case "cdn-api.cboe.com":
          // The last close is above the level of a sharp value: 30.
          return { ...answer, body: answer.body.replace(/16\.0\n$/, "35.0\n") };
        default:
          return answer;
      }
    };
    const config: AlertConfig = {
      ...CONFIG,
      people: [{ watch: { person, places: [], rules: [] }, holdings }, { watch: { person: other, places: [place], rules: [] } }],
      contacts: [...CONFIG.contacts, { person: other, channel: pushover, address: { user: { secret: "PUSHOVER_OTHER_KEY" } } }],
    };
    return { ...open(secrets, config, 0, TEST_FETCH_LIMIT, { transport }), requests: net.exchanges };
  }

  it("puts the event of each market in the merge of the weather, and sends the failure only to the person who holds the bank", async () => {
    let failure: Readonly<Record<string, string | number>> = bank;
    const { instance, clock, server } = openMarkets(() => failure);
    const seen = async () => (await finish(clock, instance.runtime.pass())).view?.incidents ?? [];
    const of = (incidents: Awaited<ReturnType<typeof seen>>, code: string) => incidents.filter((incident) => incident.kind.code === code);

    const first = await seen();
    // The flood warning of the weather is in the same view. Each market event matches one holding, in the order of the types.
    expect(of(first, "met.flood.river")).toHaveLength(1);
    const watches = holdingWatches(holdings);
    const matched = ["market.halt.security", "market.bank.failure", "market.price.fx", "market.price.volatility"].map((code) => of(first, code).map((incident) => matchSubjects(incident, watches)));
    expect(matched).toEqual(watches.map((watch) => [[watch]]));
    const [failed] = of(first, "market.bank.failure");
    expect(failed?.severity).toBe("severe");

    const titles = (key: string) => server.calls.filter((call) => call.fields["user"] === key).map((call) => call.fields["title"]);
    expect(titles(SECRETS.PUSHOVER_USER_KEY)).toContain("Sample Bank (SAMPLE, TX) failed, and the FDIC names no acquiring bank");

    // The FDIC names the bank that takes the deposits later. The merge joins the two versions of the failure in one incident.
    // Two complete lists with no old version end that version. Thus the incident takes the level of the new version.
    failure = { ...bank, BIDNAME: "EXAMPLE NATIONAL BANK" };
    await clock.advance(20 * MINUTE);
    await seen();
    await clock.advance(20 * MINUTE);
    const later = of(await seen(), "market.bank.failure");
    expect(later.map((incident) => [incident.reports.includes(failed!.anchor), incident.reports.length, incident.severity])).toEqual([[true, 2, "moderate"]]);
    // Pushover takes two sends at a time, so the third message of the first pass goes at a later step. In all the passes, the
    // person with no holdings gets the flood warning and no market event.
    expect(titles(otherKey)).toContainEqual(expect.stringContaining("Flood Warning"));
    for (const title of titles(otherKey)) expect(title).not.toMatch(/Sample|yen|volatility/iu);
  });

  it("names the field of a bad holding in the problem of the configuration, and not the holding", () => {
    for (const [field, bad] of [["securities", "zzheld"], ["banks", "zzheld"], ["currencies", "zzheld"], ["prices", "ZZHELD"]] as const) {
      const config = { ...CONFIG, people: [{ ...CONFIG.people[0], holdings: { [field]: [bad] } }] };
      const parsed = parseConfig(JSON.stringify(config), INSTANCE_CHANNELS, store(SECRETS));
      const problems = parsed.tag === "err" ? parsed.error.join("\n") : "";
      expect(problems).toContain(field);
      expect(problems.toLowerCase()).not.toContain("zzheld");
    }
  });

  it("names no holding in a request of a source, in a span, in a metric, in a log record or in the health, also when it sends one", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const records = new InMemoryLogRecordExporter();
    const context = startTelemetry({
      version: "0.0.0-test",
      copy: "copy-a",
      spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })],
      loggerProvider: (resource) => new LoggerProvider({ resource, processors: [new SimpleLogRecordProcessor({ exporter: records })] }),
      env: {},
    });
    const reader = new PullMetricReader();
    metrics.disable();
    metrics.setGlobalMeterProvider(new MeterProvider({ readers: [reader] }));
    try {
      // This record shows that the capture of the log records works. The pass can write no record.
      logs.getLogger("test").emit({ body: "the capture of the log records works" });
      const { instance, clock, server, requests } = openMarkets(() => bank);
      const pass = await finish(clock, instance.runtime.pass());
      // The pass sent the failure of the held bank. Thus the match, the route and the send ran under the capture.
      expect(server.calls.map((call) => call.fields["title"])).toContain("Sample Bank (SAMPLE, TX) failed, and the FDIC names no acquiring bank");
      const spans = (await capture.spans()).map((span) => [span.name, span.attributes, span.events, span.status]);
      const { readings } = await collectReadings(reader, clock.now());
      const logged = records.getFinishedLogRecords().map((record) => [record.body, record.attributes]);
      const places = { requests, spans, readings, logged, health: pass.view?.health };
      for (const [name, value] of Object.entries(places)) {
        const text = JSON.stringify(value);
        // An empty list proves nothing. Thus each place must hold something.
        expect(text.length, name).toBeGreaterThan(20);
        // Each request of the exchange rates asks for the same ten currencies, and the series of the prices are the same for each
        // person. Thus only the security and the bank can tell of a person.
        for (const held of ["ZZHELD", "7654321", "Sample Bank", "Sample Corp"]) expect(text, name).not.toContain(held);
      }
    } finally {
      metrics.disable();
      await context.shutdown();
    }
  });
});
