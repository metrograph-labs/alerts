/**
 * This module puts equal records of many persons into one record. A burst gives one start and one hold of an incident to
 * each person at the same time. Thus one record tells them all, and the log grows with the incidents, not with the
 * incidents times the persons (AL-155). It is pure.
 */
import { compareCodeUnits } from "@mark1russell7/text/order";
import type { PersonId } from "./contracts.ts";

/** A record of one person or of more persons. */
export interface PersonRecord {
  /** The first person of the record. */
  readonly person: PersonId;
  /** The other persons of the record, sorted. Each one is after `person`. */
  readonly others?: readonly PersonId[];
}

/** The most persons of one record. Thus a record stays under approximately 32 KB in the log, and more persons have more records. */
export const RECORD_PERSONS = 1_000;

/** This function gives each person of a record: the person of the record, then its other persons. */
export function personsOf(record: PersonRecord): readonly PersonId[] {
  return record.others === undefined ? [record.person] : [record.person, ...record.others];
}

/** This function tells if a record has a person. The persons are sorted, thus the search halves the list at each step. */
export function hasPerson(record: PersonRecord, person: PersonId): boolean {
  if (record.person === person) return true;
  const others = record.others ?? [];
  let [low, high] = [0, others.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compareCodeUnits(others[middle]!, person) < 0) low = middle + 1;
    else high = middle;
  }
  return others[low] === person;
}

/**
 * This function puts the records with one key into one record, with at most `RECORD_PERSONS` persons. The key must hold each
 * field of the record except its persons. The records are in the order of the first record of each key. With no two records of one
 * key, the function gives its input.
 */
export function groupPersons<T extends PersonRecord>(records: readonly T[], keyOf: (record: T) => string): readonly T[] {
  const groups = Map.groupBy(records, keyOf);
  if (groups.size === records.length) return records;
  return [...groups.values()].flatMap((group) => {
    const persons = [...new Set(group.flatMap(personsOf))].sort(compareCodeUnits);
    const { others: _, ...fields } = group[0]!;
    return Array.from({ length: Math.ceil(persons.length / RECORD_PERSONS) }, (_unused, index) => {
      const [person, ...others] = persons.slice(index * RECORD_PERSONS, (index + 1) * RECORD_PERSONS);
      return { ...fields, person: person!, ...(others.length === 0 ? {} : { others }) } as unknown as T;
    });
  });
}
