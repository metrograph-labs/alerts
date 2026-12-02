import { knownKind } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";

import { item } from "./fixtures.ts";
import { compileRules, readRules } from "./rules.ts";
import { DEFAULT_RULES, DEFAULT_TERMS } from "./terms.ts";

const rules = compileRules(DEFAULT_RULES);

describe("the free rules", () => {
  it("use only kind codes of the taxonomy", () => {
    expect(Object.keys(DEFAULT_TERMS).filter((kind) => !knownKind(kind))).toEqual([]);
  });

  it("flag a flash flood with the deeper kind", () => {
    const verdict = readRules(rules, item("a", "Breaking: flash flooding traps drivers in a city on a river"));
    expect(verdict.action).toBe("flag");
    if (verdict.action !== "flag") return;
    expect(verdict.kind).toBe("met.flood.flash");
    expect(verdict.probability).toBeGreaterThan(0);
    expect(verdict.probability).toBeLessThan(1);
  });

  it("find a plural form and a term in the text", () => {
    const verdict = readRules(rules, item("b", "Night of fear", "Two earthquakes shook a coastal town, and people were injured."));
    expect(verdict).toMatchObject({ action: "flag", kind: "geo.earthquake" });
  });

  it("drop an item with no hazard term", () => {
    expect(readRules(rules, item("c", "A bakery opens a second shop downtown")).action).toBe("drop");
  });

  it("drop an item with only tone words", () => {
    expect(readRules(rules, item("d", "Breaking: urgent emergency now")).action).toBe("drop");
  });

  it("lower the score of a story about a past event", () => {
    const now = readRules(rules, item("e", "Wildfire forces people out of a valley town"));
    const past = readRules(rules, item("f", "Wildfire anniversary: a valley town ten years ago"));
    expect(past.score).toBeLessThan(now.score);
  });

  it("match whole words only", () => {
    expect(readRules(rules, item("g", "The quaker meeting house has a new roof")).action).toBe("drop");
  });
});
