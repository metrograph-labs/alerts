/**
 * These tests examine the intake of the reports of local producers (AL-242). They examine the checks of a report and the source `report`.
 * They also examine the idempotence by the report id, the routes by subject, the token of the procedure and the call over HTTP.
 * The last group examines the file of the buffer (AL-243): the write before the answer, the read at the start and the bounds.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  add,
  assess,
  categoryOf,
  checkWith,
  EMPTY_STATE,
  incidents,
  observeSkipOf,
  reportId,
  reportSchema,
  type Instant,
  type PersonId,
  type PersonWatch,
  type Recipient,
  type Report,
} from "@mark1russell7/alerts";
import { embeddedProcess, service, type ServiceBuilder } from "@mark1russell7/service";
import { ms, seconds } from "@procedures/client";
import { afterEach, describe, expect, it } from "vitest";
import { runtimeHost } from "./procedures-host.ts";
import {
  createReportIntake,
  mapReport,
  REPORT_BUFFER_LIMIT,
  readReportFile,
  REPORT_DESCRIPTOR,
  REPORT_FILE,
  REPORT_FILE_FORMAT,
  REPORT_FORMAT,
  REPORT_SOURCE,
  REPORT_TOKEN_FILE,
  reportCall,
  reportLine,
  reportObservation,
  reportSource,
  type ReportFileOptions,
  type ReportInput,
  type ReportIntake,
} from "./report-intake.ts";
import { readTokenFile, TELL_TOKEN_FILE, TELL_TOKEN_LENGTH, tellCall, tellToken, tokenFile, TellRefusal, type TellIntake } from "./tell-intake.ts";
import type { TellEvent } from "./tell-message.ts";

const T0 = Date.UTC(2026, 10, 29, 18, 0);
const TELL_TOKEN = "fake-tell-token-".padEnd(TELL_TOKEN_LENGTH, "0");
const REPORT_TOKEN = "fake-report-token-".padEnd(TELL_TOKEN_LENGTH, "1");
const WATCHER = "person-watcher" as PersonId;
const OTHER = "person-other" as PersonId;
const PEOPLE: readonly Recipient[] = [
  { watch: { person: WATCHER, places: [], rules: [], subjects: [{ system: "example" }] }, policies: [], addresses: {} },
  { watch: { person: OTHER, places: [], rules: [] }, policies: [], addresses: {} },
];
const ASK: TellEvent = { class: "needs-you", item: "AL-242", text: "The intake takes reports." };

/** This function gives a report of the source `report` with neutral data: a subject of the system `example`, and no area. */
function reportOf(fields: Partial<ReportInput> = {}): ReportInput {
  const key = fields.key ?? "example-thing-1";
  const sent: Instant = fields.sent ?? T0;
  const code = "infra.saas.outage";
  return {
    id: reportId({ source: REPORT_SOURCE, key, sent }),
    source: REPORT_SOURCE,
    origin: "example",
    key,
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code, label: "Service outage" },
    categories: [categoryOf(code)],
    severity: "severe",
    urgency: "immediate",
    certainty: "observed",
    response: ["monitor"],
    sent,
    received: sent,
    expires: sent + 60 * 60_000,
    areas: [],
    about: [{ system: "example", id: "thing" }],
    sender: "example",
    headline: "The example thing is down",
    parameters: {},
    ...fields,
  };
}

const intakeAt = (now: { at: number }): ReportIntake => createReportIntake({ recipients: PEOPLE, now: () => now.at });

const refusal = async (take: () => Promise<unknown>): Promise<TellRefusal> => {
  try {
    await take();
  } catch (error) {
    if (error instanceof TellRefusal) return error;
    throw error;
  }
  throw new Error("The intake took the report.");
};

/** This function gives the reports of one fetch of the source, after the map. */
async function fetchReports(intake: ReportIntake, at: Instant): Promise<Report[]> {
  const source = reportSource(intake, () => at);
  const fetched = await source.fetch({ watch: undefined as never });
  if (!fetched.ok) throw new Error("The fetch failed.");
  return fetched.observations.flatMap((observation) => {
    const mapped = source.map({ observation: observation as never });
    expect(mapped.problems).toEqual([]);
    return [...mapped.reports];
  });
}

