/**
 * This module opens the runtime of a home folder as the start of `main.ts` does, for a measure of the start (AL-102).
 * The measure is the memory and the time of the start as the log grows. A CI job takes it in a fresh process.
 *
 * - The start opens the same files. They are the log, the stores of shapes and of readings, the copy of the transit
 *   catalog, the counts of the quotas and the priors. The start rebuilds the state from the log in the same way.
 * - The start has no network. Each fetch of a source and each send of a channel fails at once, and no request leaves
 *   the process. A failed fetch writes its event to the log, as in a live start.
 * - With the option `services`, the fetches and the sends go to fakes on `127.0.0.1` (AL-131). The lab of the capacity
 *   models starts the fakes. No request goes to another host.
 * - The start reads no key. The keys of the measure are fake keys that the caller gives. The start reads no
 *   `secrets.env` and no `copy.json`. The runtime is the only copy, or the copy of the option `copy` (AL-160). It has no
 *   exchange and no heartbeat.
 * - The start takes the lock of the home folder. Thus a measure stops when a live runtime holds the folder.
 *
 * Give a scratch copy of a home folder, because the passes append events to its log. A measured start has two points,
 * as a live start has. At `opened`, the probe `/readiness` of a live start passes. At the end of the first pass, the start is good.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { CopySettings, LoopBlock } from "@mark1russell7/alerts";
import { EMAIL_CHANNEL, type EmailTransport } from "@mark1russell7/alerts-channel-email";
import { CHANNEL_ID as PUSHOVER_CHANNEL, PUSHOVER_QUOTA, PUSHOVER_RESERVE_NOTICES, type PushoverChannelOptions } from "@mark1russell7/alerts-channel-pushover";
import { CHANNEL_ID as TWILIO_CHANNEL, TEXT_CHANNEL_ID, type TwilioFetch } from "@mark1russell7/alerts-channel-twilio";
import { openShapeCache, SHAPES_FILE } from "@mark1russell7/alerts-shapes-nws";
import { realClock, wallClock, type WallClock } from "@mark1russell7/algebra/clock";
import { withoutEndSlash } from "@mark1russell7/files/url-path";
import { nodeHostPorts } from "@mark1russell7/service/host";
import { fieldOf, recordOf, textOf } from "@mark1russell7/optional/read";
import type { Meter } from "@opentelemetry/api";
import { SqliteHostStateStore } from "polite-crawler";
import { fetchTransport, quotaGate, type Transport } from "polite-crawler/api";
import { CONFIG_FILE, envSecrets, type FileText } from "./config.ts";
import { writeFold } from "./fold-mode.ts";
import { holdHome } from "./home-lock.ts";
import type { PhaseScope } from "./block-watch.ts";
import type { Ask } from "@mark1russell7/alerts-news-reader";
import { EMAIL_KEYS, instanceCheck, openInstance, PUSHOVER_TOKEN, TWILIO_KEYS, TWILIO_TEXT_FROM_KEY, WEBHOOK_SECRET_KEY, type Instance } from "./instance.ts";
import { openCheckedRuntimeLog, type RuntimeLog } from "./log.ts";
import { loadPriors } from "./priors.ts";
import { openReadingStore, READINGS_FILE } from "./readings.ts";
import { checkStart, privateFiles, readStartTexts, type StartTexts } from "./reload.ts";
import type { Pass } from "./runtime.ts";
import { openStartSnapshots, START_SNAPSHOTS_FOLDER, type OpenedStartSnapshot } from "./start-snapshot.ts";
import { timedSnapshot, type SnapshotWriteTime } from "./timed-snapshot.ts";

export { longestPartWork, type SnapshotWriteTime, type WritePart } from "./timed-snapshot.ts";
import { openTransitCache, TRANSIT_FILE } from "./transit.ts";

/** The fake keys of a measure with no option `keys`: the token of the Pushover application and one Pushover user key. */
export const MEASURE_KEYS: Readonly<Record<string, string>> = { PUSHOVER_APP_TOKEN: "t".repeat(30), PUSHOVER_USER_KEY: "u".repeat(30) };

/**
 * The form of the fake value of a key of a measure (AL-176). A `phone` has the country code +999, which has no
 * country. A `pushover` is 30 letters and digits. A `url` and an `email` are on the domain `invalid`, which no name server
 * resolves. A `token` is 32 letters and digits.
 */
