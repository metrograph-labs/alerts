import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { SYSTEM_SOURCE, type MergeState, type ObservationId, type PersonId, type RegionCode, type Report, type SourceId } from "./contracts.ts";
import { addFeed, FEED_FORMAT, feedPayload, feedSteps, NO_FEEDS, type FeedInput } from "./feed.ts";
import { historyPayload } from "./history.ts";
import { reportId } from "./ids.ts";
import type { MapShape, ShapeLookup } from "./map.ts";
import { EMPTY_STATE } from "./merge.ts";
import { feedPayloadSchema } from "./schemas.ts";

const MINUTE = 60_000;
const T0 = 1_763_157_600_000;
const zone: RegionCode = { system: "ugc", code: "KSZ083" };
const county: RegionCode = { system: "ugc", code: "KSC173" };
const other: RegionCode = { system: "ugc", code: "KSZ084" };
const square = (lon: number, lat: number): MapShape => ({
  type: "polygon",
  rings: [
    [
      [lon, lat],
      [lon + 0.1, lat],
      [lon + 0.1, lat + 0.1],
      [lon, lat + 0.1],
      [lon, lat],
    ],
  ],
});
const SHAPES = new Map<string, readonly MapShape[]>([
  ["ugc KSZ083", [square(-97.5, 37.6)]],
  ["ugc KSC173", [square(-97.4, 37.6)]],
  ["ugc KSZ084", [square(-97.3, 37.6)]],
]);
const shape: ShapeLookup = (code) => SHAPES.get(`${code.system} ${code.code}`);

interface Draft extends Partial<Omit<Report, "id" | "source">> {
  readonly key: string;
  readonly source?: SourceId;
}

function report({ source = "nws-api" as SourceId, ...draft }: Draft): Report {
  const sent = draft.sent ?? T0;
  return {
    origin: "nws",
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: "met.tornado", significance: "warning", label: "Tornado Warning" },
    categories: ["met"],
    severity: "severe",
    urgency: "immediate",
    certainty: "observed",
    response: ["shelter"],
    received: sent,
    expires: sent + 600 * MINUTE,
    areas: [{ type: "code", ...zone }],
    about: [],
    sender: "NWS Topeka KS",
    headline: "Tornado Warning",
    observation: "0".repeat(64) as ObservationId,
    parameters: { VTEC: ["/O.NEW.KTOP.TO.W.0001/"] },
    ...draft,
    id: reportId({ source, key: draft.key, sent }),
    source,
    sent,
  };
}

const merge = (reports: readonly Report[]): MergeState => ({ ...EMPTY_STATE, reports });
const input = (state: MergeState, fields: Partial<FeedInput> = {}): FeedInput => ({ at: T0 + 120 * MINUTE, merge: state, shape, ...fields });

const first = report({ key: "w1" });
const update = report({ key: "w2", sent: T0 + 10 * MINUTE, op: "update", references: ["w1"], severity: "extreme", areas: [{ type: "code", ...zone }, { type: "code", ...county }] });

describe("feedPayload", () => {
  it("gives each public incident with its changes and the public facts of its reports, in a valid payload", () => {
    const feed = feedPayload(input(merge([update, first])));
    expect(feedPayloadSchema.parse(feed)).toEqual(feed);
    expect(feed.format).toBe(FEED_FORMAT);
    expect(feed.incidents).toHaveLength(1);
    const [incident] = feed.incidents;
    expect([...(incident?.reports ?? [])].sort()).toEqual([first.id, update.id].sort());
    expect(incident?.changes.map((change) => [change.at, change.severity])).toEqual([
      [T0, "severe"],
      [T0 + 10 * MINUTE, "extreme"],
    ]);
    expect(feed.reports.map((one) => one.id)).toEqual([first.id, update.id].sort());
    expect(feed.regions.map((region) => region.code.code)).toEqual(["KSC173", "KSZ083"]);
  });

  it("has no level, no place, no address, no parameter and no key of the merge", () => {
    const feed = feedPayload(input(merge([first])));
    for (const change of feed.incidents.flatMap((incident) => incident.changes)) {
      expect(Object.keys(change)).not.toContain("level");
      expect(Object.keys(change)).not.toContain("places");
    }
    const [facts] = feed.reports;
    for (const field of ["addresses", "parameters", "key", "references", "correlation", "observation", "origin", "received"]) expect(Object.keys(facts ?? {})).not.toContain(field);
    expect(facts?.headline).toBe("Tornado Warning");
  });

  it("drops the private reports and the reports of the system, with their regions", () => {
    const secret = report({ key: "p1", sent: T0 + 30 * MINUTE, addresses: ["person:a" as PersonId], areas: [{ type: "code", ...other }], headline: "A private message" });
    const system = report({ key: "s1", source: SYSTEM_SOURCE, sent: T0 + 40 * MINUTE, kind: { code: "system.source.down", label: "A source is down" }, areas: [{ type: "code", ...other }], headline: "A source is down" });
    const feed = feedPayload(input(merge([first, secret, system])));
    // The time of the next read is the time of the newest change of the state, also of a dropped report.
    expect({ ...feed, next: null }).toEqual({ ...feedPayload(input(merge([first]))), next: null });
    expect(feed.next).toBe(T0 + 40 * MINUTE);
    expect(feed.regions.map((region) => region.code.code)).not.toContain("KSZ084");
  });

  it("reads like the history: the same incidents, since and next", () => {
    const state = merge([first, update, report({ key: "w9", sent: T0 + 60 * MINUTE, areas: [{ type: "code", ...other }], kind: { code: "met.flood", label: "Flood Warning" } })]);
    for (const since of [null, T0 + 5 * MINUTE, T0 + 60 * MINUTE, T0 + 900 * MINUTE]) {
      const history = historyPayload({ ...input(state, { since }), people: [], places: [] });
      const feed = feedPayload(input(state, { since }));
      expect(feed.incidents.map((incident) => incident.anchor)).toEqual(history.incidents.map((incident) => incident.anchor));
      expect([feed.since, feed.next]).toEqual([history.since, history.next]);
    }
  });

  it("gives the same payload in steps", () => {
    const state = merge([first, update]);
    const steps = feedSteps(input(state));
    let step = steps.next();
    while (step.done !== true) step = steps.next();
    expect(step.value).toEqual(feedPayload(input(state)));
  });
});

