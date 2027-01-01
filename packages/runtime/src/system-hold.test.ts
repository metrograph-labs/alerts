/**
 * A replay of the first night with phone messages, 2027-01-01, through the runtime, its log and its delivery. Three
 * messages went out: two for a short fault of one feed, at 03:20 and 03:57 UTC, and one for a block of the event loop of
 * 1.0 second at 06:05 UTC. The events are not the events of a live copy. They have the times and the forms of these faults.
 */
import { MeterProvider } from "@opentelemetry/sdk-metrics";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { COPY_SUBJECT, SOURCE_SUBJECT, type ChannelId, type ChannelProcedures, type EscalationPolicy, type Level, type LoopBlock, type Message, type ObservationId, type PersonId, type PlaceId, type Recipient, type Report, type SourceId, type SourceProcedures, type SystemHold, type WatchedPlace } from "@mark1russell7/alerts";
import { collectReadings, PullMetricReader } from "@mark1russell7/otel-ts/pull";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { afterEach, describe, expect, it } from "vitest";
import { openRuntimeLog } from "./log.ts";
import { openRuntime } from "./runtime.ts";
import { countSystem, SYSTEM_REPORTS_METRIC } from "./telemetry.ts";

const MINUTE = 60_000;
const at = (text: string): number => Date.parse(`2027-01-01T${text}:00Z`);
const clockText = (time: number): string => new Date(time).toISOString().slice(11, 16);
const TORNADO = "met.tornado";
const PUSH = "push" as ChannelId;
// A public place in Kansas: Sedgwick County KS.
const KANSAS: WatchedPlace = { id: "place:a" as PlaceId, codes: [{ system: "ugc", code: "KSZ083" }], bufferKm: 0 };
const FEEDS = ["line", "radio"] as const;
type Feed = (typeof FEEDS)[number];
const LOUD: readonly Level[] = ["notice", "urgent", "life-safety"];
const POLICIES: readonly EscalationPolicy[] = [
  { level: "digest", steps: [{ channel: PUSH, at: 0 }], exhaustedAfter: 0, daily: { zone: "UTC", time: "08:00" } },
  ...LOUD.map((level): EscalationPolicy => ({ level, steps: [{ channel: PUSH, at: 0 }], exhaustedAfter: 20 * MINUTE })),
];
// The person operates the system, thus the person watches each feed and the copy.
const OPERATOR: Recipient = {
  watch: { person: "person-1" as PersonId, places: [KANSAS.id], subjects: [...FEEDS.map((id) => ({ system: SOURCE_SUBJECT, id })), { system: COPY_SUBJECT, id: "this" }], rules: [] },
  policies: POLICIES,
  addresses: { push: { user: "fake-user" } },
};

/** The faults of a night: the spans in which each feed fails, and the blocks of the event loop. */
interface Night {
  readonly down: Partial<Record<Feed, readonly (readonly [from: string, to: string])[]>>;
  readonly blocks?: readonly (readonly [at: string, size: number])[];
  readonly until: string;
  readonly holds?: readonly SystemHold[];
  /** The time of a restart of the copy. */
  readonly restart?: string;
}

const FIRST_NIGHT: Night = { down: { line: [["03:18", "03:25"], ["03:55", "04:02"]] }, blocks: [["06:05", 1_000]], until: "09:00" };

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

