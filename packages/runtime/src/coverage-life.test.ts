/**
 * The coverage of the kinds of danger to life, with the real descriptors of the instance and their real claims. The events are
 * not the events of a live copy: each source of the test gives fetches with no alert, or it fails from a minute.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import {
  coverage,
  coverageKinds,
  coverageShort,
  DANGER_TO_LIFE_CODES,
  type ChannelId,
  type ChannelProcedures,
  type Coverage,
  type EscalationPolicy,
  type Level,
  type Message,
  type ObservationId,
  type PersonId,
  type PlaceId,
  type Recipient,
  type SourceDescriptor,
  type SourceProcedures,
  type WatchedPlace,
} from "@mark1russell7/alerts";
import { afterEach, describe, expect, it } from "vitest";
import { INSTANCE_SOURCES } from "./instance.ts";
import { openRuntimeLog } from "./log.ts";
import { openRuntime } from "./runtime.ts";

const T0 = Date.UTC(2026, 11, 30, 8);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const TORNADO = "met.tornado";
const PUSH = "push" as ChannelId;
// A public place in Kansas: Sedgwick County KS.
const KANSAS: WatchedPlace = {
  id: "place:a" as PlaceId,
  codes: [{ system: "ugc", code: "KSZ083" }, { system: "same", code: "020173" }, { system: "state", code: "KS" }, { system: "iso3166", code: "US" }],
  bufferKm: 0,
};
const descriptorOf = (id: string): SourceDescriptor => INSTANCE_SOURCES.find((source) => source.id === id)!;
const KINDS = coverageKinds(INSTANCE_SOURCES);

/** The coverage of the place when only some sources of the instance are up. */
const withUp = (...up: readonly string[]): ReadonlyMap<string, Coverage> =>
  new Map(
    coverage({
      sources: INSTANCE_SOURCES,
      health: INSTANCE_SOURCES.map((source) => ({ source: source.id, state: up.includes(source.id) ? "healthy" : "failing", since: 0, reason: "" })),
      places: [KANSAS],
      kinds: KINDS,
    }).map((entry) => [entry.kind, entry]),
  );