export type KeyForm = "phone" | "email" | "pushover" | "url" | "token";

/** The fake values of the keys whose form the check of the instance examines: the keys of Pushover, Twilio, the webhook and the email. */
const FIXED_KEYS: Readonly<Record<string, string>> = {
  [PUSHOVER_TOKEN]: "t".repeat(30),
  [TWILIO_KEYS.accountSid]: `AC${"0".repeat(32)}`,
  [TWILIO_KEYS.keySid]: `SK${"1".repeat(32)}`,
  [TWILIO_KEYS.secret]: "s".repeat(32),
  [TWILIO_KEYS.from]: "+99900000001",
  [TWILIO_TEXT_FROM_KEY]: "+99900000002",
  [WEBHOOK_SECRET_KEY]: `whsec_${Buffer.alloc(32, 1).toString("base64")}`,
  [EMAIL_KEYS.host]: "smtp.example.invalid",
  [EMAIL_KEYS.port]: "465",
  [EMAIL_KEYS.user]: "alerts@example.invalid",
};

/** The channels whose address is a phone number. */
const PHONE_CHANNELS: ReadonlySet<string> = new Set([TWILIO_CHANNEL, TEXT_CHANNEL_ID]);

/**
 * This function gives the form of each key that a configuration or a part uses in an address. The document is the parsed
 * JSON of one file. The addresses are of the contacts and of the contacts of each check-in. A secret of an address of a
 * Twilio channel and each phone of the opt-in list are phones. A secret of an address of the email channel and each email
 * of the opt-in list are emails. The secret of the field `user` of a Pushover address is a Pushover key. A field of a wrong type gives no form, and the check of the
 * start reports it.
 */
export function keyFormsOf(document: unknown): ReadonlyMap<string, KeyForm> {
  const forms = new Map<string, KeyForm>();
  const listOf = (value: unknown, name: string): readonly unknown[] => {
    const list = fieldOf(value, name);
    return Array.isArray(list) ? list : [];
  };
  for (const contact of [...listOf(document, "contacts"), ...listOf(document, "checkIns").flatMap((checkIn) => listOf(checkIn, "contacts"))]) {
    const channel = textOf(contact, "channel");
    for (const [field, value] of Object.entries(recordOf(contact, "address") ?? {})) {
      const name = textOf(value, "secret");
      if (name === undefined) continue;
      if (channel !== undefined && PHONE_CHANNELS.has(channel)) forms.set(name, "phone");
      else if (channel === EMAIL_CHANNEL) forms.set(name, "email");
      else if (channel === PUSHOVER_CHANNEL && field === "user") forms.set(name, "pushover");
    }
  }
  for (const record of listOf(document, "optIn")) {
    const number = textOf(fieldOf(record, "number"), "secret");
    if (number !== undefined) forms.set(number, "phone");
    const email = textOf(fieldOf(record, "email"), "secret");
    if (email !== undefined) forms.set(email, "email");
  }
  return forms;
}

/** This function gives the fake value of form `form` for the key at place `index` of the names. */
function fakeKey(form: KeyForm, index: number): string {
  switch (form) {
    case "phone":
      return `+999${String(10 + index).padStart(8, "0")}`;
    case "email":
      return `reader-${String(index)}@example.invalid`;
    case "pushover":
      return `u${String(index).padStart(29, "0")}`;
    case "url":
      return `https://example.invalid/${String(index)}`;
    case "token":
      return `k${String(index).padStart(31, "0")}`;
  }
}

/**
 * This function gives a fake value of a valid form for each name of a key (AL-176). The names come from a real
 * `secrets.env`, with no value. Thus a measured start opens the same channels and sources as the copy of the names.
 *
 * - The keys of Pushover, Twilio, the webhook and the email get fixed values that pass the check of the instance.
 * - The other keys get the form that `forms` gives: the forms of `keyFormsOf`.
 * - A name with no form that starts with `PUSHOVER_` gets the form `pushover`. A name that ends with `_URL` gets `url`.
 *   The other names get `token`.
 * - Two names get two different values.
 */
export function measureKeys(names: readonly string[], forms: ReadonlyMap<string, KeyForm> = new Map()): Readonly<Record<string, string>> {
  const keys: Record<string, string> = {};
  for (const [index, name] of [...new Set(names)].entries()) {
    const form = forms.get(name) ?? (name.startsWith("PUSHOVER_") ? "pushover" : name.endsWith("_URL") ? "url" : "token");
    keys[name] = FIXED_KEYS[name] ?? fakeKey(form, index);
  }
  return keys;
}

