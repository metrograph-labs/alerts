import { describe, expect, it } from "vitest";

import { matchSubjects } from "./assess.ts";
import { personInterests } from "./config.ts";
import type { PersonId, PersonWatch } from "./contracts.ts";
import { HOLDING_SYSTEMS, holdingWatches, watchWithHoldings } from "./holdings.ts";
import { personConfigSchema } from "./schemas.ts";

const watch: PersonWatch = { person: "p1" as PersonId, places: [], rules: [], subjects: [{ system: "alerts.source" }] };

describe("holdingWatches", () => {
  it("gives one watched subject for each holding, in the system of its type", () => {
    expect(holdingWatches({ prices: ["vix"], securities: ["BRK.B"], banks: ["29566"], currencies: ["JPY"] })).toEqual([
      { system: "ticker", id: "BRK.B" },
      { system: "fdic-cert", id: "29566" },
      { system: "currency", id: "JPY" },
      { system: "price-series", id: "vix" },
    ]);
    expect(holdingWatches({})).toEqual([]);
  });
});

describe("watchWithHoldings", () => {
  it("keeps the watch with no holdings", () => {
    expect(watchWithHoldings(watch, undefined)).toBe(watch);
    expect(watchWithHoldings(watch, { securities: [] })).toBe(watch);
  });

  it("adds a subject one time only, and not when the watch takes the whole system", () => {
    const own: PersonWatch = { ...watch, subjects: [{ system: "ticker", id: "ABC" }, { system: "currency" }] };
    expect(watchWithHoldings(own, { securities: ["ABC", "XYZ", "XYZ"], currencies: ["JPY"] }).subjects).toEqual([
      { system: "ticker", id: "ABC" },
      { system: "currency" },
      { system: "ticker", id: "XYZ" },
    ]);
  });
});

describe("the holdings of a person of the configuration", () => {
  it("reach the watch of the person at the load, with and with no defaults", () => {
    const halt = { about: [{ system: HOLDING_SYSTEMS.securities, id: "ABC", label: "ABC Corp" }] };
    for (const defaults of [undefined, {}]) {
      const { watch: loaded } = personInterests({ watch, holdings: { securities: ["ABC"] }, ...(defaults === undefined ? {} : { defaults }) });
      expect(matchSubjects(halt, loaded.subjects ?? [])).toEqual([{ system: "ticker", id: "ABC" }]);
      expect(loaded.interests === undefined).toBe(defaults === undefined);
    }
    expect(matchSubjects(halt, personInterests({ watch }).watch.subjects ?? [])).toEqual([]);
  });

  it("pass the schema only in the form of their system", () => {
    const person = (holdings: unknown): boolean => personConfigSchema.safeParse({ watch, holdings }).success;
    expect(person({ securities: ["BRK.B"], banks: ["29566"], currencies: ["JPY"], prices: ["us-gasoline-regular"] })).toBe(true);
    expect(person({ securities: ["brk.b"] })).toBe(false);
    expect(person({ banks: ["First Bank"] })).toBe(false);
    expect(person({ currencies: ["yen"] })).toBe(false);
    expect(person({ prices: ["VIX"] })).toBe(false);
    expect(person({ amounts: ["1"] })).toBe(false);
  });

  it("do not go into the text of a problem: the schema names the field, and not the holding", () => {
    for (const holdings of [{ securities: ["zzheld"] }, { banks: ["zzheld"] }, { currencies: ["zzheld"] }, { prices: ["ZZHELD"] }]) {
      const read = personConfigSchema.safeParse({ watch, holdings });
      const text = JSON.stringify(read.error?.issues);
      expect(text).toContain(Object.keys(holdings)[0]);
      expect(text.toLowerCase()).not.toContain("zzheld");
    }
  });
});
