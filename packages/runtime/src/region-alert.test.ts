/**
 * The path of a CAP message from the map of IPAWS to the push of a person, with a message that lacks a fact. The messages are
 * made up, the senders are test domains, and the channel of the test only records.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import {
  CAP_SENDER_PARAMETER,
  NO_AREA_LINE,
  reportId,
  type ChannelId,
  type ChannelProcedures,
  type EscalationPolicy,
  type MapResult,
  type Message,
  type ObservationId,
  type PersonId,
  type PlaceId,
  type Recipient,
  type Report,
  type SourceProcedures,
} from "@mark1russell7/alerts";
import { IPAWS_DESCRIPTOR, mapObservation, SOURCE_ID } from "@mark1russell7/alerts-source-ipaws";
import { afterEach, describe, expect, it } from "vitest";
import { withRegionAliases } from "./containing.ts";
import { openRuntimeLog } from "./log.ts";
import { openRuntime } from "./runtime.ts";

const T0 = Date.UTC(2026, 11, 30, 8);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const PUSH = "push" as ChannelId;

const time = (minute: number): string => new Date(T0 + minute * MINUTE).toISOString().replace(".000Z", "-00:00");
const POLYGON = "<polygon>37.6,-97.5 37.6,-97.2 37.8,-97.2 37.6,-97.5</polygon>";
const BAD_POLYGON = "<polygon>37.6,-97.5 37.6;-97.2 37.8,-97.2 37.6,-97.5</polygon>";
const KANSAS_CODE = "<geocode><valueName>SAME</valueName><value>020173</value></geocode>";

const cap = (sender: string, identifier: string, sent: number, head: string, info = ""): string =>
  `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${identifier}</identifier><sender>${sender}</sender><sent>${time(sent)}</sent><status>Actual</status>${head}<scope>Public</scope>${info}</alert>`;
const tornado = (sender: string, identifier: string, area: string): string =>
  cap(
    sender,
    identifier,
    0,
    "<msgType>Alert</msgType>",
    `<info><category>Met</category><event>Tornado Warning</event><urgency>Immediate</urgency><severity>Extreme</severity><certainty>Observed</certainty><expires>${time(50)}</expires><description>A tornado was seen.</description><area><areaDesc>A test area</areaDesc>${area}</area></info>`,
  );
const cancel = (sender: string, identifier: string, sent: number, reference: string): string =>
  cap(sender, identifier, sent, `<msgType>Cancel</msgType><references>${reference}</references>`);

const { places: PLACES } = withRegionAliases({
  places: [
    { id: "kansas" as PlaceId, codes: [{ system: "ugc", code: "KSZ083" }, { system: "same", code: "020173" }], at: [-97.3, 37.7] as const, bufferKm: 0 },
    { id: "maine" as PlaceId, codes: [{ system: "state", code: "ME" }], at: [-69.8, 44.3] as const, bufferKm: 0 },
    { id: "ontario" as PlaceId, codes: [{ system: "iso3166", code: "CA-ON" }], bufferKm: 0 },
  ],
});

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A message of IPAWS from a minute on. The map of the runtime is the map of the source, or another map. */
interface Item {
  readonly from: number;
  readonly body: string;
  readonly map?: (result: MapResult) => MapResult;
}

