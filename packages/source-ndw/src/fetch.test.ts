import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { FetchOutcome, PlaceId, Watch } from "@mark1russell7/alerts";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { checkCanary } from "./check.ts";
import type { SituationPublication, SituationRecord } from "@mark1russell7/alerts-format-datex";
import { BODY_TYPE, countsOf, createNdwFetch, MAX_XML_BYTES, readFile, SITUATIONS_PATH, type PublicationCounts } from "./fetch.ts";
import { mapObservation, type CountBody, type GroupCounts } from "./map.ts";
import { PROVINCE_CODES } from "./province.ts";

/** The real text of a situation publication of NDW, cut to six situations (`fixtures/README.md`). */
const LIVE = readFileSync(new URL("../fixtures/actueel-beeld-20261125T0112Z.xml", import.meta.url));
const LIVE_AT = Date.parse("2026-11-25T01:12:30Z");
const PUBLISHED = Date.parse("2026-11-25T01:12:00.002Z");
const COUNTS = { accident: 0, congestion: 0, obstruction: 1, closure: 2, works: 0, conditions: 0, other: 5 };

/** A place of the tests. The request holds no place, so the fetch reads no code and no position of a place. */
const WATCH: Watch = { places: [{ id: "a" as PlaceId, codes: [{ system: "iso3166", code: "NL" }], at: [4.9, 52.37], bufferKm: 0 }] };

const BASE = "https://ndw.example.test";

const gzip = (bytes: Uint8Array, headers: Record<string, string> = { etag: '"v1"' }): Reply => ({
  status: 200,
  statusText: "OK",
  headers: { "content-type": "application/x-gzip", ...headers },
  body: "",
  bytes: gzipSync(bytes),
});
const notModified: Reply = { status: 304, statusText: "Not Modified", headers: {}, body: "" };

/** This function makes a fetch at the time `start`, whose transport gives the replies in turn, and then the last reply again. */
const fetchWith = (replies: readonly Reply[], start = LIVE_AT) => {
  const sent: Exchange[] = [];
  let index = 0;
  const transport: Transport = async (exchange) => {
    sent.push(exchange);
    const reply = replies[Math.min(index++, replies.length - 1)];
    if (reply === undefined) throw new Error("no reply");
    return reply;
  };
  let time = start;
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  const fetch = createNdwFetch({ pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport, userAgent: "alerts-tests", baseUrl: `${BASE}/`, minIntervalMs: 0, timeoutMs: 1000 });
  return { fetch, sent };
};
const bodyOf = (outcome: FetchOutcome): CountBody | undefined => (outcome.ok && outcome.observations[0] !== undefined ? (JSON.parse(outcome.observations[0].body) as CountBody) : undefined);

describe("readFile", () => {
  it("counts the valid records of each group of the real publication, from gzip and from XML", () => {
    const expected = { published: PUBLISHED, country: "nl", groups: COUNTS, unreal: 0, faults: 0 };
    // The records of the file are in `record.test.ts`.
    expect(readFile(gzipSync(LIVE))).toMatchObject({ ok: true, counts: expected });
    expect(readFile(LIVE)).toMatchObject({ ok: true, counts: expected });
  });

  it("gives a reason for a cut gzip, for a gzip larger than the limit after gunzip, and for a text that is not a publication", () => {
    const zipped = gzipSync(LIVE);
    expect(readFile(zipped.subarray(0, zipped.length - 20)).ok).toBe(false);
    const bomb = readFile(gzipSync(Buffer.alloc(MAX_XML_BYTES + 1, 0x20)));
    expect(bomb.ok ? "" : bomb.reason).toMatch(/gzip/);
    const other = readFile(new TextEncoder().encode("<a/>"));
    expect(other.ok ? "" : other.reason).toMatch(/no situation publication/);
    expect(readFile(new Uint8Array()).ok).toBe(false);
  });
});

/** This function tells that, for each group, the sum of the provinces and of `unplaced` is the count of the country. */
const expectSums = (counts: PublicationCounts): void => {
  for (const group of Object.keys(counts.groups) as (keyof GroupCounts)[]) {
    const sum = Object.values(counts.provinces).reduce((total, groups) => total + groups[group], counts.unplaced[group]);
    expect(sum, group).toBe(counts.groups[group]);
  }
};

