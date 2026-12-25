import { random, seedsFrom } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { assess } from "./assess.ts";
import type { AssessedLevel, Assessment, ChannelId, CopyWatch, EscalationPolicy, Incident, InterestEdge, InterestGraph, PersonId, PersonWatch, PlaceId, Report, ReportId, Severity, SourceDescriptor, SourceHealth, SourceId, Urgency, WatchedPlace } from "./contracts.ts";
import { route } from "./delivery.ts";
import { incidents } from "./merge.ts";
import { reportSchema } from "./schemas.ts";
import { DEFAULT_STATUS_CALM, STATUS_CLEAR_HOLD, statusProblems, statusStep, type StatusConfig, type StatusTracks } from "./status.ts";
import { NO_SYSTEM_LINES, SHARED_HANDOVER, systemReports, type SystemLines } from "./system-reports.ts";
import { unknownKinds } from "./taxonomy.ts";

const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4, 5, 6, 7, 8]);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// The daily time is 08:00 in Kansas, 13:00 UTC in summer.
const DAILY = { zone: "America/Chicago", time: "08:00" };
const DUE = Date.UTC(2026, 6, 1, 13);
const home = "place-home" as PlaceId;
const work = "place-work" as PlaceId;
const places: readonly WatchedPlace[] = [
  { id: home, codes: [{ system: "ugc", code: "KSC173" }], bufferKm: 5 },
  { id: work, codes: [{ system: "ugc", code: "KSC177" }], bufferKm: 5 },
];
const labels = new Map([[home, "Home"], [work, "Work"]]);
const watch: PersonWatch = { person: "person-1" as PersonId, places: [home, work], rules: [] };
const other: PersonWatch = { person: "person-2" as PersonId, places: [home], rules: [], subjects: [{ system: "alerts.person" }] };

const FIELDS: Readonly<Record<Exclude<AssessedLevel, "none">, { readonly severity: Severity; readonly urgency: Urgency }>> = {
  digest: { severity: "minor", urgency: "expected" },
  notice: { severity: "moderate", urgency: "expected" },
  urgent: { severity: "severe", urgency: "expected" },
  "life-safety": { severity: "extreme", urgency: "immediate" },
};

// A real incident at a place, with the level for the person. A flash flood warning is life-safety. The others are winds.
function real(level: Exclude<AssessedLevel, "none">, place: WatchedPlace = places[0]!, id = "a"): Incident {
  const code = level === "life-safety" ? "met.flood.flash" : "met.wind";
  return { anchor: id.repeat(64) as ReportId, reports: [id.repeat(64) as ReportId], status: "actual", kind: { code, label: `The ${level} alert` }, ...FIELDS[level], certainty: "observed", areas: place.codes.map((region) => ({ type: "code", ...region })), about: [], live: true, corroboration: 1 };
}

// One copy of the system: its open lines and its tracks. The reports are the shared reports of the merge state.
class Copy {
  lines: SystemLines = NO_SYSTEM_LINES;
  tracks: StatusTracks | undefined;
  readonly shared: Report[];
  readonly id: string | undefined;
  constructor(shared: Report[], id?: string) {
    this.shared = shared;
    this.id = id;
  }
  restart(): void {
    this.tracks = undefined;
  }
  pass(at: number, found: readonly Incident[], status: StatusConfig, copies?: readonly CopyWatch[], extra: { readonly sources?: readonly SourceDescriptor[]; readonly health?: readonly SourceHealth[] } = {}) {
    const step = statusStep({ watches: [{ watch, status, labels }], incidents: found, reports: this.shared, places, sources: extra.sources ?? [], health: extra.health ?? [], lines: this.lines, copy: this.id, copies, tracks: this.tracks }, at);
    const told = systemReports(this.lines, { sources: [], health: [], coverage: [], threats: [], statuses: step.notices }, at);
    this.lines = told.lines;
    this.tracks = step.tracks;
    this.shared.push(...told.reports);
    return { step, alerts: told.reports.filter((report) => report.op === "alert"), reports: told.reports };
  }
}

describe("the level of each test incident", () => {
  it("is the level of its name for the person", () => {
    for (const level of ["digest", "notice", "urgent", "life-safety"] as const) expect(assess(real(level), watch, places).level).toBe(level);
  });
});