/** This function gives the forms of the keys of the configuration and of each part of the texts of a start. */
function startKeyForms(texts: StartTexts): ReadonlyMap<string, KeyForm> {
  const files: readonly FileText[] = [texts.config, ...(texts.parts !== undefined && "files" in texts.parts ? texts.parts.files.map((part) => part.file) : [])];
  return new Map(files.flatMap((file) => [...keyFormsOf(jsonOf(file))]));
}

/** This function gives the parsed JSON of a file, or `undefined` for a file that cannot be read or parsed. */
function jsonOf(file: FileText): unknown {
  if (!("text" in file)) return undefined;
  try {
    return JSON.parse(file.text) as unknown;
  } catch {
    return undefined;
  }
}

/** The message of each fetch and each send of a measured start. */
export const NO_NETWORK = "A measured start has no network.";

/**
 * The header of each request to a fake: the instant of the wall clock of the measured start, in milliseconds. The wall clock of
 * a measure starts at the end of a seeded log, not at the time of the platform. Thus a fake gives its answers at this instant.
 */
export const MEASURE_NOW_HEADER = "x-measure-now";

/** The hosts of the URL of a fake. */
const FAKE_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost"]);

/**
 * The base URLs of the fakes of the outside services of a measured start (AL-131). Each URL is an HTTP URL on `127.0.0.1` or
 * `localhost`. A request to `https://<host><path>` goes to `<base>/<host><path>`, with the header `MEASURE_NOW_HEADER`.
 */
export interface MeasuredServices {
  /** The fake of the feeds. Each fetch of a source goes to it. */
  readonly feeds?: string;
  /** The fake of the channels. Each send of the Pushover channel goes to it. */
  readonly channels?: string;
}

/**
 * This function reads the base URL of a fake, with no `/` at the end. The text of an error holds no URL.
 *
 * @throws RangeError when the text is not an HTTP URL on `127.0.0.1` or `localhost`.
 */
export function fakeBase(text: string, what: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new RangeError(`The base URL of the fake of the ${what} is not a URL.`);
  }
  if (url.protocol !== "http:" || !FAKE_HOSTS.has(url.hostname) || url.search !== "" || url.hash !== "") {
    throw new RangeError(`The base URL of the fake of the ${what} is not an HTTP URL on 127.0.0.1 or localhost, with no query.`);
  }
  return withoutEndSlash(`${url.origin}${url.pathname}`);
}

/** This function gives the URL of a request at a fake: the base, then the host, the path and the query of the request. */
export function fakeUrl(base: string, url: string): string {
  const target = new URL(url);
  return `${base}/${target.host}${target.pathname}${target.search}`;
}

/** The User-Agent of the transport to the fake of the feeds. Each source also sends its own User-Agent. */
const MEASURE_USER_AGENT = "alerts-measure";

/**
 * This transport sends each fetch of a source to the fake of the feeds. The pace of polite-crawler stays the pace of each
 * host of a source, because the requester of the source keeps its own host. Only the transport changes the URL.
 */
function fakeTransport(base: string, wall: WallClock): Transport {
  const inner = fetchTransport({ userAgent: MEASURE_USER_AGENT });
  return (exchange, signal) => inner({ ...exchange, url: fakeUrl(base, exchange.url), headers: { ...exchange.headers, [MEASURE_NOW_HEADER]: String(Math.round(wall.now())) } }, signal);
}

/** This fetch sends each request of the Pushover channel to the fake of the channels. */
function fakeSend(base: string, wall: WallClock): PushoverChannelOptions["fetch"] {
  return (url, init) => fetch(fakeUrl(base, url), { ...init, headers: { ...init.headers, [MEASURE_NOW_HEADER]: String(Math.round(wall.now())) } });
}

