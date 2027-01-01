/**
 * A replay of short and long losses of the coverage through the runtime, its log and its delivery. The events are
 * not the events of a live copy. They have the form of the store: each pass writes its fetches, its system reports and its
 * sends to the log. The losses have the form of the losses of 2026-12-30: two failed reads in a row and a passed read one
 * minute later, three times in each of two copies.
 */
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { reportId, type ChannelId, type ChannelProcedures, type EscalationPolicy, type Level, type Message, type Observation, type ObservationId, type PersonId, type PlaceId, type Recipient, type Report, type SourceId, type SourceProcedures, type WatchedPlace } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { afterEach, describe, expect, it } from "vitest";
import { openRuntimeLog, type RuntimeLog } from "./log.ts";
import { openRuntime, type RuntimeOptions } from "./runtime.ts";
import { countCoverage, COVERAGE_REPORTS_METRIC } from "./telemetry.ts";

const T0 = Date.UTC(2026, 11, 30, 8);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const TORNADO = "met.tornado";
const PUSH = "push" as ChannelId;
// A public place in Kansas: Sedgwick County KS.
const KANSAS: WatchedPlace = { id: "place:a" as PlaceId, codes: [{ system: "ugc", code: "KSZ083" }], bufferKm: 0 };
const VIEW: RuntimeOptions["view"] = { places: [KANSAS], kinds: [TORNADO], expectations: [], delay: { quantile: 0.9, level: 0.9 } };
// Each level has a push. Thus each message of the test names the level that the loss reached.
const LEVELS: readonly Level[] = ["notice", "urgent", "life-safety"];
const POLICIES = LEVELS.map((level): EscalationPolicy => ({ level, steps: [{ channel: PUSH, at: 0 }], exhaustedAfter: 20 * MINUTE }));
const RECIPIENT: Recipient = { watch: { person: "person-1" as PersonId, places: [KANSAS.id], rules: [] }, policies: POLICIES, addresses: { push: { user: "fake-user" } } };

// A tornado warning for the place, from the source of its observation.
function warning(seen: Observation, sent: number): Report {
  return {
    id: reportId({ source: seen.source, key: "w1", sent }),
    source: seen.source,
    origin: "nws",
    key: "w1",
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: TORNADO, label: "Tornado Warning", significance: "warning" },
    categories: ["met"],
    severity: "extreme",
    urgency: "immediate",
    certainty: "observed",
    response: ["shelter"],
    sent,
    received: seen.fetched,
    expires: sent + 45 * MINUTE,
    areas: [{ type: "code", system: "ugc", code: "KSZ083" }],
    about: [],
    sender: "w-nws.webmaster@noaa.gov",
    headline: "Tornado Warning",
    observation: seen.id,
    parameters: {},
  };
}

// The faults of a script: the source `line` fails while the minute is in a span, and `radio` gives a warning from a minute.
// With `all`, the two sources fail, as in a break of the line of a host.
interface Script {
  readonly down: readonly (readonly [from: number, to: number])[];
  readonly all?: true;
  readonly warnAt?: number;
}

// Two independent sources of one kind. The kind needs both, thus a fault of one of them is a loss of the coverage.
function sourcesOf(script: Script, now: () => number): SourceProcedures[] {
  const minute = (): number => (now() - T0) / MINUTE;
  const source = (name: string): SourceProcedures => {
    const id = name as SourceId;
    return {
      describe: () => ({ id, title: `The source ${name}`, origins: ["nws"], dependsOn: [`provider:${name}`], uses: ["internet"], kinds: ["met"], coverage: "global", transport: "poll", interval: MINUTE, slowAfter: 10 * SECOND, auth: "none" }),
      fetch: async () => {
        const at = minute();
        if ((name === "line" || script.all === true) && script.down.some(([from, to]) => at >= from && at < to)) return { ok: false, failure: { kind: "network", message: "The line of the host is down." } };
        const warns = name === "radio" && script.warnAt !== undefined && at >= script.warnAt;
        return { ok: true, observations: [{ id: `${name}:${warns ? "w1" : "none"}` as ObservationId, source: id, fetched: now(), contentType: "application/json", body: "{}", transport: { latency: 0 } }], complete: true };
      },
      map: ({ observation }) => ({ reports: observation.id === "radio:w1" ? [warning(observation, T0 + script.warnAt! * MINUTE)] : [], problems: [] }),
    };
  };
  return [source("line"), source("radio")];
}

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function logFile(): string {
  const folder = mkdtempSync(join(tmpdir(), "coverage-hold-"));
  folders.push(folder);
  return join(folder, "runtime.db");
}