describe("the intake of the reports of local producers (AL-242)", () => {
  it("takes a report, and gives its id and the id of its observation", async () => {
    const intake = intakeAt({ at: T0 });
    const report = reportOf();
    const receipt = await intake.take(report);
    expect(receipt).toEqual({ id: report.id, observation: reportObservation(report, T0).id });
    expect(intake.drain()).toHaveLength(1);
    expect(intake.drain()).toEqual([]);
  });

  it("keeps one observation for the same report in one buffer, also with another order of the keys", async () => {
    const intake = intakeAt({ at: T0 });
    const report = reportOf();
    const reversed = Object.fromEntries(Object.entries(report).reverse());
    expect(await intake.take(report)).toEqual(await intake.take(reversed));
    expect(intake.drain()).toHaveLength(1);
  });

  it("refuses a report with a problem with the code BAD_REQUEST, and names no person", async () => {
    const intake = intakeAt({ at: T0 });
    expect((await refusal(() => intake.take("text"))).code).toBe("BAD_REQUEST");
    expect((await refusal(() => intake.take([reportOf()]))).code).toBe("BAD_REQUEST");
    expect((await refusal(() => intake.take({ ...reportOf(), observation: "0".repeat(64) }))).message).toMatch(/observation/u);
    expect((await refusal(() => intake.take({ ...reportOf(), headline: 3 }))).message).toMatch(/core does not take/u);
    expect((await refusal(() => intake.take({ ...reportOf(), extra: true }))).code).toBe("BAD_REQUEST");
    // A report of another source, or with an id of another source, could replace a report of that source in the merge.
    expect((await refusal(() => intake.take({ ...reportOf(), source: "tell" }))).message).toMatch(/source of the report/u);
    expect((await refusal(() => intake.take({ ...reportOf(), id: reportId({ source: "tell" as never, key: "example-thing-1", sent: T0 }) }))).message).toMatch(/id of the report/u);
    const stranger = await refusal(() => intake.take(reportOf({ addresses: ["a-stranger" as PersonId] })));
    expect(stranger.code).toBe("BAD_REQUEST");
    expect(stranger.message).not.toContain("a-stranger");
    expect(intake.drain()).toEqual([]);
    expect((await intake.take(reportOf({ addresses: [WATCHER] }))).id).toBe(reportOf().id);
  });

  it("refuses a new report with the code TOO_MANY_REQUESTS when the buffer is full, and takes it again after a drain", async () => {
    const intake = intakeAt({ at: T0 });
    for (let index = 0; index < REPORT_BUFFER_LIMIT; index += 1) await intake.take(reportOf({ key: `example-${index}` }));
    expect((await refusal(() => intake.take(reportOf({ key: "example-last" })))).code).toBe("TOO_MANY_REQUESTS");
    // A report that the buffer holds is no new report.
    expect((await intake.take(reportOf({ key: "example-0" }))).id).toBe(reportOf({ key: "example-0" }).id);
    expect(intake.drain()).toHaveLength(REPORT_BUFFER_LIMIT);
    expect((await intake.take(reportOf({ key: "example-last" }))).id).toBe(reportOf({ key: "example-last" }).id);
  });
});

