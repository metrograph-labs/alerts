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
 */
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
}

/** The intake of the reports of local producers: the buffer of the observations that it took. */
export interface ReportIntake {
  /**
   * This function takes one report. It gives the receipt, or it throws a `TellRefusal`.
   * @throws TellRefusal with the code `BAD_REQUEST` for a report with a problem, or `TOO_MANY_REQUESTS` for a full buffer.
   */
  take(input: unknown): ReportReceipt;
  /** This function gives the observations that the intake took since the last call, in their order, and clears the buffer. */
  drain(): readonly Observation[];
}

// A valid observation id for the check of the shape. The intake replaces it with the id of the observation of the report.
const SHAPE_OBSERVATION = observationId({ source: REPORT_SOURCE, contentType: "", body: "" });

/** This function gives an intake with an empty buffer. Two calls with the same report in one buffer give one observation. */
export function createReportIntake(options: ReportIntakeOptions): ReportIntake {
  let buffer = new Map<ObservationId, Observation>();
  return {
    take(input) {
      const report = checkedReport(input, options.recipients);
      const observation = reportObservation(report, options.now());
      if (!buffer.has(observation.id)) {
        if (buffer.size >= REPORT_BUFFER_LIMIT) throw new TellRefusal("TOO_MANY_REQUESTS", `The intake holds ${REPORT_BUFFER_LIMIT} reports. It takes more after the next fetch of the source.`);
        buffer.set(observation.id, observation);
      }
      return { id: report.id, observation: observation.id };
    },
    drain() {
      const drained = [...buffer.values()];
      buffer = new Map();
      return drained;
    },
  };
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
  const contentType = "application/json";
  let body: string;
  try {
    body = canonicalJson({ format: REPORT_FORMAT, report });
  } catch {
    throw new TellRefusal("BAD_REQUEST", "The report has no canonical JSON form.");
  }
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