describe("the daily status", () => {
  const DAILY_ONLY: StatusConfig = { daily: DAILY };

  it("sends one private message at the daily time, and none again before the next daily time", () => {
    expect(unknownKinds(["system.status", "system.status.daily", "system.status.level"])).toEqual([]);
    const copy = new Copy([]);
    // The first pass is after the daily time of the day before, thus it sends that status.
    expect(copy.pass(DUE - HOUR, [], DAILY_ONLY).alerts.map((report) => report.onset)).toEqual([DUE - DAY]);
    const first = copy.pass(DUE - 1, [], DAILY_ONLY);
    expect(first.reports).toEqual([]);
    expect(first.step.wakeAt).toBe(DUE);
    const { alerts, reports } = copy.pass(DUE, [real("urgent")], DAILY_ONLY);
    expect(alerts).toMatchObject([{ status: "system", kind: { code: "system.status.daily" }, addresses: [watch.person], onset: DUE, areas: [] }]);
    // The status of the day before ends.
    expect(reports.map((report) => report.op).sort()).toEqual(["alert", "cancel"]);
    expect(reports.every((report) => reportSchema.safeParse(report).success)).toBe(true);
    // The facts of the day change, and the status of the day keeps its text.
    for (let at = DUE + HOUR; at < DUE + DAY; at += 5 * HOUR) expect(copy.pass(at, [], DAILY_ONLY).reports).toEqual([]);
    expect(copy.pass(DUE + DAY, [], DAILY_ONLY).alerts).toHaveLength(1);
  });

  it("tells the level of each place, the sources, the copies and the open alerts", () => {
    const source = (id: string): SourceDescriptor => ({ id: id as SourceId, title: `The ${id} source` }) as SourceDescriptor;
    const health = (id: string, state: SourceHealth["state"]): SourceHealth => ({ source: id as SourceId, state, since: DUE - DAY, reason: "" }) as SourceHealth;
    const copies: readonly CopyWatch[] = [{ copy: "copy-b", skewLimit: 2_000, maxAge: HOUR, since: DUE - DAY, read: { at: DUE - 2 * HOUR, skew: 0, sameConfig: true } }];
    const copy = new Copy([], "copy-a");
    const open = [real("digest", places[1], "b"), real("urgent"), ...["c", "d", "e", "f"].map((id) => real("digest", places[1], id))];
    const [status] = copy.pass(DUE, open, DAILY_ONLY, copies, { sources: [source("nws"), source("usgs")], health: [health("nws", "healthy"), health("usgs", "failing")] }).alerts;
    expect(status?.headline).toBe("Status of the day: urgent at your places, 2 parts of the system with a problem");
    expect(status?.description?.split("\n")).toEqual([
      "Home: urgent.",
      "Work: digest.",
      "Sources down: 1 of 2 (The usgs source).",
      "Copies with a problem: copy-b (unread).",
      "Open alerts: 6.",
      "- urgent: The urgent alert",
      ...Array.from({ length: 4 }, () => "- digest: The digest alert"),
      "- and 1 more",
    ]);
  });

  // A person with a weak interest in the place Home, and a strong interest in one service. The outage of the service has
  // no area. The far wind is of no interest.
  const edge = (id: string, from: string, value: number): InterestEdge => ({ id, from, to: "person", kind: "interest", weight: { value, low: value, high: value }, origin: "places", on: true });
  const graph: InterestGraph = { format: "alerts-interest/1", person: watch.person, edges: [edge("e1", "place:place-home", 0.3), edge("e2", "domain:service-a.example", 0.9)], mutes: [] };
  const outage: Incident = { ...real("urgent", places[0], "e"), kind: { code: "infra.internet.outage", label: "The outage of the service" }, areas: [], about: [{ system: "domain", id: "service-a.example" }] };
  const far: Incident = { ...real("urgent", places[0], "0"), kind: { code: "met.wind", label: "The far wind" }, areas: [{ type: "code", system: "ugc", code: "KSZ001" }] };
  const listOf = (found: readonly Incident[], person: PersonWatch): readonly string[] => {
    const step = statusStep({ watches: [{ watch: person, status: DAILY_ONLY, labels }], incidents: found, reports: [], places, sources: [], health: [], lines: NO_SYSTEM_LINES, copy: undefined, copies: undefined, tracks: undefined }, DUE);
    const daily = step.notices.find((notice) => notice.type === "daily");
    return (daily?.description ?? "").split("\n").filter((line) => line.startsWith("- "));
  };

  it.each(["digest", "urgent"] as const)("lists a related event with no near place before an unrelated near event of the level %s", (level) => {
    const near = real(level, places[0], "a");
    const related = { ...watch, interests: graph };
    const reach = (found: Incident): Assessment["reasons"][number] | undefined => assess(found, related, places).reasons.find((reason) => reason.kind === "reach");
    expect(reach(outage)).toMatchObject({ reach: { value: 0.9 } });
    expect(reach(near)).toMatchObject({ reach: { value: 0.3 } });
    const list = ["- urgent: The outage of the service", `- ${level}: The ${level} alert`];
    expect(listOf([far, near, outage], related)).toEqual(list);
    expect(listOf([outage, near, far], related)).toEqual(list);
    // With no graph, the service is of no interest: only the near event is in the list.
    expect(listOf([far, near, outage], watch)).toEqual(list.slice(1));
  });

  it("keeps the order of the level before the order of the relevance", () => {
    const calm: Incident = { ...outage, ...FIELDS.digest };
    expect(listOf([calm, real("urgent")], { ...watch, interests: graph })).toEqual(["- urgent: The urgent alert", "- digest: The outage of the service"]);
  });

  it("tells a quiet day", () => {
    const [status] = new Copy([]).pass(DUE, [], DAILY_ONLY).alerts;
    expect(status?.headline).toBe("Status of the day: no alert at your places, the system works");
    expect(status?.description).toBe("Home: no alert.\nWork: no alert.\nEach of the 0 sources works.\nNo alert is open.");
  });

  it("reaches only its person, at the level notice, on the channel of the policy", () => {
    const { alerts } = new Copy([]).pass(DUE, [], DAILY_ONLY);
    const [found] = incidents({ reports: alerts, deliveries: [], acks: [], ends: [], retired: [] }, DUE);
    expect(assess(found!, watch, places).level).toBe("notice");
    expect(assess(found!, other, places).level).toBe("none");
    const push = "push" as ChannelId;
    const policies: readonly EscalationPolicy[] = [{ level: "notice", steps: [{ channel: push, at: 0 }], exhaustedAfter: 0 }];
    const recipient = (person: PersonWatch) => ({ watch: person, policies, addresses: { push: { user: "u" } } });
    const routes = route({ state: { reports: alerts, deliveries: [], acks: [], ends: [], retired: [] }, incidents: [found!], recipients: [recipient(watch), recipient(other)], places, channels: [{ id: push, title: "Push", dependsOn: [], uses: ["internet"], breaksThrough: false, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 }], starts: [], cancelled: new Set(), now: DUE } as unknown as Parameters<typeof route>[0]);
    expect(routes.flatMap((entry) => entry.plan.sends.map((send) => send.person))).toEqual([watch.person]);
  });
});

