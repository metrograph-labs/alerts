import { random, seedsFrom } from "@mark1russell7/rigor-generators";
import { compareCodeUnits } from "@mark1russell7/text/order";
import { describe, expect, it } from "vitest";
import { assess, DEFAULT_ASSESS_POLICY, foreignIncidents, reachedAssessment, withAssessments } from "./assess.ts";
import { LEVELS, type ChannelDescriptor, type ChannelId, type Delivery, type EscalationPolicy, type Incident, type Instant, type Level, type PersonId, type PlaceId, type QuietWindow, type Report, type ReportId, type WatchedPlace } from "./contracts.ts";
import { policyFor, route, type EscalationHold, type Recipient } from "./delivery.ts";
import { planDigests, type DigestEntry, type DigestInput, type DigestPlan, type DigestSend } from "./digest.ts";
import { dailyInstant, digestTimeOf, inQuietWindow, rankDelayOf, rankFloors } from "./escalation.ts";
import { digestKey, messageKey } from "./ids.ts";

// AL-222: the digest reads the deliveries and the holds of each incident from an index, and `assess` keeps the assessment of
// the last time. These tests compare the plans and the routes with the plans and the routes of the code before the change.

const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ZONE = "America/Chicago";
// 2026-04-02 12:00 UTC is 07:00 in Kansas: the end of the quiet window, thus a digest time.
const DIGEST = Date.UTC(2026, 3, 2, 12);
const push = "push" as ChannelId;
const sms = "sms" as ChannelId;
const home = "place-1" as PlaceId;
const away = "place-2" as PlaceId;
const places: readonly WatchedPlace[] = [
  { id: home, codes: [{ system: "ugc", code: "KSC173" }], bufferKm: 5 },
  { id: away, codes: [{ system: "ugc", code: "KSC079" }], bufferKm: 5 },
];
const AREAS = [[{ type: "code", system: "ugc", code: "KSC173" }], [{ type: "code", system: "ugc", code: "KSC079" }], [{ type: "code", system: "ugc", code: "TXC201" }]] as const;
const SEVERITIES = [
  { severity: "minor", urgency: "expected" },
  { severity: "moderate", urgency: "expected" },
  { severity: "severe", urgency: "immediate" },
  { severity: "extreme", urgency: "immediate" },
] as const;

function channel(id: ChannelId): ChannelDescriptor {
  return { id, title: id, dependsOn: [], uses: ["internet", "dns"], breaksThrough: false, repeats: false, ack: "none", maxTitle: 250, maxBody: 1024 };
}
const CHANNELS = [channel(push), channel(sms)];

/** This function gives a seeded state of a delivery step: some persons, many incidents, and many deliveries and holds. */
function seededInput(seed: number): DigestInput {
  const rng = random(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rng.next() * items.length)]!;
  const ids: ReportId[] = Array.from({ length: 60 }, (_, index) => index.toString(16).padStart(64, "0") as ReportId);
  const persons = Array.from({ length: 3 }, (_, index) => `person-${String(index + 1)}` as PersonId);
  const reports: Report[] = ids.map((id) => {
    const received = DIGEST - Math.floor(rng.next() * 40) * HOUR + (rng.next() < 0.1 ? 2 * HOUR : 0);
    const level = pick(SEVERITIES);
    return {
      id,
      source: "nws-api" as Report["source"],
      origin: "nws",
      key: id,
      references: [],
      correlation: [],
      status: "actual",
      op: "alert",
      kind: { code: "met.flood", label: "Flood" },
      categories: ["met"],
      ...level,
      certainty: "observed",
      response: ["monitor"],
      sent: received,
      received,
      areas: pick(AREAS),
      about: [],
      sender: "w-nws.webmaster@noaa.gov",
      headline: `Flood ${id.slice(-2)}`,
      observation: "obs" as Report["observation"],
      parameters: {},
    };
  });
  // Each incident has one to three reports. The anchor is the first.
  const incidents: Incident[] = [];
  for (let index = 0; index < ids.length; ) {
    const size = 1 + Math.floor(rng.next() * 3);
    const group = ids.slice(index, index + size);
    index += size;
    const head = reports[ids.indexOf(group[0]!)]!;
    incidents.push({
      anchor: group[0]!,
      reports: group,
      status: "actual",
      kind: head.kind,
      severity: head.severity,
      urgency: head.urgency,
      certainty: "observed",
      areas: head.areas,
      about: [],
      live: rng.next() < 0.8,
      corroboration: 1,
    });
  }
  const levels: Level[] = ["digest", "notice", "urgent", "life-safety"];
  const deliveries: Delivery[] = Array.from({ length: 150 }, (_, index) => {
    const person = pick(persons);
    const incident = pick(ids);
    const level = pick(levels);
    const step = rng.next() < 0.7 ? 0 : 1;
    const at = DIGEST - Math.floor(rng.next() * 48 * 60) * MINUTE + (rng.next() < 0.1 ? HOUR : 0);
    return { key: `${messageKey({ incident, level, person, step })}#${String(index)}`, incident, level, person, channel: step === 0 ? push : sms, step, at, receipt: {} };
  });
  const holds: EscalationHold[] = Array.from({ length: 60 }, () => ({ incident: pick(ids), level: pick(levels), person: pick(persons), episode: 0, at: DIGEST - Math.floor(rng.next() * 40) * HOUR }));
  const digestPolicy: EscalationPolicy = {
    level: "digest",
    steps: rng.next() < 0.5 ? [{ channel: push, at: 0 }] : [{ channel: push, at: 0 }, { channel: sms, at: 10 * MINUTE }],
    exhaustedAfter: 0,
  };
  const quiet: QuietWindow = { zone: ZONE, start: "22:00", end: "07:00" };
  const recipients: Recipient[] = persons.map((person, index) => ({
    watch: { person, places: index === 2 ? [away] : [home, away], rules: [], ...(index === 1 ? {} : { quiet }) },
    policies: [
      { level: "life-safety", steps: [{ channel: push, at: 0 }], exhaustedAfter: 20 * MINUTE },
      { level: "urgent", steps: [{ channel: push, at: 0 }], exhaustedAfter: 0 },
      { level: "notice", steps: [{ channel: push, at: 0 }], exhaustedAfter: 0 },
      index === 1 ? { ...digestPolicy, daily: { zone: ZONE, time: "08:00" } } : digestPolicy,
    ],
    addresses: { push: { user: "fake-user" }, sms: { to: "+9990000000" } },
  }));
  const now = DIGEST + Math.floor(rng.next() * 4) * HOUR;
  return { state: { reports, deliveries, acks: [], ends: [], retired: [] }, incidents, recipients, places, channels: CHANNELS, holds, now };
}