/** One copy: its log, its runtime and the messages of its channel. `stops` are the minutes in which the copy does not run. */
async function replay(script: Script, until: number, options: { readonly hold?: number; readonly stop?: readonly [from: number, to: number] } = {}) {
  const clock = fakeWallClock(T0);
  const sent: { readonly minute: number; readonly level: Level; readonly title: string }[] = [];
  const minute = (): number => (clock.now() - T0) / MINUTE;
  const channel: ChannelProcedures = {
    describe: () => ({ id: PUSH, title: "Push", dependsOn: [], uses: ["internet"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 }),
    send: async ({ message }: { readonly message: Message }) => {
      sent.push({ minute: minute(), level: message.level, title: message.title });
      return { ok: true, receipt: { receipt: `push-${sent.length}` }, accepted: clock.now() };
    },
    status: async () => ({ state: "delivered", at: clock.now() }),
    cancel: async () => {},
  };
  const path = logFile();
  const view = options.hold === undefined ? VIEW : { ...VIEW, coverageHold: options.hold };
  const run = async (end: number): Promise<RuntimeLog> => {
    const log = openRuntimeLog(path);
    const runtime = openRuntime({
      log,
      clock,
      sources: sourcesOf(script, () => clock.now()),
      watch: () => ({ places: [KANSAS], kinds: [TORNADO] }),
      view,
      run: `run-${clock.now()}`,
      delivery: { recipients: [RECIPIENT], channels: [channel], pollEvery: 30 * SECOND, retry: 15 * SECOND, callLimit: 10 * SECOND, flightLimit: 40 * SECOND },
    });
    for (;;) {
      const pass = await runtime.pass();
      const next = Math.min(pass.wakeAt ?? Infinity, T0 + end * MINUTE);
      if (clock.now() >= T0 + end * MINUTE) return log;
      await clock.advance(Math.max(1, next - clock.now()));
    }
  };
  if (options.stop !== undefined) {
    (await run(options.stop[0])).close();
    await clock.advance((options.stop[1] - options.stop[0]) * MINUTE);
  }
  const log = await run(until);
  const reports = [...log.read()].flatMap((event) => (event.type === "system" ? event.reports : [])).filter((report) => report.kind.code.startsWith("system.coverage"));
  log.close();
  const losses = reports.map((report) => ({ minute: (report.received - T0) / MINUTE, op: report.op, severity: report.severity, start: report.parameters["since"] === undefined ? undefined : (Number(report.parameters["since"][0]) - T0) / MINUTE }));
  return { reports, losses, urgent: sent.filter((message) => message.title.includes("Coverage")) };
}

describe("a replay of the losses of the coverage", () => {
  // Reads at 10 and 11 fail, and the read at 12 passes. The state is failing from 11 to 12.
  const SHORT: Script = { down: [[10, 12], [40, 42], [70, 72]] };
  // In the second copy, each source fails at the same time, and the losses come closer together.
  const COPIES: readonly Script[] = [SHORT, { down: [[14, 16], [21, 23], [31, 33]], all: true }];

  it("gives no urgent push for the three short losses of each of two copies", async () => {
    for (const [index, script] of COPIES.entries()) {
      const copy = `copy ${index + 1}`;
      const { losses, urgent } = await replay(script, 90);
      expect(urgent, copy).toEqual([]);
      expect(losses, copy).toEqual(
        script.down.flatMap(([start]) => [
          { minute: start + 1, op: "alert", severity: "minor", start },
          { minute: start + 2, op: "cancel", severity: "minor", start: undefined },
        ]),
      );
    }
  });

  it("gives an urgent push for each of these losses with no hold time", async () => {
    const { urgent } = await replay({ ...SHORT, all: true }, 90, { hold: 0 });
    expect(urgent.map(({ minute, level }) => [minute, level])).toEqual([[11, "urgent"], [41, "urgent"], [71, "urgent"]]);
  });

  it("gives one urgent push for a loss of each source for ten minutes, five minutes after its first failed read", async () => {
    const { losses, urgent } = await replay({ down: [[10, 20]], all: true }, 40);
    expect(urgent.map(({ minute, level }) => [minute, level])).toEqual([[15, "urgent"]]);
    expect(losses).toEqual([
      { minute: 11, op: "alert", severity: "minor", start: 10 },
      { minute: 15, op: "update", severity: "severe", start: 10 },
      { minute: 20, op: "cancel", severity: "minor", start: undefined },
    ]);
  });

  it("gives one push at once for a loss during an active threat, and for a threat that starts in the hold time", async () => {
    const during = await replay({ down: [[10, 20]], warnAt: 5 }, 40);
    expect(during.urgent.map(({ minute, level }) => [minute, level])).toEqual([[11, "urgent"]]);
    const later = await replay({ down: [[10, 20]], warnAt: 13 }, 40);
    expect(later.urgent.map(({ minute, level }) => [minute, level])).toEqual([[13, "urgent"]]);
  });

  it("keeps the first time of a loss across a restart", async () => {
    const { losses, urgent } = await replay({ down: [[10, 20]], all: true }, 40, { stop: [12.5, 13.25] });
    expect(urgent.map(({ minute, level }) => [minute, level])).toEqual([[15, "urgent"]]);
    // The reads after the restart come 15 s after the full minute. The hold time still ends at minute 15.
    expect(losses.map(({ minute, start }) => [minute, start])).toEqual([[11, 10], [15, 10], [20.25, undefined]]);
    // The hold time ends while the copy is stopped. The first pass after the restart tells of the loss.
    const late = await replay({ down: [[10, 20]], all: true }, 40, { stop: [12.5, 17.25] });
    expect(late.urgent.map(({ minute, level }) => [minute, level])).toEqual([[17.25, "urgent"]]);
  });

  it("counts the reports of the coverage by their state, and names no kind and no place", async () => {
    const { reports } = await replay({ down: [[10, 20], [30, 32]], all: true }, 40);
    const reader = new PullMetricReader();
    countCoverage([...reports, { ...reports[0]!, severity: "moderate" }], new MeterProvider({ readers: [reader] }).getMeter("test"));
    const readings = (await collectReadings(reader, T0)).readings;
    expect(readings.map((reading) => [reading.series, reading.value]).sort()).toEqual([
      [`${COVERAGE_REPORTS_METRIC}{alerts.coverage.state="ended"}`, 2],
      [`${COVERAGE_REPORTS_METRIC}{alerts.coverage.state="held"}`, 2],
      [`${COVERAGE_REPORTS_METRIC}{alerts.coverage.state="severe"}`, 1],
      [`${COVERAGE_REPORTS_METRIC}{alerts.coverage.state="unproven"}`, 1],
    ]);
  });
});