/** The options of a measured start. */
export interface MeasuredOptions {
  /**
   * The fake keys of the start, by name. The configuration of the home folder names its keys. Default: `MEASURE_KEYS`.
   * Give no real key. The start sends nothing to a real service, thus a real key has no use in it.
   */
  readonly keys?: Readonly<Record<string, string>>;
  /**
   * The names of the keys of a real `secrets.env`, with no value (AL-176). The start gives each name a fake value with
   * `measureKeys`, and the forms come from the addresses of the configuration and of its parts. The option `keys` comes first.
   */
  readonly keyNames?: readonly string[];
  /** This function gets each line that a live start writes to its output. Default: no output. */
  readonly report?: (line: string) => void;
  /**
   * The wall clock of the start. Each part of the runtime reads its instant, as with the option `wall` of `openInstance`.
   * Default: the wall clock of the platform. For a seeded log, give `wallClock({ start })` with the time of its last event.
   */
  readonly wall?: WallClock;
  /**
   * The start reads and writes the snapshot of the start in the home folder, as a live start does (AL-105). Default: false.
   * Then the start folds the whole log, and it writes no snapshot.
   */
  readonly startSnapshot?: boolean;
  /**
   * With `startSnapshot`, the measure times each write of the snapshot (AL-115). The record has the time of the build of the
   * rows apart from the time of SQLite. It also has the longest time between two pauses of the write. Default: false.
   */
  readonly timeSnapshot?: boolean;
  /**
   * With `timeSnapshot`, this function gets the record of each write of the snapshot at the end of that write (CAP-65). The
   * list `snapshotWrites` gets the same record. The lab of the capacity models writes one line for each record. Default: no function.
   */
  readonly onSnapshotWrite?: (write: SnapshotWriteTime) => void;
  /** The option `startSnapshotFloor` of `openInstance`. Default: `START_SNAPSHOT_FLOOR`. A measure with a small log gives 1. */
  readonly snapshotFloor?: number;
  /**
   * The option `transitLimit` of `openInstance`: the most transit feeds of the start. Default: `MAX_TRANSIT_FEEDS`. The lab of
   * the capacity models gives the count of the feeds of its seed, to measure the cost of each polled source (AL-126).
   */
  readonly transitLimit?: number;
  /** The option `meter` of `openInstance`: the meter of the live metrics (AL-132). The lab of the capacity models reads them. */
  readonly meter?: Meter;
  /**
   * The base URLs of the fakes of the outside services (AL-131). Default: no fakes, and the start has no network. With `feeds`,
   * each fetch of a source goes to the fake of the feeds. With `channels`, each send of the Pushover channel goes to the fake
   * of the channels. Each request has the header `MEASURE_NOW_HEADER`.
   */
  readonly services?: MeasuredServices;
  /**
   * The settings of the copy, in place of `copy.json` (AL-160). Default: the only copy. The check of the start examines them as
   * a file `copy.json`. The start makes no exchange, thus the peers get no request. A lab gives `leaveSources` with a peer.
   */
  readonly copy?: CopySettings;
  /** The option `phase` of `openInstance`: the scope of each named step of a pass. A measure takes the time of each step with it. */
  readonly phase?: PhaseScope;
  /** The option `loopBlocks` of `openInstance`: the blocks of the event loop of the last hour. Default: no block. */
  readonly loopBlocks?: () => readonly LoopBlock[];
}

/** A runtime of a measured start. */
export interface MeasuredRuntime {
  /** The instance of the start. A measure reads its state and its runtime here. */
  readonly instance: Instance;
  /** The log of the instance. A measure counts its events and its transactions here (AL-168). */
  readonly log: RuntimeLog;
  /**
   * The value of `performance.now()` at the end of `openInstance`, in milliseconds from the start of the process. After this
   * point, a live start does only small steps, and then its probe `/readiness` passes. The ready window of the supervisor
   * counts from the start of the process to that probe. Thus this value is the measure of a start against the window.
   */
  readonly opened: number;
  /**
   * The first pass. At the end of this pass, a live start is good: it writes its last good set. The supervisor measures each
   * start from its spawn to the first pass of `/readiness`, in the file `host/runtime.ready.json`.
   */
  readonly first: Pass;
  /** The record of each write of the snapshot, in order. It is empty without the options `startSnapshot` and `timeSnapshot`. */
  readonly snapshotWrites: readonly SnapshotWriteTime[];
  /** This function does one more pass, as the loop of a live runtime does after the start. */
  pass(): Promise<Pass>;
  /** This function closes the runtime, the stores and the log, and then it frees the lock of the home folder. */
  close(): Promise<void>;
}

/** This transport refuses each fetch of a source. */
const offline: Transport = () => Promise.reject(new Error(NO_NETWORK));

