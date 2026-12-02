/**
 * This module holds the intake of the reports of local producers in the runtime (AL-242). A producer gives one report to
 * the procedure `alerts.report` on the loopback listener of the intake of the operator (`tell-intake.ts`). The report goes
 * into a buffer, and the source `report` gives it to the pipeline at its next fetch. The core names no topic of a report.
 *
 * - The one procedures host of the runtime (`procedures-host.ts`) checks the token of each call. The token is in the file `report.token` of the home.
 * - The token of `alerts.tell` gets no call of `alerts.report`, and the token of `alerts.report` gets no other call.
 * - A report has the shape of `reportSchema` of the core, with no field `observation`. The intake gives the observation.
 * - The source of a report is `report`, and its id is `reportId({ source: "report", key, sent })` of the core.
 * - The merge keeps one report for each id. Thus a second call with the same report changes nothing.
 * - A call fails at once when the runtime is down. Thus a producer marks a report as sent only after the call passes.
 * - With the file `reports.ndjson` of the home (AL-243), a call answers only after the line of its report is on the disk.
 *   The file keeps each report until the log has its observation. Thus a stop or a crash after the answer loses no report.
 */
import { open, readFile } from "node:fs/promises";
import { writeFileAtomic } from "@procedures/fs/files";
import { canonicalJson } from "@mark1russell7/rigor-generators";
import { isRecord } from "@mark1russell7/optional/read";
import { Client, createProcedure, HttpTransport, pathToMethod, type AnyProcedure } from "@procedures/client";
import {
  checkWith,
  observationId,
  reportId,
  reportSchema,
  type Instant,
  type MapResult,
  type Observation,
  type ObservationId,
  type Recipient,
  type Report,
  type ReportId,
  type SourceDescriptor,
  type SourceId,
  type SourceProcedures,
} from "@mark1russell7/alerts";
import * as z from "zod";
import { TELL_BASE_PATH, TellRefusal } from "./tell-intake.ts";

/** The source of each report of a local producer, in the id of its report. */
export const REPORT_SOURCE = "report" as SourceId;

/** The path of the procedure that takes a report. */
export const REPORT_PATH: readonly string[] = Object.freeze(["alerts", "report"]);

/** The name of the procedure that takes a report. */
export const REPORT_KEY = "alerts.report";

/** The file of the token of the procedure `alerts.report`, in the home of the runtime. */
export const REPORT_TOKEN_FILE = "report.token";

/** The format of the body of an observation of the source `report`. */
export const REPORT_FORMAT = "alerts-report/1";

/** The most reports in the buffer of the intake. A call after this count has the code `TOO_MANY_REQUESTS`. */
export const REPORT_BUFFER_LIMIT = 1_000;

/** The file of the buffer in the home of the runtime (AL-243). It has one JSON line for each report that the log does not have. */
export const REPORT_FILE = "reports.ndjson";

/** The format of each line of the file `reports.ndjson`. */
export const REPORT_FILE_FORMAT = "alerts-report-file/1";

/** The most bytes in the file `reports.ndjson`: 8 MiB. A call after this size has the code `TOO_MANY_REQUESTS`. */
export const REPORT_FILE_LIMIT: number = 8 * 1024 * 1024;

/** Why the source `report` needs no observe mode (AL-275). */
export const REPORT_SKIP_REASON = "the reports come from the local producers of the owner, with a token, not from an outside feed";

/**
 * The source of the reports of local producers. A fetch reads the buffer of the intake, thus a short interval costs no
 * request. The source covers no area and no kind: its reports go to the persons who watch their areas or their subjects.
 */
export const REPORT_DESCRIPTOR: SourceDescriptor = {
  id: REPORT_SOURCE,
  title: "The reports of local producers",
  origins: [],
  dependsOn: [],
  uses: ["power"],
  kinds: [],
  coverage: "global",
  transport: "push",
  interval: 15_000,
  slowAfter: 5_000,
  auth: "key",
  // The producers are the sessions and the checks of the owner, not a feed with an area (AL-275). The observe mode held the
  // first check report of a producer from the digest. The bound is 5 times the send limit of notices: 30 reports in 1 hour.
  observeSkip: { reason: REPORT_SKIP_REASON, bound: { reports: 30, per: 3_600_000 } },
};

