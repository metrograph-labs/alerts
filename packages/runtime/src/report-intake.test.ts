/**
 * These tests examine the intake of the reports of local producers (AL-242). They examine the checks of a report and the source `report`.
 * They also examine the idempotence by the report id, the routes by subject, the token of the procedure and the call over HTTP.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  add,
  assess,
  categoryOf,
  checkWith,
  EMPTY_STATE,
  incidents,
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
  REPORT_DESCRIPTOR,
  REPORT_FORMAT,
  REPORT_SOURCE,
  REPORT_TOKEN_FILE,
  reportCall,
  reportObservation,
  reportSource,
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

const refusal = (take: () => unknown): TellRefusal => {
  try {
    take();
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
  it("takes a report, and gives its id and the id of its observation", () => {
    const intake = intakeAt({ at: T0 });
    const report = reportOf();
    const receipt = intake.take(report);
    expect(receipt).toEqual({ id: report.id, observation: reportObservation(report, T0).id });
    expect(intake.drain()).toHaveLength(1);
    expect(intake.drain()).toEqual([]);
  });

  it("keeps one observation for the same report in one buffer, also with another order of the keys", () => {
    const intake = intakeAt({ at: T0 });
    const report = reportOf();
    const reversed = Object.fromEntries(Object.entries(report).reverse());
    expect(intake.take(report)).toEqual(intake.take(reversed));
    expect(intake.drain()).toHaveLength(1);
  });

  it("refuses a report with a problem with the code BAD_REQUEST, and names no person", () => {
    const intake = intakeAt({ at: T0 });
    expect(refusal(() => intake.take("text")).code).toBe("BAD_REQUEST");
    expect(refusal(() => intake.take([reportOf()])).code).toBe("BAD_REQUEST");
    expect(refusal(() => intake.take({ ...reportOf(), observation: "0".repeat(64) })).message).toMatch(/observation/u);
    expect(refusal(() => intake.take({ ...reportOf(), headline: 3 })).message).toMatch(/core does not take/u);
    expect(refusal(() => intake.take({ ...reportOf(), extra: true })).code).toBe("BAD_REQUEST");
    // A report of another source, or with an id of another source, could replace a report of that source in the merge.
    expect(refusal(() => intake.take({ ...reportOf(), source: "tell" })).message).toMatch(/source of the report/u);
    expect(refusal(() => intake.take({ ...reportOf(), id: reportId({ source: "tell" as never, key: "example-thing-1", sent: T0 }) })).message).toMatch(/id of the report/u);
    const stranger = refusal(() => intake.take(reportOf({ addresses: ["a-stranger" as PersonId] })));
    expect(stranger.code).toBe("BAD_REQUEST");
    expect(stranger.message).not.toContain("a-stranger");
    expect(intake.drain()).toEqual([]);
    expect(intake.take(reportOf({ addresses: [WATCHER] })).id).toBe(reportOf().id);
  });

  it("refuses a new report with the code TOO_MANY_REQUESTS when the buffer is full, and takes it again after a drain", () => {
    const intake = intakeAt({ at: T0 });
    for (let index = 0; index < REPORT_BUFFER_LIMIT; index += 1) intake.take(reportOf({ key: `example-${index}` }));
    expect(refusal(() => intake.take(reportOf({ key: "example-last" }))).code).toBe("TOO_MANY_REQUESTS");
    // A report that the buffer holds is no new report.
    expect(intake.take(reportOf({ key: "example-0" })).id).toBe(reportOf({ key: "example-0" }).id);
    expect(intake.drain()).toHaveLength(REPORT_BUFFER_LIMIT);
    expect(intake.take(reportOf({ key: "example-last" })).id).toBe(reportOf({ key: "example-last" }).id);
  });
});

describe("the source report (AL-242)", () => {
  it("gives the observations of the buffer, and the map gives each report with the id of its observation", async () => {
    const intake = intakeAt({ at: T0 });
    const source = reportSource(intake, () => T0 + 1_000);
    expect(source.describe()).toBe(REPORT_DESCRIPTOR);
    expect(await fetchReports(intake, T0 + 1_000)).toEqual([]);
    intake.take(reportOf());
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
    intake.take(reportOf());
    const first = await fetchReports(intake, T0 + 1_000);
    intake.take(reportOf());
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
    intake.take(reportOf());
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