/** This fetch refuses each send of a channel. */
const noSend: PushoverChannelOptions["fetch"] = () => Promise.reject(new TypeError(NO_NETWORK));

/** This fetch refuses each call, each text and each balance read of the Twilio channels (AL-202). */
const noCall: TwilioFetch = () => Promise.reject(new TypeError(NO_NETWORK));
const noModel: Ask = () => Promise.reject(new TypeError(NO_NETWORK));

/** This transport refuses each email. */
const noEmail: EmailTransport = () => Promise.reject(new TypeError(NO_NETWORK));

/**
 * This function opens the runtime of the home folder `home` with no key, and it resolves after the first pass. The start has
 * no network, or only the fakes of the option `services`. It throws when the private files of the folder do not pass the
 * check, or when a live runtime holds the folder.
 *
 * @throws RangeError when a base URL of `services` is not an HTTP URL on `127.0.0.1` or `localhost`. Then the start takes no lock.
 */
export async function openMeasuredRuntime(home: string, options: MeasuredOptions = {}): Promise<MeasuredRuntime> {
  const opened = await openMeasured(home, options);
  const { instance, log, snapshotWrites } = opened;
  try {
    // A live start reads the log and folds its state in openInstance. Its probe /readiness passes soon after this point.
    const at = performance.now();
    const first = await instance.runtime.pass();
    opened.good();
    let closed = false;
    return {
      instance,
      log,
      opened: at,
      first,
      snapshotWrites,
      pass: () => instance.runtime.pass(),
      async close() {
        if (closed) return;
        closed = true;
        try {
          await instance.runtime.close();
          for (const close of opened.files) await close();
        } finally {
          await opened.release();
        }
      },
    };
  } catch (error) {
    await opened.release();
    throw error;
  }
}

/** The result of `foldMeasuredHome`. */
export interface MeasuredFold {
  /** The count of the rows of the snapshot. */
  readonly rows: number;
  /** The count of the events that the open folded. */
  readonly events: number;
}

/**
 * This function opens the home folder `home` as `openMeasuredRuntime` does, and writes the snapshot of the start of its fold.
 * It does no pass, as the mode `fold` of the entry (AL-153). Thus the mark of the snapshot is the last event of the log.
 * Then it closes the runtime and each file. A seed uses it to give a start an old snapshot (CAP-111).
 *
 * @throws {Error} when `openMeasuredRuntime` throws, or when the write of the snapshot fails. Then it closes each file first.
 */
export async function foldMeasuredHome(home: string, options: Omit<MeasuredOptions, "startSnapshot" | "timeSnapshot" | "onSnapshotWrite"> = {}): Promise<MeasuredFold> {
  const opened = await openMeasured(home, { ...options, startSnapshot: true });
  const { runtime } = opened.instance;
  const events = runtime.start.events;
  const rows = await writeFold({ runtime, closes: [...opened.files, opened.release] });
  return { rows, events };
}

/** The parts of an open home of a measure, before its first pass. */
interface OpenedMeasure {
  readonly instance: Instance;
  readonly log: RuntimeLog;
  readonly snapshotWrites: readonly SnapshotWriteTime[];
  /** This function marks the start as good. Then the stores of shapes and of the transit catalog start their work. */
  good(): void;
  /** The closes of the files after the close of the runtime, in their sequence. */
  readonly files: readonly (() => void | Promise<void>)[];
  /** This function frees the lock of the home folder. It goes after the closes of the files. */
  release(): Promise<void>;
}