/** One report as a producer gives it: a report of the core with no field `observation`. */
export type ReportInput = Omit<Report, "observation">;

/** The answer of the intake to a report that it took. */
export interface ReportReceipt {
  /** The id of the report. */
  readonly id: ReportId;
  /** The id of the observation of the report. The same report gives the same observation. */
  readonly observation: ObservationId;
}

/** The options of `createReportIntake`. */
export interface ReportIntakeOptions {
  /** The persons of the configuration. A private report names only these persons. */
  readonly recipients: readonly Recipient[];
  /** The time of the wall clock. */
  readonly now: () => Instant;
  /**
   * The file of the buffer in the home of the runtime (AL-243). With it, a report stays in the buffer and in the file until
   * the log has its observation. Without it, the buffer is only in memory, and each drain clears it.
   */
  readonly file?: ReportFileOptions;
}

/** The options of the file of the buffer of the intake (AL-243). */
export interface ReportFileOptions {
  /** The path of the file: the file `reports.ndjson` in the home of the runtime. */
  readonly path: string;
  /** This function tells if the log has an observation. The intake then drops the observation from the buffer and from the file. */
  readonly known: (id: ObservationId) => boolean;
  /** The lines of the file at the start (`readReportFile`). The intake holds each one that the log does not have. */
  readonly stored?: StoredReports;
  /** The most bytes in the file. The default is `REPORT_FILE_LIMIT`. */
  readonly limit?: number;
  /** This function gets each failed write of the file. */
  readonly onFault?: (error: unknown) => void;
}

/** The intake of the reports of local producers: the buffer of the observations that it took. */
export interface ReportIntake {
  /**
   * This function takes one report. With a file, it gives the receipt after the line of the report is on the disk.
   * A second call with the same report waits for the same write.
   * @throws TellRefusal with the code `BAD_REQUEST` for a report with a problem, or `TOO_MANY_REQUESTS` for a full buffer or a full file.
   * @throws Error when the write of the file fails. Then the intake does not hold the report, and the producer calls again.
   */
  take(input: unknown): Promise<ReportReceipt>;
  /**
   * This function gives the observations of the buffer, in their order. Without a file, it clears the buffer.
   * With a file, it first drops each observation that the log has, and it keeps the others. Thus a fetch gives an observation again until the log has it.
   */
  drain(): readonly Observation[];
  /** This function gives the count of the reports in the buffer. */
  size(): number;
  /** This function gives a promise that ends after the last write of the file. */
  flush(): Promise<void>;
}

// A valid observation id for the check of the shape. The intake replaces it with the id of the observation of the report.
const SHAPE_OBSERVATION = observationId({ source: REPORT_SOURCE, contentType: "", body: "" });

// One report of the buffer: its observation, its line of the file, and the write of that line.
interface Held {
  readonly observation: Observation;
  readonly line: string;
  readonly bytes: number;
  written: Promise<void>;
  onDisk: boolean;
}

/**
 * This function gives an intake. Two calls with the same report in one buffer give one observation.
 * With a file, the buffer starts with the stored reports that the log does not have. A report that the log has gets its receipt and no write.
 */
