import { random, seedsFrom } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import type { Level, PersonId, ReportId } from "./contracts.ts";
import { groupStarts, personsOfStart, type EscalationStart } from "./delivery.ts";
import { groupPersons, hasPerson, personsOf, RECORD_PERSONS } from "./person-records.ts";

const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4, 5, 6, 7, 8]);
const T0 = Date.parse("2026-11-18T12:00:00Z");
const who = (index: number): PersonId => `person-${String(index).padStart(5, "0")}` as PersonId;
const start = (person: PersonId, over: Partial<EscalationStart> = {}): EscalationStart => ({ incident: "incident-a" as ReportId, level: "notice", person, at: T0, ...over });
/** The text of each start of each person, sorted. Thus two lists with the same starts are equal. */
const pairs = (starts: readonly EscalationStart[]): string[] => starts.flatMap((item) => personsOfStart(item).map((person) => `${item.incident} ${item.level} ${String(item.at)} ${String(item.silent === true)} ${person}`)).sort();

describe("the records of many persons", () => {
  it("gives one record for each incident, level, time and mode, and loses no start", () => {
    for (const seed of SEEDS) {
      const rng = random(seed);
      const levels: readonly Level[] = ["notice", "urgent"];
      const all = Array.from({ length: 400 }, () =>
        start(who(Math.floor(rng.next() * 60)), {
          incident: `incident-${String(Math.floor(rng.next() * 3))}` as ReportId,
          level: levels[Math.floor(rng.next() * 2)]!,
          at: T0 + Math.floor(rng.next() * 2),
          ...(rng.next() < 0.5 ? { silent: true as const } : {}),
        }),
      );
      const starts = [...new Map(all.map((item) => [pairs([item])[0], item])).values()];
      const grouped = groupStarts(starts);
      expect(grouped.length, `seed ${String(seed)}`).toBe(new Set(starts.map((item) => `${item.incident} ${item.level} ${String(item.at)} ${String(item.silent)}`)).size);
      expect(pairs(grouped), `seed ${String(seed)}`).toEqual(pairs(starts));
      // The order of the input does not change the persons of a record, and a second call changes nothing.
      expect(pairs(groupStarts(starts.toReversed()))).toEqual(pairs(starts));
      expect(groupStarts(grouped)).toBe(grouped);
    }
  });

  it("puts at most RECORD_PERSONS persons in one record", () => {
    const persons = Array.from({ length: RECORD_PERSONS * 2 + 1 }, (_, index) => who(index));
    const grouped = groupStarts(persons.map((person) => start(person)));
    expect(grouped.map((item) => personsOfStart(item).length)).toEqual([RECORD_PERSONS, RECORD_PERSONS, 1]);
    expect(grouped.flatMap(personsOfStart)).toEqual(persons);
    // A record of one person has the form of an old record.
    expect(grouped[2]).toEqual(start(who(RECORD_PERSONS * 2)));
  });

  it("finds exactly the persons of a record", () => {
    const [record] = groupPersons(Array.from({ length: 9 }, (_, index) => ({ person: who(index * 2) })), () => "one");
    expect(personsOf(record!)).toHaveLength(9);
    for (let index = 0; index < 20; index += 1) expect(hasPerson(record!, who(index)), who(index)).toBe(index % 2 === 0 && index < 18);
    expect(hasPerson({ person: who(1) }, who(2))).toBe(false);
  });
});