describe("the coverage of the real sources", () => {
  it("shows the gap of a tornado warning when one source is up", () => {
    const only = withUp("ipaws").get(TORNADO)!;
    expect(only).toMatchObject({ sources: ["ipaws"], independent: 1, required: 2 });
    expect(coverageShort(only)).toBe(true);
    const both = withUp("ipaws", "nws-api").get(TORNADO)!;
    expect(both).toMatchObject({ sources: ["nws-api", "ipaws"], independent: 2 });
    expect(coverageShort(both)).toBe(false);
  });

  it("shows each danger to life, also a danger that no source claims", () => {
    const all = withUp(...INSTANCE_SOURCES.map((source) => source.id));
    expect(DANGER_TO_LIFE_CODES.filter((kind) => !all.has(kind))).toEqual([]);
    expect(DANGER_TO_LIFE_CODES.filter((kind) => all.get(kind)!.required !== 2)).toEqual([]);
    // No source of the instance has a row for these codes. A claim of a whole group hid them.
    for (const kind of ["geo.earthquake.early-warning", "geo.debris-flow", "fire.wildfire.hotspot", "cbrne.biological", "cbrne.explosion"]) {
      expect(all.get(kind), kind).toMatchObject({ sources: [], independent: 0 });
    }
  });

  it("does not count a source for a weather message that it does not carry", () => {
    const only = withUp("ipaws");
    for (const kind of ["met.winter.storm", "met.heat.extreme", "met.flood.river"]) expect(coverageShort(only.get(kind)!), kind).toBe(true);
    for (const kind of ["met.winter.storm", "met.heat.extreme", "met.flood.river"]) expect(coverageShort(withUp("nws-api").get(kind)!), kind).toBe(false);
  });
});

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** One copy with the NWS API and IPAWS. The NWS API fails from the minute `downFrom`, and IPAWS from the minute `alsoFrom`. */
async function replay(until: number, downFrom: number, alsoFrom = Infinity) {
  const clock = fakeWallClock(T0);
  const minute = (): number => (clock.now() - T0) / MINUTE;
  const sent: { readonly minute: number; readonly level: Level; readonly title: string }[] = [];
  const channel: ChannelProcedures = {
    describe: () => ({ id: PUSH, title: "Push", dependsOn: [], uses: ["internet"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 }),
    send: async ({ message }: { readonly message: Message }) => {
      sent.push({ minute: minute(), level: message.level, title: message.title });
      return { ok: true, receipt: { receipt: `push-${sent.length}` }, accepted: clock.now() };
    },
    status: async () => ({ state: "delivered", at: clock.now() }),
    cancel: async () => {},
  };
  const source = (id: string, from: number): SourceProcedures => ({
    describe: () => descriptorOf(id),
    fetch: async () =>
      minute() >= from
        ? { ok: false, failure: { kind: "network", message: "The line of the source is down." } }
        : { ok: true, observations: [{ id: `${id}:none` as ObservationId, source: descriptorOf(id).id, fetched: clock.now(), contentType: "application/json", body: "{}", transport: { latency: 0 } }], complete: true },
    map: () => ({ reports: [], problems: [] }),
  });
  const policies = (["notice", "urgent", "life-safety"] as const).map((level): EscalationPolicy => ({ level, steps: [{ channel: PUSH, at: 0 }], exhaustedAfter: 20 * MINUTE }));
  const recipient: Recipient = { watch: { person: "person-1" as PersonId, places: [KANSAS.id], rules: [] }, policies, addresses: { push: { user: "fake-user" } } };
  const folder = mkdtempSync(join(tmpdir(), "coverage-life-"));
  folders.push(folder);
  const log = openRuntimeLog(join(folder, "runtime.db"));
  const sources = [source("nws-api", downFrom), source("ipaws", alsoFrom)];
  const kinds = coverageKinds(sources.map((entry) => entry.describe()));
  const runtime = openRuntime({
    log,
    clock,
    sources,
    watch: () => ({ places: [KANSAS] }),
    view: { places: [KANSAS], kinds, expectations: [], delay: { quantile: 0.9, level: 0.9 } },
    run: "run-1",
    delivery: { recipients: [recipient], channels: [channel], pollEvery: 30 * SECOND, retry: 15 * SECOND, callLimit: 10 * SECOND, flightLimit: 40 * SECOND },
  });
  while (minute() < until) {
    const pass = await runtime.pass();
    await clock.advance(Math.max(1, Math.min(pass.wakeAt ?? Infinity, T0 + until * MINUTE) - clock.now()));
  }
  const reports = [...log.read()].flatMap((event) => (event.type === "system" ? event.reports : [])).filter((report) => report.kind.code.startsWith("system.coverage"));
  log.close();
  return { reports, urgent: sent.filter((message) => message.level === "urgent" && message.title.includes("overage")) };
}

describe("the messages of a source that goes down", () => {
  it("gives one urgent message for the standing gaps, and one for the loss of all the kinds of a source", async () => {
    const { reports, urgent } = await replay(100, 20);
    // The gaps of the configuration are one message after the hold time. The loss of the NWS API is one message of its own, one
    // hour after its first failed read, because IPAWS is up (`DEFAULT_SYSTEM_HOLDS`).
    expect(urgent.map((message) => (message.minute < 20 ? "standing" : message.minute))).toEqual(["standing", 80]);
    const loss = reports.findLast((report) => report.severity === "severe" && report.parameters["kinds"]?.includes(TORNADO) === true)!;
    expect(loss.kind.code).toBe("system.coverage.life-safety");
    expect(loss.headline).toMatch(/^Coverage of \d+ kinds of danger to life: fewer independent sources/);
    expect(loss.parameters["sources"]).toEqual(["ipaws"]);
    expect(loss.description).toContain(TORNADO);
  });

  it("gives one more urgent message when the last source goes down later", async () => {
    const { urgent, reports } = await replay(130, 20, 90);
    // The gaps of the configuration, the loss of the first source, and the loss of the last source after its hold time.
    expect(urgent.map((message) => (message.minute < 20 ? "standing" : message.minute < 90 ? "first" : "last"))).toEqual(["standing", "first", "last"]);
    const last = reports.filter((report) => report.parameters["kinds"]?.includes(TORNADO) === true).at(-1)!;
    // The line of the loss tells that no source is up.
    expect(last.description).toMatch(new RegExp(`No source that is up covers [^.]*(\\.[a-z-]+)*[^A-Z]*${TORNADO.replace(".", "\\.")}`));
  });
});