export function createReportIntake(options: ReportIntakeOptions): ReportIntake {
  const file = options.file;
  const limit = file?.limit ?? REPORT_FILE_LIMIT;
  const buffer = new Map<ObservationId, Held>();
  let bytes = 0;
  // True when the file needs a full write from the buffer: after a drop of lines, and after a failed write.
  let dirty = false;
  let writing: Promise<void> = Promise.resolve();
  const fault = (error: unknown): void => file?.onFault?.(error);
  // The writes of the file go one after the other. A failed write does not stop the later writes.
  const queue = (task: () => Promise<void>): Promise<void> => {
    const run = writing.then(task);
    writing = run.catch(() => undefined);
    return run;
  };
  // A fault of the read of the log keeps the report. Thus a later drain gives it again.
  const known = (id: ObservationId): boolean => {
    if (file === undefined) return false;
    try {
      return file.known(id);
    } catch {
      return false;
    }
  };
  const rewrite = async (): Promise<void> => {
    if (file === undefined || !dirty) return;
    const held = [...buffer.values()];
    await writeFileAtomic(file.path, held.map((item) => item.line).join(""), { mode: 0o600 });
    dirty = false;
    for (const item of held) item.onDisk = true;
  };
  const append = async (item: Held): Promise<void> => {
    // A full write wrote the line before, or the log has the report and the intake dropped it.
    if (file === undefined || item.onDisk || buffer.get(item.observation.id) !== item) return;
    if (dirty) return rewrite();
    const handle = await open(file.path, "a", 0o600);
    try {
      await handle.appendFile(item.line, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    item.onDisk = true;
  };
  // This function drops each report that the log has from the buffer, and then writes the file again.
  const prune = (): void => {
    if (file === undefined) return;
    let dropped = false;
    for (const [id, item] of buffer) {
      if (!known(id)) continue;
      buffer.delete(id);
      bytes -= item.bytes;
      dropped = true;
    }
    if (!dropped) return;
    dirty = true;
    queue(rewrite).catch(fault);
  };
  const hold = (observation: Observation, onDisk: boolean): Held => {
    const line = reportLine(observation);
    const item: Held = { observation, line, bytes: Buffer.byteLength(line, "utf8"), written: Promise.resolve(), onDisk };
    buffer.set(observation.id, item);
    bytes += item.bytes;
    return item;
  };

  if (file?.stored !== undefined) {
    for (const observation of file.stored.observations) {
      if (!buffer.has(observation.id) && !known(observation.id)) hold(observation, true);
    }
    // A broken line, a second line of a report and a report that the log has leave the file. The start does not wait for this write.
    if (buffer.size !== file.stored.lines) {
      dirty = true;
      queue(rewrite).catch(fault);
    }
  }

  return {
    async take(input) {
      const report = checkedReport(input, options.recipients);
      const observation = reportObservation(report, options.now());
      const receipt: ReportReceipt = { id: report.id, observation: observation.id };
      const held = buffer.get(observation.id);
      if (held !== undefined) {
        try {
          await held.written;
        } catch {
          throw writeFailure();
        }
        return receipt;
      }
      if (known(observation.id)) return receipt;
      if (buffer.size >= REPORT_BUFFER_LIMIT) prune();
      if (buffer.size >= REPORT_BUFFER_LIMIT) throw new TellRefusal("TOO_MANY_REQUESTS", `The intake holds ${REPORT_BUFFER_LIMIT} reports. It takes more after the next fetch of the source.`);
      if (file === undefined) {
        hold(observation, true);
        return receipt;
      }
      const size = Buffer.byteLength(reportLine(observation), "utf8");
      if (bytes + size > limit) prune();
      if (bytes + size > limit) throw new TellRefusal("TOO_MANY_REQUESTS", `The file of the intake holds its limit of ${limit} bytes. It takes more after the next fetch of the source.`);
      const item = hold(observation, false);
      item.written = queue(() => append(item));
      try {
        await item.written;
      } catch (error) {
        if (buffer.get(observation.id) === item) {
          buffer.delete(observation.id);
          bytes -= item.bytes;
        }
        // After a failed append, the end of the file is possibly a part of the line. Thus the next write is a full write.
        dirty = true;
        fault(error);
        queue(rewrite).catch(fault);
        throw writeFailure();
      }
      return receipt;
    },
    drain() {
      if (file === undefined) {
        const drained = [...buffer.values()].map((item) => item.observation);
        buffer.clear();
        bytes = 0;
        return drained;
      }
      prune();
      return [...buffer.values()].map((item) => item.observation);
    },
    size: () => buffer.size,
    flush: () => writing,
  };
}

// The error of a failed write of the file. It names no path.
const writeFailure = (): Error => new Error("The intake did not write the report to its file. Call again later.");

/** The reports of the file of the buffer at the start (`readReportFile`). */
export interface StoredReports {
  /** The observations of the good lines, in their order. */
  readonly observations: readonly Observation[];
  /** The problems of the file. Each one names a line, and no path. */
  readonly problems: readonly string[];
  /** The count of the lines of the file that are not empty. */
  readonly lines: number;
}

// One line of the file: the format, the time of the take and the body of the observation. The body gives the id.
const lineSchema = z.strictObject({ format: z.literal(REPORT_FILE_FORMAT), taken: z.number(), body: z.string() });

/** This function gives the line of the file for one observation of the source `report`, with its end of line. */
export function reportLine(observation: Observation): string {
  return `${JSON.stringify({ format: REPORT_FILE_FORMAT, taken: observation.fetched, body: observation.body })}\n`;
}

/**
 * This function reads the file of the buffer at the start. A missing file gives no report.
 * A broken line gives a problem, and the read goes on with the next line. A failed read gives a problem and no report.
 * The read keeps at most `REPORT_BUFFER_LIMIT` reports and `limit` bytes.
 */
export async function readReportFile(path: string, limit: number = REPORT_FILE_LIMIT): Promise<StoredReports> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { observations: [], problems: [], lines: 0 };
    return { observations: [], problems: [`The runtime did not read the file ${REPORT_FILE} (${error instanceof Error ? error.name : typeof error}). It starts with no stored report.`], lines: 0 };
  }
  const observations: Observation[] = [];
  const problems: string[] = [];
  let lines = 0;
  let bytes = 0;
  let over = 0;
  for (const [index, line] of text.split("\n").entries()) {
    if (line.trim() === "") continue;
    lines += 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      problems.push(`The line ${index + 1} of the file ${REPORT_FILE} is not JSON. The runtime drops it.`);
      continue;
    }
    const checked = lineSchema.safeParse(parsed);
    if (!checked.success) {
      problems.push(`The line ${index + 1} of the file ${REPORT_FILE} is not of the format ${REPORT_FILE_FORMAT}. The runtime drops it.`);
      continue;
    }
    const size = Buffer.byteLength(line, "utf8") + 1;
    if (observations.length >= REPORT_BUFFER_LIMIT || bytes + size > limit) {
      over += 1;
      continue;
    }
    bytes += size;
    observations.push(bodyObservation(checked.data.body, checked.data.taken));
  }
  if (over > 0) problems.push(`The file ${REPORT_FILE} holds more than ${REPORT_BUFFER_LIMIT} reports or ${limit} bytes. The runtime drops the last ${over === 1 ? "report" : `${over} reports`}.`);
  return { observations, problems, lines };
}