describe("the source report (AL-242)", () => {
  it("gives the observations of the buffer, and the map gives each report with the id of its observation", async () => {
    const intake = intakeAt({ at: T0 });
    const source = reportSource(intake, () => T0 + 1_000);
    expect(source.describe()).toBe(REPORT_DESCRIPTOR);
    // The source skips the observe mode with a reason and a bound (AL-275).
    expect(observeSkipOf(REPORT_DESCRIPTOR)).toEqual({ reason: expect.stringContaining("local producers"), bound: { reports: 30, per: 3_600_000 } });
    expect(await fetchReports(intake, T0 + 1_000)).toEqual([]);
    await intake.take(reportOf());
    const [report] = await fetchReports(intake, T0 + 1_000);
    if (report === undefined) throw new Error("The map gave no report.");
    expect(checkWith(reportSchema, report).tag).toBe("ok");
    expect(report).toEqual({ ...reportOf(), observation: reportObservation(reportOf(), T0).id });
  });

  it("gives a fatal problem for a body of another format, a report that the schema refuses, and a report of another source", () => {
    const observation = reportObservation(reportOf(), T0);
    expect(mapReport({ ...observation, body: "{" }).problems).toEqual([expect.objectContaining({ fatal: true })]);
    expect(mapReport({ ...observation, body: JSON.stringify({ format: "other/1", report: reportOf() }) }).problems).toEqual([expect.objectContaining({ fatal: true })]);
    expect(mapReport({ ...observation, body: JSON.stringify({ format: REPORT_FORMAT, report: { id: "x" } }) })).toEqual({ reports: [], problems: [expect.objectContaining({ path: "report", fatal: true })] });
    expect(mapReport({ ...observation, body: JSON.stringify({ format: REPORT_FORMAT, report: { ...reportOf(), source: "tell" } }) }).problems).toEqual([expect.objectContaining({ path: "report.source" })]);
  });

  it("is idempotent by the report id: a second call of the same report, in a later fetch, changes no merge state and no incident", async () => {
    const intake = intakeAt({ at: T0 });
    await intake.take(reportOf());
    const first = await fetchReports(intake, T0 + 1_000);
    await intake.take(reportOf());
    const second = await fetchReports(intake, T0 + 20_000);
    expect(second).toEqual(first);
    const once = add(EMPTY_STATE, { reports: first });
    const twice = add(once, { reports: second });
    expect(twice).toEqual(once);
    expect(incidents(twice, T0 + 30_000)).toEqual(incidents(once, T0 + 30_000));
    expect(incidents(twice, T0 + 30_000).map((incident) => incident.reports.length)).toEqual([1]);
  });

  it("routes a report with a subject and no area to a person who watches the system of the subject, and not to a person with no such watch", async () => {
    const intake = intakeAt({ at: T0 });
    await intake.take(reportOf());
    const reports = await fetchReports(intake, T0 + 1_000);
    const [incident] = incidents(add(EMPTY_STATE, { reports }), T0 + 1_000);
    if (incident === undefined) throw new Error("The merge gave no incident.");
    const watcher: PersonWatch = { person: WATCHER, places: [], rules: [], subjects: [{ system: "example" }] };
    const other: PersonWatch = { person: OTHER, places: [], rules: [] };
    const reached = assess(incident, watcher, [], undefined, T0 + 1_000);
    expect(reached.level).not.toBe("none");
    expect(reached.reasons).toContainEqual({ kind: "subject", subject: { system: "example" } });
    expect(assess(incident, other, [], undefined, T0 + 1_000)).toMatchObject({ level: "none", reasons: [{ kind: "no-subject" }] });
  });
});

/** A service with short stages, as in the test of the intake of the operator. */
function serviceOf(name: string): ServiceBuilder {
  return service(name)
    .readiness({ type: "debounce", interval: seconds(5), failAfter: 3, recoverAfter: 1 })
    .liveness({ type: "window", failAfter: seconds(45) })
    .startup(seconds(10))
    .phase("fail readiness", ms(10))
    .phase("stop intake", ms(500))
    .phase("drain", ms(1000))
    .phase("close transports", ms(500))
    .phase("stop the poller", ms(100))
    .phase("tear down dependencies", ms(500))
    .phase("close the health server", ms(100))
    .cooperativeWindow(ms(500))
    .onRepeatSignal("ignore");
}

