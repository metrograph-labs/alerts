import {
  compareRoutes,
  EMPTY_STATE,
  groupHolds,
  groupStarts,
  incidents,
  limitRoutes,
  messageKey,
  reportId,
  routerOf,
  throttleRoutes,
  type Acknowledgment,
  type ChannelDescriptor,
  type ChannelId,
  type Delivery,
  type EscalationEnd,
  type EscalationHold,
  type EscalationStart,
  type Level,
  type ObservationId,
  type PersonId,
  type PlaceId,
  type Recipient,
  type Report,
  type SourceId,
  type WatchedPlace,
} from "@mark1russell7/alerts";
import { random, seedsFrom } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { hasWork, itemsOfPersons, recipientParts, routesInParts, type LimitedRoutes, type PartsInput } from "./route-parts.ts";

const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
const MINUTE = 60_000;
const T0 = Date.parse("2026-11-18T12:00:00Z");
const NOW = T0 + 10 * MINUTE;
const API = "api" as SourceId;
const TEXT = "text" as ChannelId;
const PUSH = "push" as ChannelId;
const LEVELS_HERE = ["notice", "urgent", "life-safety"] as const satisfies readonly Level[];
const CHANNELS: readonly ChannelDescriptor[] = [TEXT, PUSH].map((id) => ({ id, title: id, dependsOn: [], uses: [], breaksThrough: true, repeats: id === PUSH, ack: id === PUSH ? "poll" : "none", maxTitle: 250, maxBody: 1024 }));
const PLACE: WatchedPlace = { id: "place:a" as PlaceId, codes: [{ system: "ugc", code: "KSZ083" }], bufferKm: 0 };

const personOf = (index: number): PersonId => `person-${String(index).padStart(3, "0")}` as PersonId;
const recipientOf = (index: number): Recipient => ({
  watch: { person: personOf(index), places: [PLACE.id], rules: [] },
  policies: LEVELS_HERE.map((level) => ({ level, steps: [{ channel: level === "notice" ? TEXT : PUSH, at: 0 }, { channel: TEXT, at: 5 * MINUTE }], exhaustedAfter: 8 * MINUTE })),
  addresses: { text: {}, push: {} },
});
const reportOf = (index: number, severity: Report["severity"], ends: number): Report => ({
  id: reportId({ source: API, key: `f${String(index)}`, sent: T0 }),
  source: API,
  origin: "nws",
  key: `f${String(index)}`,
  references: [],
  correlation: [],
  status: "actual",
  op: "alert",
  kind: { code: index % 2 === 0 ? "met.flood" : "met.tornado", label: "Statement" },
  categories: ["met"],
  severity,
  urgency: severity === "moderate" ? "expected" : "immediate",
  certainty: "observed",
  response: [severity === "moderate" ? "monitor" : "shelter"],
  sent: T0,
  received: T0,
  expires: ends,
  areas: [{ type: "code", system: "ugc", code: "KSZ083" }],
  about: [],
  sender: "sender",
  headline: `Statement ${String(index)}`,
  observation: "api:1" as ObservationId,
  parameters: {},
});

/** This function makes a seeded history of a crowd: old starts, sends, acknowledgments, ends and holds of some persons. */
function history(seed: number, persons: number): PartsInput {
  const r = random(`route-parts:${String(seed)}`);
  const reports = Array.from({ length: 9 }, (_, index) => reportOf(index, r.pick(["moderate", "severe", "extreme"] as const), T0 + (r.chance(0.2) ? 5 : 60) * MINUTE));
  const crowd = Array.from({ length: persons }, (_, index) => recipientOf(index));
  const starts: EscalationStart[] = [];
  const deliveries: Delivery[] = [];
  const acks: Acknowledgment[] = [];
  const ends: EscalationEnd[] = [];
  const holds: EscalationHold[] = [];
  const cancelled = new Set<string>();
  for (const { id } of reports) {
    for (const { watch: { person } } of crowd) {
      if (r.chance(0.4)) continue;
      const level = r.pick(LEVELS_HERE);
      const at = T0 + r.int(0, 3) * MINUTE;
      starts.push({ incident: id, level, person, at });
      if (r.chance(0.3)) holds.push({ incident: id, level, person, episode: 0, at });
      else if (r.chance(0.6)) {
        const key = messageKey({ incident: id, level, person, step: 0 });
        deliveries.push({ key, incident: id, level, person, channel: level === "notice" ? TEXT : PUSH, step: 0, at, receipt: {} });
        if (r.chance(0.2)) acks.push({ incident: id, level, person, at: at + MINUTE, via: PUSH });
        if (r.chance(0.2)) cancelled.add(key);
      }
      if (r.chance(0.1)) ends.push({ incident: id, person, at: at + 2 * MINUTE });
    }
  }
  const merge = { ...EMPTY_STATE, reports, deliveries, acks };
  const found = incidents(merge, NOW);
  const router = routerOf({ state: merge, incidents: found, places: [PLACE], starts: groupStarts(starts), ends, cancelled, channels: CHANNELS, now: NOW });
  const part = (recipients: readonly Recipient[]): LimitedRoutes => {
    const limited = limitRoutes({ routes: router(recipients), deliveries, holds: groupHolds(holds), limits: { window: 60 * MINUTE, notice: 2, urgent: 2 }, reports, now: NOW });
    const throttled = throttleRoutes({ routes: limited.routes, deliveries, suppressions: [], reports, now: NOW });
    return { routes: throttled.routes, holds: limited.holds, suppressions: throttled.suppressions };
  };
  return { recipients: crowd, incidents: found.length, part };
}