/**
 * This function gives a report that a producer gave, after its checks. The messages of a refusal name no person.
 * @throws TellRefusal with the code `BAD_REQUEST` for a report with a problem.
 */
export function checkedReport(input: unknown, recipients: readonly Recipient[]): ReportInput {
  if (!isRecord(input)) throw new TellRefusal("BAD_REQUEST", "The report is not a JSON object.");
  if ("observation" in input) throw new TellRefusal("BAD_REQUEST", "The report has the field observation. The intake gives the observation: remove the field.");
  const checked = checkWith(reportSchema, { ...input, observation: SHAPE_OBSERVATION });
  if (checked.tag === "err") throw new TellRefusal("BAD_REQUEST", `The core does not take the report. ${checked.error.join(" ")}`);
  const { observation: _shape, ...report } = checked.value;
  if (report.source !== REPORT_SOURCE) throw new TellRefusal("BAD_REQUEST", `The source of the report is not ${REPORT_SOURCE}.`);
  if (report.id !== reportId({ source: REPORT_SOURCE, key: report.key, sent: report.sent })) {
    throw new TellRefusal("BAD_REQUEST", `The id of the report is not reportId of the source ${REPORT_SOURCE}, its key and its sent time.`);
  }
  const known = new Set<string>(recipients.map((recipient) => recipient.watch.person));
  const unknown = (report.addresses ?? []).filter((person) => !known.has(person)).length;
  if (unknown > 0) throw new TellRefusal("BAD_REQUEST", `The field addresses has ${unknown === 1 ? "1 person" : `${unknown} persons`} that the configuration does not have.`);
  return report;
}