describe("planDigests with the index of the deliveries (AL-222)", () => {
  it("gives the plan of the code before the index for each seeded state", () => {
    let entries = 0;
    for (const seed of SEEDS) {
      const input = seededInput(seed);
      const plan = planDigests(input);
      expect(plan).toEqual(planDigestsBefore(input));
      entries += plan.sends.reduce((sum, send) => sum + send.entries.length, 0);
    }
    // The states give digests with entries. Thus the comparison is not of empty plans only.
    expect(entries).toBeGreaterThan(0);
  });
});

describe("assess with the memory of the last time (AL-222)", () => {
  // A copy of each incident is a new key of the memory. Thus its assessment and its routes have no memory.
  const fresh = (input: DigestInput): DigestInput => ({ ...input, incidents: input.incidents.map((incident) => ({ ...incident })) });

  it("keeps no assessment outside a scope", () => {
    const input = seededInput(SEEDS[0]!);
    const incident = input.incidents[0]!;
    const watch = input.recipients[0]!.watch;
    const first = assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now);
    expect(assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now)).not.toBe(first);
    const inside = withAssessments(() => [assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now), assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now)]);
    expect(inside[1]).toBe(inside[0]);
    expect(inside[0]).toEqual(first);
    expect(assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now)).not.toBe(inside[0]);
  });

  it("ends the memory when the promise of the scope settles", async () => {
    const input = seededInput(SEEDS[0]!);
    const incident = input.incidents[0]!;
    const watch = input.recipients[0]!.watch;
    let held: unknown;
    await withAssessments(async () => {
      held = assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now);
      await Promise.resolve();
      expect(assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now)).toBe(held);
    });
    expect(assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now)).not.toBe(held);
  });

  it("gives the assessment of a first call after calls at other times and with the other value of foreign", () => withAssessments(() => {
    for (const seed of SEEDS) {
      const input = seededInput(seed);
      const copies = fresh(input).incidents;
      for (const [index, incident] of input.incidents.entries()) {
        for (const { watch } of input.recipients) {
          const before = assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now - HOUR, true);
          expect(assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now - HOUR, true)).toBe(before);
          const now = assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now);
          expect(now).toEqual(assess(copies[index]!, watch, places, DEFAULT_ASSESS_POLICY, input.now));
          expect(assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now, true)).toEqual(assess({ ...incident }, watch, places, DEFAULT_ASSESS_POLICY, input.now, true));
          expect(assess(incident, watch, places, DEFAULT_ASSESS_POLICY, input.now - HOUR, true)).toEqual(before);
        }
      }
    }
  }));

  it("gives the routes and the digests of incidents with no memory, also after earlier calls of the step", () => withAssessments(() => {
    for (const seed of SEEDS) {
      const input = seededInput(seed);
      const routeInput = { state: input.state, incidents: input.incidents, recipients: input.recipients, places, starts: [], cancelled: new Set<string>(), channels: CHANNELS, now: input.now };
      // The calls of one step: the routes, the digest, and the routes again after a write.
      const first = route(routeInput);
      const digests = planDigests(input);
      expect(route(routeInput)).toEqual(first);
      const cold = fresh(input);
      expect(route({ ...routeInput, incidents: cold.incidents })).toEqual(first);
      expect(planDigests(cold)).toEqual(digests);
      // A later time gives the routes of that time, not the routes of the memory.
      const later = input.now + 3 * HOUR;
      expect(route({ ...routeInput, now: later })).toEqual(route({ ...routeInput, incidents: fresh(input).incidents, now: later }));
    }
  }));
});

