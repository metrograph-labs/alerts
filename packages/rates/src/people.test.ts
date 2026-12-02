import { describe, expect, it } from "vitest";
import { peopleLookupOf, type UgcPeopleRow } from "./people.ts";
import { AlertTally, peopleMap } from "./watchwarn.ts";

const rows: UgcPeopleRow[] = [
  { read: true, ugc: "NMC031", value: 70_000, year: 2025, sources: ["census.pep-county"] },
  { read: true, ugc: "NMZ201", value: 12_500.5, year: 2025, sources: ["nws.zone-county", "census.pep-county"] },
  { read: false, ugc: "ASZ001" },
];

describe("the lookup of the people", () => {
  it("gives the value of each code with a read, the year and the sorted sources", () => {
    const { lookup, unread } = peopleLookupOf(rows);
    expect(lookup).toEqual({ year: 2025, sources: ["census.pep-county", "nws.zone-county"], people: { NMC031: 70_000, NMZ201: 12_500.5 } });
    expect(unread).toEqual(["ASZ001"]);
    expect([...peopleMap(lookup)]).toEqual([
      ["NMC031", 70_000],
      ["NMZ201", 12_500.5],
    ]);
  });

  it("is a lookup that the tally takes", () => {
    expect(() => new AlertTally({ first: 2024, last: 2025 }, peopleLookupOf(rows).lookup)).not.toThrow();
  });

  it("refuses two years, two rows with one code and a table with no read", () => {
    expect(() => peopleLookupOf([...rows, { read: true, ugc: "NMC001", value: 5, year: 2024, sources: ["census.pep-county"] }])).toThrow("two years: 2025 and 2024 (NMC001)");
    expect(() => peopleLookupOf([...rows, rows[0]!])).toThrow("Two rows of the people have the code NMC031.");
    expect(() => peopleLookupOf([{ read: false, ugc: "ASZ001" }])).toThrow("No row of the people has a read.");
  });
});