/**
 * This function gives the observation of one report. Its body is the canonical JSON of the report. Thus the same report
 * gives the same observation id, and the order of the keys of a call changes nothing.
 * @throws TellRefusal with the code `BAD_REQUEST` when the report has no canonical JSON.
 */
export function reportObservation(report: ReportInput, at: Instant): Observation {
  let body: string;
  try {
    body = canonicalJson({ format: REPORT_FORMAT, report });
  } catch {
    throw new TellRefusal("BAD_REQUEST", "The report has no canonical JSON form.");
  }
  return bodyObservation(body, at);
}

// The observation of the source `report` with a body. The body gives the id, thus the same report gives the same id.
function bodyObservation(body: string, at: Instant): Observation {
  const contentType = "application/json";
  return { id: observationId({ source: REPORT_SOURCE, contentType, body }), source: REPORT_SOURCE, fetched: at, contentType, body, transport: { latency: 0 } };
}

/** This function gives the source `report` of an intake. A fetch gives the observations of the buffer. The map needs no state. */
export function reportSource(intake: ReportIntake, now: () => Instant): SourceProcedures {
  return {
    describe: () => REPORT_DESCRIPTOR,
    fetch: async () => {
      const at = now();
      return { ok: true, observations: intake.drain().map((observation) => ({ ...observation, fetched: at })), complete: true };
    },
    map: ({ observation }) => mapReport(observation),
  };
}

/** This function gives the report of an observation of the source `report`. A report that the schema of the core refuses gives a fatal problem. */
export function mapReport(observation: Observation): MapResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(observation.body);
  } catch {
    return { reports: [], problems: [{ path: "", message: "The body is not JSON.", fatal: true }] };
  }
  const body = z.strictObject({ format: z.literal(REPORT_FORMAT), report: z.unknown() }).safeParse(parsed);
  if (!body.success) return { reports: [], problems: [{ path: "", message: `The body is not of the format ${REPORT_FORMAT}.`, fatal: true }] };
  const value = body.data.report;
  const checked = checkWith(reportSchema, isRecord(value) ? { ...value, observation: observation.id } : value);
  if (checked.tag === "err") return { reports: [], problems: [{ path: "report", message: checked.error.join(" "), fatal: true }] };
  if (checked.value.source !== REPORT_SOURCE) return { reports: [], problems: [{ path: "report.source", message: `The source of the report is not ${REPORT_SOURCE}.`, fatal: true }] };
  return { reports: [checked.value], problems: [] };
}

/** This function gives the procedure `alerts.report` of an intake. */
export function reportProcedures(intake: ReportIntake): AnyProcedure[] {
  return [
    createProcedure()
      .path([...REPORT_PATH])
      .input(z.unknown())
      .output(z.unknown())
      .meta({ description: "Takes one report of a local producer. The runtime gives it to the pipeline as an observation of the source report.", effects: { reads: ["alerts.config"], writes: ["alerts.log"] } })
      .handler(async (input): Promise<unknown> => intake.take(input))
      .build(),
  ];
}

/** The options of `reportCall`. */
export interface ReportCallOptions {
  /** The port of the intake on the loopback address: the field `port` of the entry `tell`. */
  readonly port: number;
  /** The token of the procedure: the text of the file `report.token`. */
  readonly token: string;
  /** The fetch of the requests. The default is the global fetch at the time of each call. */
  readonly fetch?: typeof fetch;
}

/** This function gives the call of the procedure `alerts.report` over HTTP, with the token in the header `Authorization`. */
export function reportCall(options: ReportCallOptions): (report: ReportInput, signal?: AbortSignal) => Promise<unknown> {
  const transport = new HttpTransport({
    baseUrl: `http://127.0.0.1:${options.port}${TELL_BASE_PATH}`,
    defaultHeaders: { Authorization: `Bearer ${options.token}` },
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  });
  const client = new Client(transport);
  const method = pathToMethod(REPORT_PATH);
  return (report, signal) => client.call<ReportInput, unknown>(method, report, signal === undefined ? {} : { signal });
}