/** One copy with IPAWS and one person at each place, to the minute `until`. It gives each push. */
async function replay(items: readonly Item[], until: number) {
  const clock = fakeWallClock(T0);
  const minute = (): number => (clock.now() - T0) / MINUTE;
  const pushes: { readonly person: string; readonly body: string; readonly level: string }[] = [];
  const channel: ChannelProcedures = {
    describe: () => ({ id: PUSH, title: "Push", dependsOn: [], uses: ["internet"], breaksThrough: true, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 }),
    send: async ({ message }: { readonly message: Message }) => {
      if (!message.title.includes("overage")) pushes.push({ person: message.person, body: message.body, level: message.level });
      return { ok: true, receipt: { receipt: `push-${pushes.length}` }, accepted: clock.now() };
    },
    status: async () => ({ state: "delivered", at: clock.now() }),
    cancel: async () => {},
  };
  const maps = new Map(items.map((item, index) => [`ipaws:${index}` as ObservationId, item.map]));
  const source: SourceProcedures = {
    describe: () => IPAWS_DESCRIPTOR,
    fetch: async () => ({
      ok: true,
      observations: items.flatMap(({ from, body }, index) =>
        minute() < from ? [] : [{ id: `ipaws:${index}` as ObservationId, source: SOURCE_ID, fetched: clock.now(), contentType: "application/xml", body, transport: { latency: 0 } }],
      ),
      complete: true,
    }),
    map: ({ observation }) => (maps.get(observation.id) ?? ((result: MapResult) => result))(mapObservation(observation)),
  };
  const policies = (["notice", "urgent", "life-safety"] as const).map((level): EscalationPolicy => ({ level, steps: [{ channel: PUSH, at: 0 }], exhaustedAfter: 20 * MINUTE }));
  const recipients = PLACES.map((place): Recipient => ({ watch: { person: `person:${place.id}` as PersonId, places: [place.id], rules: [] }, policies, addresses: { push: { user: "fake-user" } } }));
  const folder = mkdtempSync(join(tmpdir(), "region-alert-"));
  folders.push(folder);
  const log = openRuntimeLog(join(folder, "runtime.db"));
  const runtime = openRuntime({
    log,
    clock,
    sources: [source],
    watch: () => ({ places: PLACES }),
    view: { places: PLACES, kinds: [], expectations: [], delay: { quantile: 0.9, level: 0.9 } },
    run: "run-1",
    delivery: { recipients, channels: [channel], pollEvery: 30 * SECOND, retry: 15 * SECOND, callLimit: 10 * SECOND, flightLimit: 40 * SECOND },
  });
  while (minute() < until) {
    const pass = await runtime.pass();
    await clock.advance(Math.max(1, Math.min(pass.wakeAt ?? Infinity, T0 + until * MINUTE) - clock.now()));
  }
  log.close();
  return pushes;
}

describe("an alert that lacks a fact, from the source to the person", () => {
  it("goes to each person of the region of its source, with a mark, when its area has no readable form", async () => {
    const wide = await replay([{ from: 0, body: tornado("a@example.org", "100", BAD_POLYGON) }], 10);
    expect(wide.map((push) => push.person).sort()).toEqual(["person:kansas", "person:maine"]);
    expect(wide.every((push) => push.level === "life-safety" && push.body.startsWith(NO_AREA_LINE) && push.body.includes("A tornado was seen."))).toBe(true);
    const near = await replay([{ from: 0, body: tornado("a@example.org", "100", POLYGON) }], 10);
    expect(near.map((push) => [push.person, push.body.includes(NO_AREA_LINE)])).toEqual([["person:kansas", false]]);
  });

  it("reaches the person of the first sender after a second sender cancels its own message with the same number", async () => {
    // The two messages and the cancel come in one fetch. With one shared number, the cancel ends the two alerts before a push.
    const items = [
      { from: 0, body: tornado("a@example.org", "100", KANSAS_CODE) },
      { from: 0, body: tornado("b@example.net", "100", "<geocode><valueName>SAME</valueName><value>023011</value></geocode>") },
      { from: 0, body: cancel("b@example.net", "101", 0, `b@example.net,100,${time(0)}`) },
    ];
    expect((await replay(items, 10)).map((push) => push.person)).toEqual(["person:kansas"]);
  });

  it("sends no second push for a message that the log has in its form from before the marks", async () => {
    // A copy with the older code gave the message an id with no sender, and no mark.
    const older = (result: MapResult): MapResult => ({
      ...result,
      reports: result.reports.map((report): Report => {
        const { [CAP_SENDER_PARAMETER]: _mark, ...parameters } = report.parameters;
        return { ...report, id: reportId({ source: report.source, key: report.key, sent: report.sent }), parameters };
      }),
    });
    const body = tornado("a@example.org", "100", KANSAS_CODE);
    expect((await replay([{ from: 0, body, map: older }, { from: 5, body }], 15)).map((push) => push.person)).toEqual(["person:kansas"]);
  });
});