// The code of `planDigests` before the index (AL-222), as the model of the tests. Each incident filters each delivery of the person.
function planDigestsBefore(input: DigestInput): DigestPlan {
  const { state, now } = input;
  const policy = input.assess ?? DEFAULT_ASSESS_POLICY;
  const floors = rankFloors(input.channels, input.rankFloor);
  const rank = nonNegative(input.rank);
  const delay = nonNegative(rankDelayOf("digest", input.rankDelays, input.rankDelay));
  const isForeign = foreignIncidents(state.reports, input.sources);
  const received = new Map<string, Instant>();
  for (const report of state.reports) {
    const known = received.get(report.id);
    if (Number.isFinite(report.received) && (known === undefined || report.received < known)) received.set(report.id, report.received);
  }
  const receiptOf = (incident: Incident): Instant => Math.min(...[incident.anchor, ...incident.reports].map((id) => received.get(id) ?? Number.POSITIVE_INFINITY));
  const sends: DigestSend[] = [];
  const wakes: Instant[] = [];
  for (const recipient of input.recipients) {
    const { watch } = recipient;
    const person = watch.person;
    const digest = policyFor(recipient.policies, "digest", { status: "actual", about: [] });
    const daily = digest === undefined ? undefined : digestTimeOf(digest, watch.quiet);
    if (digest === undefined || daily === undefined) continue;
    const waitOf = (channelId: ChannelId): number => rank * Math.max(delay, floors.get(channelId) ?? 0);
    const upcoming = dailyInstant(daily, now, true);
    if (upcoming !== undefined) for (const step of digest.steps) wakes.push(upcoming + nonNegative(step.at) + waitOf(step.channel));
    const at = dailyInstant(daily, now);
    if (at === undefined) continue;
    const before = dailyInstant(daily, at - 1);
    const mine = state.deliveries.filter((delivery) => delivery.person === person);
    const holds = (input.holds ?? []).filter((hold) => hold.person === person && hold.at <= at && (before === undefined || hold.at > before));
    digest.steps.forEach((step, index) => {
      if (mine.some((delivery) => delivery.level === "digest" && delivery.step === index && delivery.at >= at)) return;
      const entries: DigestEntry[] = [];
      for (const incident of input.incidents) {
        const reports = new Set<string>([incident.anchor, ...incident.reports]);
        const own = mine.filter((delivery) => reports.has(delivery.incident));
        const told = own.filter((delivery) => delivery.level === "digest" && delivery.step === index);
        const louder = own.filter((delivery) => delivery.level !== "digest");
        const night = louder.filter(
          (delivery) => delivery.level !== "life-safety" && delivery.at <= at && (before === undefined || delivery.at > before) && inQuietWindow(watch.quiet, delivery.at),
        );
        if (night.length > 0) {
          if (!told.some((delivery) => delivery.at >= at)) entries.push({ incident, level: highest(night.map((delivery) => delivery.level)) });
          continue;
        }
        const held = louder.length === 0 ? holds.filter((hold) => reports.has(hold.incident)) : [];
        if (held.length > 0) {
          if (!told.some((delivery) => delivery.at >= at)) entries.push({ incident, level: highest(held.map((hold) => hold.level)) });
          continue;
        }
        if (louder.length > 0 || told.length > 0 || !incident.live || !(receiptOf(incident) <= at)) continue;
        if (reachedAssessment(assess(incident, watch, input.places, policy, now, isForeign(incident))).level === "digest") entries.push({ incident, level: "digest" });
      }
      if (entries.length === 0) return;
      const due = at + nonNegative(step.at) + waitOf(step.channel);
      if (now < due) {
        wakes.push(due);
        return;
      }
      entries.sort((a, b) => LEVELS.indexOf(b.level) - LEVELS.indexOf(a.level) || receiptOf(a.incident) - receiptOf(b.incident) || compareCodeUnits(a.incident.anchor, b.incident.anchor));
      sends.push({ person, channel: step.channel, step: index, at, due, key: digestKey({ person, at, step: index }), quiet: inQuietWindow(watch.quiet, now), entries });
    });
  }
  const later = wakes.filter((time) => Number.isFinite(time) && time > now);
  return later.length === 0 ? { sends } : { sends, wakeAt: Math.min(...later) };
}

const nonNegative = (value: number | undefined): number => (value !== undefined && Number.isFinite(value) && value > 0 ? value : 0);
const highest = (levels: readonly Level[]): Level => LEVELS[Math.max(0, ...levels.map((level) => LEVELS.indexOf(level)))]!;