describe("the change of a threat level", () => {
  const CHANGES: StatusConfig = { changes: true };

  it("tells a rise at once, and a fall after the calm time", () => {
    const copy = new Copy([]);
    expect(copy.pass(DUE, [], CHANGES).reports).toEqual([]);
    expect(copy.pass(DUE + 1, [real("notice")], CHANGES).alerts.map((report) => report.headline)).toEqual(["Home: the threat level is notice"]);
    const up = copy.pass(DUE + 2, [real("notice"), real("life-safety", places[0], "b")], CHANGES);
    expect(up.alerts).toMatchObject([{ kind: { code: "system.status.level" }, addresses: [watch.person], parameters: { place: [home], level: ["life-safety"], from: ["notice"] } }]);
    expect(up.reports.every((report) => reportSchema.safeParse(report).success)).toBe(true);
    const below = copy.pass(DUE + 3, [real("notice")], CHANGES);
    expect(below.reports).toEqual([]);
    expect(below.step.wakeAt).toBe(DUE + 3 + DEFAULT_STATUS_CALM);
    expect(copy.pass(DUE + 2 + DEFAULT_STATUS_CALM, [real("notice")], CHANGES).reports).toEqual([]);
    expect(copy.pass(DUE + 3 + DEFAULT_STATUS_CALM, [real("notice")], CHANGES).alerts.map((report) => report.headline)).toEqual(["Home: the threat level is notice"]);
  });

  it("tells nothing for an alert that ends and starts again in the calm time", () => {
    const copy = new Copy([]);
    copy.pass(DUE, [real("urgent")], CHANGES);
    for (let step = 1; step < 20; step += 1) expect(copy.pass(DUE + step * 20 * MINUTE, step % 2 === 0 ? [real("urgent")] : [], CHANGES).reports).toEqual([]);
  });

  it("falls to the highest level of the calm time, then to a lower level after one more calm time", () => {
    const copy = new Copy([]);
    const levels = (at: number, found: readonly Incident[]): readonly (string | undefined)[] => copy.pass(at, found, { changes: true, calm: 10 }).alerts.map((report) => report.parameters["level"]?.[0]);
    expect(levels(DUE, [real("life-safety")])).toEqual(["life-safety"]);
    expect(levels(DUE + 1, [])).toEqual([]);
    expect(levels(DUE + 5, [real("notice")])).toEqual([]);
    expect(levels(DUE + 11, [])).toEqual(["notice"]);
    expect(levels(DUE + 20, [])).toEqual([]);
    expect(levels(DUE + 21, [])).toEqual(["none"]);
  });

  it("tells no level for an alert of the digest", () => {
    expect(new Copy([]).pass(DUE, [real("digest")], CHANGES).reports).toEqual([]);
  });

  it("ends the message of a place with no alert after its hold, and tells it no second time", () => {
    const copy = new Copy([]);
    const none = { changes: true, calm: 0 };
    copy.pass(DUE, [real("notice")], none);
    const at = DUE + 1;
    expect(copy.pass(at, [], none).alerts.map((report) => report.headline)).toEqual(["Home: no alert at this time"]);
    expect(copy.pass(at + STATUS_CLEAR_HOLD - 1, [], none).reports).toEqual([]);
    expect(copy.pass(at + STATUS_CLEAR_HOLD, [], none).reports.map((report) => report.op)).toEqual(["cancel"]);
    expect(copy.pass(at + 2 * STATUS_CLEAR_HOLD, [], none).reports).toEqual([]);
  });

  it("ends the lines of a person with no status", () => {
    const copy = new Copy([]);
    copy.pass(DUE, [real("notice")], { daily: DAILY, changes: true });
    expect(copy.pass(DUE + 1, [real("notice")], {}).reports.map((report) => report.op)).toEqual(["cancel", "cancel"]);
  });
});

