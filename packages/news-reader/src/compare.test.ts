import { describe, expect, it } from "vitest";

import { compareReaders, ladderReader, singleModelReader } from "./compare.ts";
import { fakeAsk, item, KINDS, NOW, PRICES } from "./fixtures.ts";
import { createLadder } from "./ladder.ts";
import type { AskRequest } from "./port.ts";
import { memorySpendStore } from "./spend.ts";
import { DEFAULT_RULES } from "./terms.ts";

const LABELLED = [
  { item: item("1", "Tornado hits a farm town", "A tornado tore roofs off."), kind: "met.tornado" },
  { item: item("2", "Flash flooding in a city on a river"), kind: "met.flood.flash" },
  { item: item("3", "A bakery opens a second shop downtown"), kind: null },
  { item: item("4", "Opinion: the town hall needs a new roof"), kind: null },
];
// The fake model answers by the title: three right answers and one wrong keep.
const ANSWERS: readonly (readonly [string, string, number])[] = [
  ["Tornado hits", "met.tornado", 0.9],
  ["Flash flooding", "met.flood.flash", 0.9],
  ["bakery", "other.unknown", 0.05],
  ["Opinion", "met.wind.high", 0.7],
];
const byTitle = (request: AskRequest) => {
  const [, kind, probability] = ANSWERS.find(([word]) => request.user.includes(word))!;
  return { kind, place: "", probability, reason: "test" };
};
const RUNG = { name: "small", model: "model-small", maxTokens: 200 };
const options = () => ({ spend: memorySpendStore(), now: () => NOW });

describe("the comparison", () => {
  it("gives the hit rate, the Wilson interval and the cost of each reader", async () => {
    const ladderAsk = fakeAsk(byTitle);
    const singleAsk = fakeAsk(byTitle);
    const ladder = createLadder({ rules: DEFAULT_RULES, rungs: [{ ...RUNG, enter: {} }], kinds: KINDS, keepAt: 0.5, cap: 10, prices: PRICES }, ladderAsk);
    const scores = await compareReaders(LABELLED, {
      ladder: ladderReader(ladder, options()),
      single: singleModelReader({ ...options(), ask: singleAsk, rung: { ...RUNG, effort: "low" }, kinds: KINDS, keepAt: 0.5, cap: 10, prices: PRICES }),
    });
    expect(scores.map((score) => score.name)).toEqual(["ladder", "single"]);
    const [byLadder, single] = scores;
    expect(single).toMatchObject({ n: 4, hits: 3, rate: 0.75 });
    expect(single!.low).toBeLessThan(0.75);
    expect(single!.high).toBeGreaterThan(0.75);
    expect(singleAsk.calls).toHaveLength(4);
    expect(singleAsk.calls.every((call) => call.effort === "low")).toBe(true);
    // The rules drop the two items with no event, so the ladder calls the model two times and gets each label.
    expect(ladderAsk.calls).toHaveLength(2);
    expect(byLadder).toMatchObject({ n: 4, hits: 4, rate: 1 });
    expect(byLadder!.cost).toBeCloseTo(single!.cost / 2);
  });

  it("counts each item that a model did not read, with its cause, because its kind is no judgment", async () => {
    const broken = fakeAsk(() => {
      throw new Error("no answer");
    });
    const bad = fakeAsk(() => ({ kind: 1 }));
    const reader = (ask: typeof broken, cap: number) => singleModelReader({ ...options(), ask, rung: RUNG, kinds: KINDS, keepAt: 0.5, cap, prices: PRICES });
    const ladder = createLadder({ rules: DEFAULT_RULES, rungs: [{ ...RUNG, enter: {} }], kinds: KINDS, keepAt: 0.5, cap: 10, prices: PRICES }, broken);
    const scores = await compareReaders(LABELLED, { ladder: ladderReader(ladder, options()), failed: reader(broken, 10), bad: reader(bad, 10), capped: reader(bad, 1e-9), read: reader(fakeAsk(byTitle), 10) });
    expect(scores.map(({ name, unread, causes }) => [name, unread, causes])).toEqual([
      ["ladder", 2, { failed: 2 }],
      ["failed", 4, { failed: 4 }],
      ["bad", 4, { "bad-answer": 4 }],
      ["capped", 4, { capped: 4 }],
      ["read", 0, {}],
    ]);
  });

  it("gives a rate of 0 and the full interval for no items", async () => {
    const [score] = await compareReaders([], { none: async () => ({ kind: null, cost: 0 }) });
    expect(score).toMatchObject({ n: 0, hits: 0, rate: 0, low: 0, high: 1, cost: 0 });
  });
});