/** The counts of the groups with a value for some groups, and 0 for the other groups. */
const groupsWith = (values: Partial<GroupCounts>): GroupCounts => ({ accident: 0, congestion: 0, obstruction: 0, closure: 0, works: 0, conditions: 0, other: 0, ...values });

describe("countsOf", () => {
  it("counts the records of the real publication in each province, and the provinces and unplaced add up to the country", () => {
    const read = readFile(LIVE);
    if (!read.ok) throw new Error(read.reason);
    const { provinces, unplaced } = read.counts;
    expect(Object.keys(provinces)).toEqual(PROVINCE_CODES);
    const placed = Object.entries(provinces).filter(([, groups]) => Object.values(groups).some((count) => count > 0));
    // The closure near Dordrecht is in Zuid-Holland, and the vehicle obstruction is in Zeeland.
    expect(placed).toEqual([
      ["NL-DR", groupsWith({ other: 1 })],
      ["NL-NH", groupsWith({ other: 2 })],
      ["NL-ZE", groupsWith({ obstruction: 1, other: 1 })],
      ["NL-ZH", groupsWith({ closure: 1 })],
    ]);
    // The second closure has no coordinate.
    expect(unplaced).toEqual(groupsWith({ closure: 1, other: 1 }));
    expectSums(read.counts);
  });

  it("puts each record at the province of its first point, and a record at sea or with no location in unplaced", () => {
    const at = Date.parse("2026-11-25T01:12:00Z");
    const record = (id: string, type: string, points?: readonly (readonly [number, number])[]): SituationRecord => ({
      situation: `s-${id}`,
      id,
      version: "1",
      type,
      status: "active",
      ...(points === undefined ? {} : { location: { shape: points.length === 1 ? "point" : "line", points: points.map(([longitude, latitude]) => ({ longitude, latitude })) } }),
    });
    const publication: SituationPublication = {
      published: at,
      country: "nl",
      unreal: 0,
      faults: [],
      records: [
        // Amsterdam, then a line from Rotterdam into Utrecht: the first point decides.
        record("a", "Accident", [[4.9003, 52.3728]]),
        record("b", "Accident", [[4.4777, 51.9244], [5.1214, 52.0907]]),
        record("c", "VehicleObstruction", [[5.1214, 52.0907]]),
        // The North Sea, and a record with no coordinate.
        record("d", "Accident", [[3.5, 52.5]]),
        record("e", "VehicleObstruction"),
        // A suspended record is not valid, so no count holds it.
        { ...record("f", "Accident", [[4.9003, 52.3728]]), status: "suspended" },
      ],
    };
    const counts = countsOf(publication);
    expect(counts.groups).toEqual(groupsWith({ accident: 3, obstruction: 2 }));
    expect(counts.provinces["NL-NH"]).toEqual(groupsWith({ accident: 1 }));
    expect(counts.provinces["NL-ZH"]).toEqual(groupsWith({ accident: 1 }));
    expect(counts.provinces["NL-UT"]).toEqual(groupsWith({ obstruction: 1 }));
    expect(counts.provinces["NL-LI"]).toEqual(groupsWith({}));
    expect(counts.unplaced).toEqual(groupsWith({ accident: 1, obstruction: 1 }));
    expectSums(counts);
  });
});