describe("addFeed", () => {
  it("keeps the incidents of the reads by anchor, with the facts of their reports and the since of the next read", () => {
    const flood = report({ key: "f1", sent: T0 + 5 * MINUTE, areas: [{ type: "code", ...other }], kind: { code: "met.flood", label: "Flood Warning" } });
    const wind = report({ key: "h1", sent: T0 + 60 * MINUTE, areas: [{ type: "code", ...county }], kind: { code: "met.wind", label: "High Wind Warning" } });
    const all = feedPayload(input(merge([first, flood, wind])));
    const kept = addFeed(NO_FEEDS, all);
    expect(kept.incidents).toEqual(all.incidents);
    expect(kept.reports).toEqual(all.reports);
    expect(kept.since).toBe(all.next);
    // A read with since gives the late update and the wind at the time of since. The flood stays from the kept feed.
    const late = report({ key: "w3", sent: T0 + 70 * MINUTE, op: "update", references: ["w1"], severity: "extreme" });
    const state = merge([first, flood, wind, late]);
    const later = feedPayload(input(state, { since: kept.since }));
    expect(later.incidents.map((incident) => incident.anchor).sort()).toEqual([first.id, wind.id].sort());
    const after = addFeed(kept, later);
    const whole = feedPayload(input(state));
    expect(after).toEqual({ at: whole.at, since: later.next, incidents: whole.incidents, reports: whole.reports, regions: whole.regions });
    expect(after.reports.map((one) => one.id)).toEqual([first.id, late.id, flood.id, wind.id].sort());
  });

  it("drops a kept incident that merged into an incident of the read, with its reports", () => {
    const kept = addFeed(NO_FEEDS, feedPayload(input(merge([first]))));
    const merged = { ...feedPayload(input(merge([first, update]))), since: T0 + 5 * MINUTE };
    const after = addFeed(kept, merged);
    expect(after.incidents).toHaveLength(1);
    expect([...(after.incidents[0]?.reports ?? [])].sort()).toEqual([first.id, update.id].sort());
  });

  it("asks for each incident again after a step of the clock moved the times back", () => {
    const read = { ...feedPayload(input(merge([first]))), since: T0 + 900 * MINUTE };
    expect(addFeed(NO_FEEDS, read).since).toBeNull();
  });
});

// The fields of the feed, as the JSON Schema of `feedPayloadSchema`. The list of the kind codes is the taxonomy, which grows
// with no new format of the feed. Thus only its type stays here.
function feedFields(schema: z.ZodType): unknown {
  const { $defs, ...rest } = z.toJSONSchema(schema);
  const { enum: _codes, ...kindCode } = $defs?.["KindCode"] ?? {};
  return { ...rest, $defs: { ...$defs, KindCode: kindCode } };
}

// The file of a format has the name of the format, with "-" in place of "/". Each published format keeps its file.
const fieldsFile = (format: string): URL => new URL(`../fixtures/${format.replaceAll("/", "-")}.schema.json`, import.meta.url);

describe("the format of the feed", () => {
  it("keeps the fields of its name: a change of a field gets a new FEED_FORMAT and a new file of its fields", () => {
    const kept = JSON.parse(readFileSync(fieldsFile(FEED_FORMAT), "utf8")) as unknown;
    expect(feedFields(feedPayloadSchema), `The fields of the feed are not the fields of ${FEED_FORMAT}. Give the feed a new format, and do not change the file of the old format.`).toEqual(kept);
  });
});
