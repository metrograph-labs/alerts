import type { PeopleLookup } from "./watchwarn.ts";

/**
 * The people of one UGC code from a population table, or no read. The form is that of `ugcPeople` of
 * `@procedures/geo`, but this package does not import it: the measure script gives the rows as data.
 */
export type UgcPeopleRow =
  | { readonly read: true; readonly ugc: string; readonly value: number; readonly year: number; readonly sources: readonly string[] }
  | { readonly read: false; readonly ugc: string };

/** The result of `peopleLookupOf`: the lookup, and the count of the codes with no read. */
export interface PeopleLookupResult {
  readonly lookup: PeopleLookup;
  /** The UGC codes with no read of the people, in their order. A code with no read is absent from the lookup. */
  readonly unread: readonly string[];
}

/**
 * This function gives the lookup of the people of the tally from the rows of a population table.
 * The lookup has the value of each code with a read and the one year of the estimates.
 * It also has the sources of all the rows, in sorted order.
 *
 * @throws Error when the rows have two years, when no row has a read, or when two rows have the same code.
 */
export function peopleLookupOf(rows: Iterable<UgcPeopleRow>): PeopleLookupResult {
  const people: Record<string, number> = {};
  const seen = new Set<string>();
  const sources = new Set<string>();
  const unread: string[] = [];
  let year: number | undefined;
  for (const row of rows) {
    if (seen.has(row.ugc)) throw new Error(`Two rows of the people have the code ${row.ugc}.`);
    seen.add(row.ugc);
    if (!row.read) {
      unread.push(row.ugc);
      continue;
    }
    if (year === undefined) year = row.year;
    else if (row.year !== year) throw new Error(`The rows of the people have two years: ${String(year)} and ${String(row.year)} (${row.ugc}).`);
    for (const source of row.sources) sources.add(source);
    people[row.ugc] = row.value;
  }
  if (year === undefined) throw new Error("No row of the people has a read.");
  return { lookup: { year, sources: [...sources].sort(), people }, unread };
}