describe("the procedure alerts.report on the host of the intake (AL-242)", () => {
  const tellIntake = (counts: { takes: number }): TellIntake => ({
    take: () => {
      counts.takes += 1;
      return { persons: 1, link: "none" };
    },
    drain: () => [],
  });

  it("takes a report with its own token, refuses each token on the procedure of the other, and fails at once when the host is down", async () => {
    const counts = { takes: 0 };
    const intake = intakeAt({ at: T0 });
    const host = runtimeHost({ tell: { intake: tellIntake(counts), token: TELL_TOKEN, port: 0, report: { intake, token: REPORT_TOKEN } } });
    const life = await host.declare(serviceOf("report-test")).run({ process: embeddedProcess() });
    let port = 0;
    try {
      const address = host.info.endpoints().find((endpoint) => endpoint.type === "http")?.address;
      if (address === undefined) throw new Error("The host has no HTTP endpoint.");
      port = Number(new URL(address).port);
      const report = reportOf();
      expect(await reportCall({ port, token: REPORT_TOKEN })(report)).toEqual({ id: report.id, observation: reportObservation(report, T0).id });
      // A second call with the same report passes, and the buffer keeps one observation.
      expect(await reportCall({ port, token: REPORT_TOKEN })(report)).toEqual({ id: report.id, observation: reportObservation(report, T0).id });
      // The token of the intake of the operator gets no call of alerts.report, and the token of the reports gets no call of alerts.tell.
      await expect(reportCall({ port, token: TELL_TOKEN })(report)).rejects.toThrow();
      await expect(tellCall({ port, token: REPORT_TOKEN })(ASK)).rejects.toThrow();
      expect(await tellCall({ port, token: TELL_TOKEN })(ASK)).toEqual({ persons: 1, link: "none" });
      // The plain HTTP shape of a producer: POST to the base path and the path of the procedure, with the Bearer token.
      const plain = await fetch(`${address}/alerts/report`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${REPORT_TOKEN}` }, body: JSON.stringify(reportOf({ key: "example-thing-2" })) });
      expect(plain.status).toBe(200);
      const refused = await fetch(`${address}/alerts/report`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${REPORT_TOKEN}` }, body: JSON.stringify({ ...reportOf(), source: "tell" }) });
      expect(refused.status).toBe(400);
      const wrongToken = await fetch(`${address}/alerts/report`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${TELL_TOKEN}` }, body: JSON.stringify(reportOf()) });
      expect(wrongToken.status).toBe(401);
      expect(counts.takes).toBe(1);
      expect(intake.drain()).toHaveLength(2);
    } finally {
      await life.shutdown("the test ended");
      expect(await life.done).toBe(0);
    }
    // With no listener, the call fails at once. Thus the producer does not mark the report as sent.
    await expect(reportCall({ port, token: REPORT_TOKEN })(reportOf())).rejects.toThrow();
  });

  it("refuses a short token of the reports, and the token of the intake as the token of the reports", () => {
    const counts = { takes: 0 };
    const intake = intakeAt({ at: T0 });
    expect(() => runtimeHost({ tell: { intake: tellIntake(counts), token: TELL_TOKEN, port: 0, report: { intake, token: "short-report" } } })).toThrow(/reports has fewer than/u);
    expect(() => runtimeHost({ tell: { intake: tellIntake(counts), token: TELL_TOKEN, port: 0, report: { intake, token: TELL_TOKEN } } })).toThrow(/own token file/u);
    try {
      runtimeHost({ tell: { intake: tellIntake(counts), token: TELL_TOKEN, port: 0, report: { intake, token: TELL_TOKEN } } });
    } catch (error) {
      expect(String(error)).not.toContain(TELL_TOKEN);
    }
  });
});

describe("the token file of the reports (AL-242)", () => {
  const homes: string[] = [];
  afterEach(async () => {
    for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
  });

  it("makes the file report.token apart from the file tell.token, and gives the same token at each later call", async () => {
    const folder = await mkdtemp(join(tmpdir(), "alerts-report-"));
    homes.push(folder);
    expect(await readTokenFile(folder, REPORT_TOKEN_FILE)).toBeUndefined();
    const token = await tokenFile(folder, REPORT_TOKEN_FILE);
    expect(token.length).toBeGreaterThanOrEqual(TELL_TOKEN_LENGTH);
    expect(await tokenFile(folder, REPORT_TOKEN_FILE)).toBe(token);
    expect((await readFile(join(folder, REPORT_TOKEN_FILE), "utf8")).trim()).toBe(token);
    expect(await tellToken(folder)).not.toBe(token);
    expect(REPORT_TOKEN_FILE).not.toBe(TELL_TOKEN_FILE);
  });
});

describe("the file of the buffer of the intake (AL-243)", () => {
  const homes: string[] = [];
  afterEach(async () => {
    for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
  });
  const homeOf = async (): Promise<string> => {
    const folder = await mkdtemp(join(tmpdir(), "alerts-report-file-"));
    homes.push(folder);
    return folder;
  };
  const linesOf = async (path: string): Promise<string[]> => (await readFile(path, "utf8")).split("\n").filter((line) => line !== "");
  const durable = (path: string, logged: Set<string>, more: Partial<ReportFileOptions> = {}): ReportIntake =>
    createReportIntake({ recipients: PEOPLE, now: () => T0, file: { path, known: (id) => logged.has(id), ...more } });

  it("writes one line for each new report before the answer, and a new intake gives the reports of the file", async () => {
    const path = join(await homeOf(), REPORT_FILE);
    const intake = durable(path, new Set());
    const receipt = await intake.take(reportOf());
    await intake.take(reportOf());
    await intake.take(reportOf({ key: "example-thing-2" }));
    const lines = [reportOf(), reportOf({ key: "example-thing-2" })].map((report) => reportLine(reportObservation(report, T0)).trimEnd());
    expect(await linesOf(path)).toEqual(lines);
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
    const stored = await readReportFile(path);
    expect(stored).toEqual({ observations: [reportObservation(reportOf(), T0), reportObservation(reportOf({ key: "example-thing-2" }), T0)], problems: [], lines: 2 });
    const next = durable(path, new Set(), { stored });
    expect(next.size()).toBe(2);
    expect(next.drain().map((observation) => observation.id)).toEqual([receipt.observation, reportObservation(reportOf({ key: "example-thing-2" }), T0).id]);
  });

  it("keeps a drained report until the log has it, then drops it from the buffer and the file", async () => {
    const path = join(await homeOf(), REPORT_FILE);
    const logged = new Set<string>();
    const intake = durable(path, logged);
    const { observation } = await intake.take(reportOf());
    expect(intake.drain()).toHaveLength(1);
    // The log does not have the observation, for example after a failed write of the log. The next fetch gives it again.
    expect(intake.drain()).toHaveLength(1);
    logged.add(observation);
    expect(intake.drain()).toEqual([]);
    await intake.flush();
    expect(await linesOf(path)).toEqual([]);
    // A report that the log has gets its receipt, and the intake writes no line for it.
    expect(await intake.take(reportOf())).toEqual({ id: reportOf().id, observation });
    expect(intake.size()).toBe(0);
    expect(await linesOf(path)).toEqual([]);
  });

  it("gives a problem for each broken line, keeps the good lines, and writes the file again without the broken lines", async () => {
    const path = join(await homeOf(), REPORT_FILE);
    const good = reportLine(reportObservation(reportOf(), T0));
    await writeFile(path, `${good}{"format":"${REPORT_FILE_FORMAT}","taken":\n{"format":"other/1","taken":1,"body":"{}"}\n\n${good}`);
    const stored = await readReportFile(path);
    expect(stored.observations).toEqual([reportObservation(reportOf(), T0), reportObservation(reportOf(), T0)]);
    expect(stored.lines).toBe(4);
    expect(stored.problems).toEqual([
      `The line 2 of the file ${REPORT_FILE} is not JSON. The runtime drops it.`,
      `The line 3 of the file ${REPORT_FILE} is not of the format ${REPORT_FILE_FORMAT}. The runtime drops it.`,
    ]);
    expect(stored.problems.join(" ")).not.toContain(path);
    const intake = durable(path, new Set(), { stored });
    expect(intake.size()).toBe(1);
    await intake.flush();
    expect(await readFile(path, "utf8")).toBe(good);
    // A missing file gives no report and no problem.
    expect(await readReportFile(join(await homeOf(), REPORT_FILE))).toEqual({ observations: [], problems: [], lines: 0 });
  });

  it("refuses a new report with the code TOO_MANY_REQUESTS when the file holds its limit, and takes it after the log has an old report", async () => {
    const path = join(await homeOf(), REPORT_FILE);
    const logged = new Set<string>();
    const one = Buffer.byteLength(reportLine(reportObservation(reportOf({ key: "example-0" }), T0)), "utf8");
    const intake = durable(path, logged, { limit: one * 2 });
    await intake.take(reportOf({ key: "example-0" }));
    const { observation } = await intake.take(reportOf({ key: "example-1" }));
    const full = await refusal(() => intake.take(reportOf({ key: "example-2" })));
    expect(full.code).toBe("TOO_MANY_REQUESTS");
    expect(full.message).not.toContain(path);
    logged.add(observation);
    expect((await intake.take(reportOf({ key: "example-2" }))).id).toBe(reportOf({ key: "example-2" }).id);
    expect(intake.size()).toBe(2);
    await intake.flush();
    expect(await linesOf(path)).toHaveLength(2);
    // The read of the file at the start keeps the same bound.
    await writeFile(path, reportLine(reportObservation(reportOf({ key: "example-0" }), T0)).repeat(3));
    const stored = await readReportFile(path, one * 2);
    expect(stored.observations).toHaveLength(2);
    expect(stored.problems).toEqual([expect.stringMatching(/drops the last report\.$/u)]);
  });

  it("answers an error that names no path when the write fails, and does not hold the report", async () => {
    const path = join(await homeOf(), "missing-folder", REPORT_FILE);
    const faults: unknown[] = [];
    const intake = durable(path, new Set(), { onFault: (error) => faults.push(error) });
    const failed = await intake.take(reportOf()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(String(failed)).toMatch(/did not write the report/u);
    expect(String(failed)).not.toContain(path);
    expect(intake.size()).toBe(0);
    expect(intake.drain()).toEqual([]);
    expect(faults.length).toBeGreaterThan(0);
  });

  it("gives the same write to a second call with the same report during the write", async () => {
    const path = join(await homeOf(), REPORT_FILE);
    const intake = durable(path, new Set());
    const [first, second] = await Promise.all([intake.take(reportOf()), intake.take(reportOf())]);
    expect(second).toEqual(first);
    expect(await linesOf(path)).toHaveLength(1);
  });
});