async function replay(night: Night) {
  const clock = fakeWallClock(at("03:00"));
  const sent: { readonly time: string; readonly level: Level; readonly title: string; readonly body: string }[] = [];
  const reports: Report[] = [];
  const channel: ChannelProcedures = {
    describe: () => ({ id: PUSH, title: "Push", dependsOn: [], uses: ["internet"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 }),
    send: async ({ message }: { readonly message: Message }) => {
      sent.push({ time: clockText(clock.now()), level: message.level, title: message.title, body: message.body });
      return { ok: true, receipt: { receipt: `push-${sent.length}` }, accepted: clock.now() };
    },
    status: async () => ({ state: "delivered", at: clock.now() }),
    cancel: async () => {},
  };
  const source = (name: Feed): SourceProcedures => {
    const id = name as string as SourceId;
    return {
      describe: () => ({ id, title: `The feed ${name}`, origins: ["nws"], dependsOn: [`provider:${name}`], uses: ["internet"], kinds: ["met"], coverage: "global", transport: "poll", interval: MINUTE, slowAfter: 10_000, auth: "none" }),
      fetch: async () => {
        const now = clock.now();
        if (night.down[name]?.some(([from, to]) => now >= at(from) && now < at(to)) === true) return { ok: false, failure: { kind: "network", message: "The feed gives no answer." } };
        return { ok: true, observations: [{ id: `${name}:none` as ObservationId, source: id, fetched: now, contentType: "application/json", body: "{}", transport: { latency: 0 } }], complete: true };
      },
      map: () => ({ reports: [], problems: [] }),
    };
  };
  const folder = mkdtempSync(join(tmpdir(), "system-hold-"));
  folders.push(folder);
  const blocks = (): readonly LoopBlock[] => (night.blocks ?? []).map(([time, size]) => ({ at: at(time), size })).filter((block) => block.at + block.size <= clock.now());
  const run = async (end: number): Promise<void> => {
    const log = openRuntimeLog(join(folder, "runtime.db"));
    const runtime = openRuntime({
      log,
      clock,
      sources: FEEDS.map(source),
      watch: () => ({ places: [KANSAS], kinds: [TORNADO] }),
      view: { places: [KANSAS], kinds: [TORNADO], expectations: [], delay: { quantile: 0.9, level: 0.9 }, ...(night.holds === undefined ? {} : { systemHolds: night.holds }) },
      run: `run-${clock.now()}`,
      blocks,
      delivery: { recipients: [OPERATOR], channels: [channel], pollEvery: 30_000, retry: 15_000, callLimit: 10_000, flightLimit: 40_000 },
    });
    while (clock.now() < end) {
      const pass = await runtime.pass();
      await clock.advance(Math.max(1, Math.min(pass.wakeAt ?? Infinity, end) - clock.now()));
    }
    reports.splice(0, reports.length, ...[...log.read()].flatMap((event) => (event.type === "system" ? event.reports : [])));
    log.close();
  };
  if (night.restart !== undefined) await run(at(night.restart));
  await run(at(night.until));
  return { reports, phone: sent.filter((message) => message.level !== "digest"), digests: sent.filter((message) => message.level === "digest") };
}

describe("a replay of the night of 2027-01-01", () => {
  it("sends no phone message for the three faults, and the daily digest tells each of them", async () => {
    const { phone, digests } = await replay(FIRST_NIGHT);
    expect(phone).toEqual([]);
    expect(digests.map(({ time }) => time)).toEqual(["08:00"]);
    const [body] = digests.map((digest) => digest.body);
    expect(body).toContain("The feed line: the fetches fail. It ended.");
    expect(body).toContain("The event loop of the runtime was blocked for 1.0 s. It ended.");
    expect(body).toContain(`Coverage of ${TORNADO}: 1 of 2 independent sources. It ended.`);
  });

  it("sends a phone message for each of these faults with no hold time", async () => {
    const { phone } = await replay({ ...FIRST_NIGHT, holds: [{ kinds: ["system"], hold: 0 }] });
    const hours = phone.map(({ time }) => time);
    expect(hours.filter((time) => time >= "03:18" && time < "03:30")).not.toEqual([]);
    expect(hours.filter((time) => time >= "03:55" && time < "04:02")).not.toEqual([]);
    expect(hours.filter((time) => time >= "06:00")).toEqual(["06:06"]);
  });

  it("sends one phone message for a loss of each feed of a hazard, five minutes after its first failed read, and no message for each feed", async () => {
    const { phone } = await replay({ down: { line: [["03:10", "05:00"]], radio: [["03:10", "05:00"]] }, until: "05:30" });
    expect(phone.map(({ time, level, title }) => [time, level, title])).toEqual([["03:15", "urgent", `Coverage of ${TORNADO}: 0 of 2 independent sources.`]]);
  });

  it("starts the hold time of a full loss at the stop of the last feed", async () => {
    const { phone } = await replay({ down: { line: [["03:10", "04:00"]], radio: [["03:40", "04:00"]] }, until: "04:30" });
    expect(phone.map(({ time, level }) => [time, level])).toEqual([["03:45", "urgent"]]);
    const short = await replay({ down: { line: [["03:10", "04:00"]], radio: [["03:40", "03:43"]] }, until: "04:30" });
    expect(short.phone).toEqual([]);
  });

  it("sends one message of one feed after one hour, also across a restart, and not for a feed that comes back before", async () => {
    const night: Night = { down: { line: [["03:10", "05:00"]] }, until: "05:30" };
    expect((await replay(night)).phone.map(({ time, level }) => [time, level])).toEqual([["04:10", "urgent"]]);
    expect((await replay({ ...night, restart: "03:40" })).phone.map(({ time, level }) => [time, level])).toEqual([["04:10", "urgent"]]);
    expect((await replay({ down: { line: [["03:10", "04:09"]] }, until: "05:30" })).phone).toEqual([]);
  });

  it("sends the message of the blocks when they took 30 seconds or more of one hour", async () => {
    const { phone } = await replay({ down: {}, blocks: [["03:10", 11_000], ["03:20", 11_000], ["03:30", 11_000]], until: "05:00" });
    expect(phone.map(({ time, level }) => [time, level])).toEqual([["03:31", "notice"]]);
    expect((await replay({ down: {}, blocks: [["03:10", 11_000], ["03:20", 11_000]], until: "05:00" })).phone).toEqual([]);
  });

  it("counts the reports of the system by their state and their class, and names no source", async () => {
    const { reports } = await replay({ down: {}, blocks: [["03:10", 1_000], ["05:10", 31_000]], until: "07:00" });
    const reader = new PullMetricReader();
    // A notice that is always minor does not count as told.
    const minor: Report = { ...reports[0]!, kind: { code: "system.clock.step", label: "Step of the clock" }, severity: "minor", parameters: {} };
    countSystem([...reports, minor], new MeterProvider({ readers: [reader] }).getMeter("test"));
    const { readings } = await collectReadings(reader, at("07:00"));
    expect(readings.map(({ series, value }) => [series, value]).sort()).toEqual([
      [`${SYSTEM_REPORTS_METRIC}{alerts.system.class="clock",alerts.system.state="digest"}`, 1],
      [`${SYSTEM_REPORTS_METRIC}{alerts.system.class="loop",alerts.system.state="ended"}`, 2],
      [`${SYSTEM_REPORTS_METRIC}{alerts.system.class="loop",alerts.system.state="held"}`, 1],
      [`${SYSTEM_REPORTS_METRIC}{alerts.system.class="loop",alerts.system.state="told"}`, 1],
    ]);
  });

  it("counts the reports in each pass of the runtime", async () => {
    const capture = captureTelemetry();
    const remove = capture.register();
    try {
      await replay({ down: {}, blocks: [["03:10", 1_000]], until: "03:20" });
      const points = (await capture.metricPoints()).filter((point) => point.name === SYSTEM_REPORTS_METRIC && point.attributes["alerts.system.class"] === "loop");
      expect(points.map((point) => [point.attributes["alerts.system.state"]])).toEqual([["held"]]);
    } finally {
      remove();
      await capture.shutdown();
    }
  });
});