// The open of a measured home: the check of its private files, the log, the stores and the instance, with no pass.
async function openMeasured(home: string, options: MeasuredOptions): Promise<OpenedMeasure> {
  const report = options.report ?? ((): void => undefined);
  const feeds = options.services?.feeds === undefined ? undefined : fakeBase(options.services.feeds, "feeds");
  const channels = options.services?.channels === undefined ? undefined : fakeBase(options.services.channels, "channels");
  const held = await holdHome(home, nodeHostPorts());
  try {
    // The texts of a start, with the fake keys in place of secrets.env and with the option `copy` in place of copy.json. The check is the check of main.ts.
    const files = privateFiles(home, join(home, CONFIG_FILE));
    const read = await readStartTexts(files);
    const keys = options.keys ?? (options.keyNames === undefined ? MEASURE_KEYS : measureKeys(options.keyNames, startKeyForms(read)));
    const secretsText = Object.entries(keys)
      .map(([name, value]) => `${name}=${value}\n`)
      .join("");
    const checked = checkStart({ ...read, secrets: { text: secretsText }, copy: options.copy === undefined ? { code: "ENOENT" } : { text: JSON.stringify(options.copy) } }, instanceCheck);
    if (checked.tag === "err") throw new Error(`The private files of the measure do not pass the check:\n- ${checked.error.join("\n- ")}`);
    const wall = options.wall ?? wallClock();
    const quotas = new SqliteHostStateStore(join(home, "quotas.sqlite"));
    const { log, recovered } = openCheckedRuntimeLog(join(home, "runtime.sqlite"), { now: () => wall.now() });
    if (recovered !== undefined) report(`The log file was broken. The new log kept ${String(recovered.added)} events and lost ${String(recovered.lost)}.`);
    const snapshot: OpenedStartSnapshot = options.startSnapshot === true ? openStartSnapshots(home) : {};
    if (snapshot.fault !== undefined) report(`The folder ${START_SNAPSHOTS_FOLDER} did not open (${snapshot.fault}).`);
    if (recovered !== undefined) snapshot.store?.clear();
    const shapes = openShapeCache(join(home, SHAPES_FILE));
    const readings = openReadingStore(join(home, READINGS_FILE));
    const transit = openTransitCache(join(home, TRANSIT_FILE), (problem) => report(`The copy of the transit catalog is not used: ${problem}.`));
    const priors = loadPriors(report);
    // The stores of shapes and of the transit catalog start their work after the first pass, as in a live start.
    let ready = false;
    const snapshotWrites: SnapshotWriteTime[] = [];
    const store = snapshot.store === undefined || options.timeSnapshot !== true ? snapshot.store : timedSnapshot(snapshot.store, (write) => { snapshotWrites.push(write); options.onSnapshotWrite?.(write); });
    const instance = openInstance({
      config: checked.value.parsed,
      copy: checked.value.copy,
      secret: envSecrets(checked.value.keys),
      log,
      ...(priors === undefined ? {} : { priors }),
      clock: realClock,
      wall,
      transport: feeds === undefined ? offline : fakeTransport(feeds, wall),
      pushover: channels === undefined ? noSend : fakeSend(channels, wall),
      // The fake of the channels is a fake of Pushover. The webhook of a measured start sends nothing.
      webhook: noSend,
      relay: () => Promise.reject(new TypeError(NO_NETWORK)),
      email: () => noEmail,
      // A configuration with the Twilio keys and a spend entry needs a fetch of the calls and a store of the spend count (AL-202).
      twilio: noCall,
      spendStore: quotas,
      // A copy with a cap of the news reader needs a port of the language models. The port of a measure sends nothing.
      newsAsk: noModel,
      pushoverQuota: quotaGate(PUSHOVER_QUOTA, { key: "pushover:app", store: quotas, now: () => wall.now() }),
      pushoverReserveNotices: quotaGate(PUSHOVER_RESERVE_NOTICES, { key: "pushover:reserve-notices", store: quotas, now: () => wall.now() }),
      run: randomUUID(),
      shapes,
      readings,
      transit,
      startGood: () => ready,
      ...(store === undefined ? {} : { startSnapshot: store }),
      ...(options.snapshotFloor === undefined ? {} : { startSnapshotFloor: options.snapshotFloor }),
      ...(options.transitLimit === undefined ? {} : { transitLimit: options.transitLimit }),
      ...(options.meter === undefined ? {} : { meter: options.meter }),
      ...(options.phase === undefined ? {} : { phase: options.phase }),
      ...(options.loopBlocks === undefined ? {} : { loopBlocks: options.loopBlocks }),
      onStartSnapshotFault: (error) => report(`A write of the snapshot of the start failed: ${error instanceof Error ? error.name : typeof error}.`),
      onError: (error, failures) => report(`A pass failed (${String(failures)} in sequence): ${error instanceof Error ? error.name : typeof error}.`),
    });
    return {
      instance,
      log,
      snapshotWrites,
      good: () => {
        ready = true;
      },
      files: [() => instance.shapes.close(), () => instance.transit?.close(), () => quotas.close(), () => readings.close(), () => snapshot.store?.close(), () => log.close()],
      release: () => held.lock.release(),
    };
  } catch (error) {
    await held.lock.release();
    throw error;
  }
}
