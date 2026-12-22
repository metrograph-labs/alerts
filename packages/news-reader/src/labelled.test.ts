import { knownKind } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";

import { BASE_LINE_RUNG, compareDefaultLadder } from "./compare.ts";
import { LABELLED_ITEMS, LABELLED_TIME } from "./labelled.ts";
import type { Ask, AskRequest } from "./port.ts";
import { compileRules, readRules } from "./rules.ts";
import { DEFAULT_PRICES, DEFAULT_RUNGS } from "./rungs.ts";
import { DEFAULT_RULES } from "./terms.ts";

const rules = compileRules(DEFAULT_RULES);
const events = LABELLED_ITEMS.filter((one) => one.kind !== null);
const others = LABELLED_ITEMS.filter((one) => one.kind === null);
const flagged = (list: typeof LABELLED_ITEMS) => list.filter((one) => readRules(rules, one.item).action !== "drop");

// The free rules drop these three events: no term, or one weak term. A change of the terms that finds one makes this list shorter.
const LOST: readonly string[] = [
  "Rising floodwater cuts off two villages in the lower valley",
  "Lights out across the borough as a substation fails",
  "Flames race through dry hills toward homes",
];
// The rules send these many items with no event to a model: a drill, a guide and an explanation.
const OTHERS_FLAGGED = 3;

// A perfect model: it knows the label of each item. Its token counts are the size of one short prompt.
const perfect = () => {
  const calls: AskRequest[] = [];
  const ask: Ask = async (request) => {
    calls.push(request);
    const kind = LABELLED_ITEMS.find((one) => request.user.includes(one.item.title))?.kind ?? null;
    return { answer: { kind: kind ?? "met.flood", place: "", probability: kind === null ? 0.02 : 0.95, reason: "test" }, usage: { inputTokens: 900, outputTokens: 60 } };
  };
  return { ask, calls };
};

describe("the labelled set", () => {
  it("has different items, known kinds, and events and other items", () => {
    expect(new Set(LABELLED_ITEMS.map((one) => one.item.id)).size).toBe(LABELLED_ITEMS.length);
    expect(new Set(LABELLED_ITEMS.map((one) => one.item.title)).size).toBe(LABELLED_ITEMS.length);
    expect(events.every((one) => one.kind !== null && knownKind(one.kind))).toBe(true);
    expect(events.length).toBeGreaterThanOrEqual(24);
    expect(others.length).toBeGreaterThanOrEqual(12);
  });

  it("holds the recall and the load of the free rules: an event that they drop is lost for each model", () => {
    const lost = events.filter((one) => !flagged(events).includes(one)).map((one) => one.item.title);
    expect(lost).toEqual(LOST);
    expect(flagged(others).length).toBeLessThanOrEqual(OTHERS_FLAGGED);
  });
});

describe("the comparison of the default ladder", () => {
  it("scores the ladder and the base line on the same items, and the ladder costs less", async () => {
    const { ask, calls } = perfect();
    const [ladder, base] = await compareDefaultLadder({ ask, items: LABELLED_ITEMS, cap: 5, now: () => LABELLED_TIME });
    expect([ladder!.name, base!.name]).toEqual(["ladder", BASE_LINE_RUNG.name]);
    // With a perfect model, the ladder loses only the events that the free rules drop.
    expect(ladder).toMatchObject({ n: LABELLED_ITEMS.length, hits: LABELLED_ITEMS.length - LOST.length });
    expect(base).toMatchObject({ n: LABELLED_ITEMS.length, hits: LABELLED_ITEMS.length });
    expect(ladder!.cost).toBeLessThan(base!.cost / 10);
    expect(calls.filter((call) => call.model === BASE_LINE_RUNG.model)).toHaveLength(LABELLED_ITEMS.length);
  });

  it("has a price for each default model", () => {
    for (const rung of [...DEFAULT_RUNGS, BASE_LINE_RUNG]) expect(DEFAULT_PRICES[rung.model], rung.model).toBeDefined();
  });
});