describe("two copies and a restart", () => {
  const BOTH: StatusConfig = { daily: DAILY, changes: true };
  const watching = (copy: string, read: number): readonly CopyWatch[] => [{ copy, skewLimit: 2_000, maxAge: HOUR, since: DUE - DAY, read: { at: read, skew: 0, sameConfig: true } }];

  it("sends each message from one copy, and sends none again after a handover or a restart", () => {
    const shared: Report[] = [];
    const a = new Copy(shared, "copy-a");
    const b = new Copy(shared, "copy-b");
    expect(b.pass(DUE, [real("notice")], BOTH, watching("copy-a", DUE)).reports).toEqual([]);
    expect(a.pass(DUE, [real("notice")], BOTH, watching("copy-b", DUE)).alerts).toHaveLength(2);
    a.restart();
    expect(a.pass(DUE + 1, [real("notice")], BOTH, watching("copy-b", DUE)).reports).toEqual([]);
    // The first copy is silent past the handover. The second copy sends only what no copy told.
    const later = DUE + SHARED_HANDOVER;
    expect(b.pass(later, [real("notice")], BOTH, watching("copy-a", DUE)).reports).toEqual([]);
    expect(b.pass(later + 1, [real("urgent")], BOTH, watching("copy-a", DUE)).alerts.map((report) => report.parameters["level"])).toEqual([["urgent"]]);
    // The first copy comes back with the same level. It ends its old line, and it tells nothing.
    expect(a.pass(later + 2, [real("urgent")], BOTH, watching("copy-b", later)).alerts).toEqual([]);
  });

  it.each(SEEDS)("tells one time each level that the place has, in each order of alerts, restarts and copies, with the seed %i", (seed) => {
      const draw = random(seed);
      const names = ["none", "digest", "notice", "urgent", "life-safety"] as const;
      const shared: Report[] = [];
      const copies = [new Copy(shared, "copy-a"), new Copy(shared, "copy-b")] as const;
      let at = DUE;
      let told = "none";
      for (let step = 0; step < 100; step += 1) {
        const level = draw.pick(names);
        at += draw.int(1, 60) * MINUTE;
        const copy = copies[draw.next() < 0.5 ? 0 : 1];
        if (draw.next() < 0.2) copy.restart();
        const { alerts } = copy.pass(at, level === "none" ? [] : [real(level)], BOTH);
        for (const report of alerts.filter((entry) => entry.kind.code === "system.status.level")) {
          // Two messages in sequence have different levels, and each one names the level before it.
          expect(report.parameters["from"]).toEqual([told]);
          expect(report.parameters["level"]).not.toEqual([told]);
          told = report.parameters["level"]![0]!;
        }
        // A rise is never late: after a pass, the told level is at or above the level of the place.
        const order = ["none", "notice", "urgent", "life-safety"];
        expect(order.indexOf(told)).toBeGreaterThanOrEqual(order.indexOf(level === "digest" ? "none" : level));
      }
      const days = shared.filter((report) => report.op === "alert" && report.kind.code === "system.status.daily").map((report) => report.onset);
      expect(new Set(days).size).toBe(days.length);
  });
});

describe("the problems of a status", () => {
  const push = "push" as ChannelId;
  const notice: EscalationPolicy = { level: "notice", steps: [{ channel: push, at: 0 }], exhaustedAfter: 0 };

  it("finds a bad time, a bad calm time, no place and no policy", () => {
    expect(statusProblems({ daily: DAILY, changes: true, calm: 0 }, { watch, policies: [notice] })).toEqual([]);
    expect(statusProblems({}, { watch, policies: [] })).toEqual([]);
    expect(statusProblems({ daily: { zone: "Mars/Base", time: "25:00" }, calm: -1 }, { watch, policies: [notice] })).toHaveLength(3);
    expect(statusProblems({ changes: true }, { watch: { ...watch, places: [] }, policies: [] })).toHaveLength(2);
  });
});