describe("createNdwFetch", () => {
  it("asks for the bytes of the file with no place, and gives one observation of the counts at the time of the publication", async () => {
    const { fetch, sent } = fetchWith([gzip(LIVE)]);
    const outcome = await fetch({ watch: WATCH });
    expect(sent.map((exchange) => [exchange.method, exchange.url, exchange.read])).toEqual([["GET", `${BASE}${SITUATIONS_PATH}`, "bytes"]]);
    expect(sent[0]?.headers["user-agent"]).toBe("alerts-tests");
    expect(outcome).toMatchObject({ ok: true, complete: true, asOf: PUBLISHED });
    const observations = outcome.ok ? outcome.observations : [];
    expect(observations.length).toBe(1);
    expect(observations[0]).toMatchObject({ source: "ndw", contentType: BODY_TYPE, fetched: LIVE_AT });
    // Each list of a province has the counts of the groups in the order of RECORD_GROUPS.
    const provinces = Object.fromEntries(PROVINCE_CODES.map((code) => [code, [0, 0, 0, 0, 0, 0, 0]]));
    Object.assign(provinces, { "NL-DR": [0, 0, 0, 0, 0, 0, 1], "NL-NH": [0, 0, 0, 0, 0, 0, 2], "NL-ZE": [0, 0, 1, 0, 0, 0, 1], "NL-ZH": [0, 0, 0, 1, 0, 0, 0] });
    expect(bodyOf(outcome)).toEqual({ published: "2026-11-25T01:12:00.002Z", country: "nl", license: "CC0 1.0", records: 8, groups: COUNTS, unreal: 0, faults: 0, provinces, unplaced: [0, 0, 0, 1, 0, 0, 1] });
    expect(checkCanary(observations).pass).toBe(true);
    // The body is small: the log keeps the counts, not the file.
    expect(observations[0]?.body.length).toBeLessThan(700);
  });

  it("gives one id for two fetches of one publication, and the counts of the last full answer for a 304", async () => {
    const { fetch, sent } = fetchWith([gzip(LIVE), gzip(LIVE, { etag: '"v2"' }), notModified]);
    const outcomes = [await fetch({ watch: WATCH }), await fetch({ watch: WATCH }), await fetch({ watch: WATCH })];
    expect(sent[1]?.headers["if-none-match"]).toBe('"v1"');
    expect(sent[2]?.headers["if-none-match"]).toBe('"v2"');
    const ids = outcomes.map((outcome) => (outcome.ok ? outcome.observations[0]?.id : undefined));
    expect(ids[0]).toBeTypeOf("string");
    expect(new Set(ids).size).toBe(1);
    expect(outcomes[2]).toMatchObject({ ok: true, asOf: PUBLISHED });
  });

  it("gives a failure for a 304 with no earlier full answer and for bytes that are not a publication, and then sends no condition", async () => {
    const lone = await fetchWith([notModified]).fetch({ watch: WATCH });
    expect(lone).toMatchObject({ ok: false, failure: { kind: "network" } });
    const { fetch, sent } = fetchWith([gzip(new TextEncoder().encode("<html/>")), gzip(LIVE)]);
    const garbage = await fetch({ watch: WATCH });
    expect(garbage.ok ? "" : garbage.failure.message).toContain(SITUATIONS_PATH);
    const outcome = await fetch({ watch: WATCH });
    expect(sent[1]?.headers["if-none-match"]).toBeUndefined();
    expect(outcome.ok).toBe(true);
  });

  it("gives the failure of the requester for a server error", async () => {
    const outcome = await fetchWith([{ status: 503, statusText: "Unavailable", headers: {}, body: "" }]).fetch({ watch: WATCH });
    expect(outcome.ok).toBe(false);
  });

  it("gives an observation whose map gives the readings of the country and of each province", async () => {
    const outcome = await fetchWith([gzip(LIVE)]).fetch({ watch: WATCH });
    const observation = outcome.ok ? outcome.observations[0] : undefined;
    if (observation === undefined) throw new Error("no observation");
    const mapped = mapObservation(observation);
    expect(mapped.problems).toEqual([]);
    const country = mapped.readings?.filter((reading) => reading.series === "nl");
    expect(country?.map((reading) => [reading.measure, reading.value])).toEqual([
      ["records", 8],
      ["accidents", 0],
      ["congestion", 0],
      ["obstructions", 1],
      ["closures", 2],
      ["works", 0],
      ["conditions", 0],
    ]);
    // Each province has one reading of each measure, with its code as the series and as the area.
    expect(mapped.readings?.length).toBe(7 * (1 + PROVINCE_CODES.length));
    const zeeland = mapped.readings?.filter((reading) => reading.series === "NL-ZE");
    expect(zeeland?.map((reading) => [reading.measure, reading.value])).toEqual([
      ["records", 2],
      ["accidents", 0],
      ["congestion", 0],
      ["obstructions", 1],
      ["closures", 0],
      ["works", 0],
      ["conditions", 0],
    ]);
    expect(zeeland?.[0]?.area).toEqual({ type: "code", system: "iso3166", code: "NL-ZE" });
    // The records of the provinces are the records of the country less the 2 records in no province.
    const provinceRecords = mapped.readings?.filter((reading) => reading.series !== "nl" && reading.measure === "records").reduce((total, reading) => total + reading.value, 0);
    expect(provinceRecords).toBe(8 - 2);
  });
});