describe("the routes of a step in parts of the persons (AL-155)", () => {
  it("gives the same starts, holds, suppressions, wake time and work as one list", async () => {
    const seen = { starts: 0, holds: 0, suppressions: 0, dropped: 0 };
    for (const seed of SEEDS) {
      const input = history(seed, 14);
      const whole = await routesInParts(input);
      expect(whole.routes).toHaveLength(whole.count);
      for (const most of [1, input.incidents * 3, input.incidents * 5]) {
        const parts = await routesInParts({ ...input, most });
        const context = `seed ${String(seed)}, ${String(most)} pairs`;
        expect(parts.routes, context).toEqual(whole.routes.filter(hasWork));
        expect(parts.routes, context).toEqual(parts.routes.toSorted(compareRoutes));
        expect([parts.count, parts.wakeAt, [...parts.incidents.keys()].sort()], context).toEqual([whole.count, whole.wakeAt, [...whole.incidents.keys()].sort()]);
        const sorted = (list: readonly unknown[]): string[] => list.map((item) => JSON.stringify(item)).sort();
        expect(sorted(parts.starts.flatMap((entry) => entry.starts.map((start) => [entry.incident.anchor, entry.episode, start]))), context).toEqual(sorted(whole.starts.flatMap((entry) => entry.starts.map((start) => [entry.incident.anchor, entry.episode, start]))));
        expect(sorted(parts.holds), context).toEqual(sorted(whole.holds));
        expect(sorted(parts.suppressions), context).toEqual(sorted(whole.suppressions));
        seen.dropped += parts.count - parts.routes.length;
      }
      seen.starts += whole.starts.length;
      seen.holds += whole.holds.length;
      seen.suppressions += whole.suppressions.length;
    }
    // The histories have each kind of record.
    for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(0);
  });

  it("holds no more routes at one time than one part and the work, for a crowd of each size", async () => {
    const most = async (persons: number): Promise<number> => {
      const input = history(1, persons);
      let largest = 0;
      await routesInParts({ ...input, most: input.incidents * 5, part: (recipients) => {
        const part = input.part(recipients);
        largest = Math.max(largest, part.routes.length);
        return part;
      } });
      return largest;
    };
    const small = await most(10);
    expect(await most(80)).toBeLessThanOrEqual(small * 2);
  });

  it("keeps each route of the given persons, and gives a turn between two parts", async () => {
    const input = history(3, 12);
    const whole = await routesInParts(input);
    const persons = new Set([personOf(4)]);
    let turns = 0;
    const parts = await routesInParts({ ...input, most: input.incidents * 4, persons, turn: async () => { turns += 1; } });
    expect(parts.routes.filter((entry) => entry.person === personOf(4))).toEqual(whole.routes.filter((entry) => entry.person === personOf(4)));
    expect(parts.routes).toHaveLength(whole.routes.filter((entry) => hasWork(entry) || persons.has(entry.person)).length);
    expect(turns).toBe(2);
  });

  it("gives the items of the persons of a part, and reads each item one time for all the parts", () => {
    let reads = 0;
    const items = Array.from({ length: 60 }, (_, index) => ({
      index,
      get person(): PersonId {
        reads += 1;
        return personOf(index % 6);
      },
    }));
    const crowd = Array.from({ length: 5 }, (_, index) => recipientOf(index));
    const of = itemsOfPersons(items, crowd.length);
    // One part with all the persons gets the list as it is, with the items of person 5, who is not in the configuration.
    expect(of(crowd)).toBe(items);
    expect(reads).toBe(0);
    const parts = crowd.map((one) => of([one]).map((item) => item.index));
    expect(parts).toEqual(crowd.map((_, at) => items.map((item) => item.index).filter((index) => index % 6 === at)));
    expect(reads).toBe(items.length);
    expect(of([recipientOf(9)])).toEqual([]);
  });

  it("gives one part under the count of pairs, and each person in one part above it", () => {
    const crowd = Array.from({ length: 7 }, (_, index) => recipientOf(6 - index));
    expect(recipientParts(crowd, 10, 70)).toEqual([crowd]);
    const parts = recipientParts(crowd, 10, 30);
    expect(parts.map((part) => part.map((item) => item.watch.person))).toEqual([[0, 1, 2], [3, 4, 5], [6]].map((part) => part.map(personOf)));
    // With more incidents than pairs, a part still has one person. With no incident, one part has all.
    expect(recipientParts(crowd, 100, 30)).toHaveLength(7);
    expect(recipientParts(crowd, 0, 30)).toEqual([crowd]);
    expect(recipientParts([], 10, 30)).toEqual([[]]);
  });
});
