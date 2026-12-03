import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { fakeAsk, item, KINDS, NOW, PRICES } from "./fixtures.ts";
import { checkLadder, createLadder, type LadderConfig, type Rung } from "./ladder.ts";
import type { AskRequest } from "./port.ts";
import { DEFAULT_RUNGS } from "./rungs.ts";
import { memorySpendStore, type SpendStore } from "./spend.ts";
import { DEFAULT_RULES } from "./terms.ts";

const UNSURE = { low: 0.3, high: 0.8 };
const RUNGS: readonly Rung[] = [
  { name: "small", model: "model-small", effort: "low", maxTokens: 200, enter: {} },
  { name: "mid", model: "model-mid", effort: "medium", maxTokens: 200, enter: { unsure: UNSURE, disagree: true } },
  { name: "big", model: "model-big", effort: "high", maxTokens: 200, enter: { unsure: UNSURE, disagree: true, changesLevel: true } },
];
const config = (cap = 100): LadderConfig => ({ rules: DEFAULT_RULES, rungs: RUNGS, kinds: KINDS, keepAt: 0.5, cap, prices: PRICES });
const FLOOD = item("f", "Flash flooding in a city on a river", "Roads closed after heavy rain.");
const answer = (kind: string, probability: number) => ({ kind, place: "a city on a river", probability, reason: "test" });
type Table = Record<string, { kind: string; probability: number }>;
const byModel = (table: Table) => (request: AskRequest) => {
  const entry = table[request.model];
  return entry === undefined ? null : answer(entry.kind, entry.probability);
};
/** This function gives the state of a read with a new empty spend store. */
const fresh = () => ({ now: NOW, spend: memorySpendStore() });
const models = (calls: readonly AskRequest[]) => calls.map((call) => call.model);

describe("the ladder", () => {
  it("has a valid default configuration", () => {
    const prices = Object.fromEntries(DEFAULT_RUNGS.map((rung) => [rung.model, { inputPerMillion: 1, outputPerMillion: 1 }]));
    expect(checkLadder({ rules: DEFAULT_RULES, rungs: DEFAULT_RUNGS, kinds: KINDS, keepAt: 0.5, cap: 10, prices })).toEqual([]);
  });

  it("finds the problems of a configuration", () => {
    const top = RUNGS[2]!;
    const first: Rung = { ...top, model: "model-none", maxTokens: 0, enter: { changesLevel: true, unsure: { low: 0.9, high: 0.1 } } };
    const bad: LadderConfig = { ...config(-1), kinds: ["met.made-up"], keepAt: 2, rungs: [first, top] };
    const codes = new Set(checkLadder(bad).map((problem) => problem.code));
    expect([...codes].sort()).toEqual(["band", "cap", "keep-at", "kind", "level-rule", "max-tokens", "price", "rung-name", "term-kind"]);
  });

  it("stops at the first rung when it is sure", async () => {
    const ask = fakeAsk(byModel({ "model-small": { kind: "met.flood.flash", probability: 0.95 } }));
    const state = fresh();
    const result = await createLadder(config(), ask).read(FLOOD, state);
    expect(models(ask.calls)).toEqual(["model-small"]);
    expect(ask.calls[0]?.effort).toBe("low");
    expect(result).toMatchObject({ outcome: "keep", capped: false, reading: { kind: "met.flood.flash", decider: "small", place: "a city on a river" } });
    expect(state.spend.total(NOW)).toBeCloseTo(result.cost);
  });

  it("climbs on an unsure reading, and the top rung needs a level change", async () => {
    const table: Table = {
      "model-small": { kind: "met.flood.flash", probability: 0.5 },
      "model-mid": { kind: "met.flood.flash", probability: 0.6 },
      "model-big": { kind: "met.flood.flash", probability: 0.97 },
    };
    const noLevel = fakeAsk(byModel(table));
    await createLadder(config(), noLevel).read(FLOOD, fresh());
    expect(models(noLevel.calls)).toEqual(["model-small", "model-mid"]);
    const level = fakeAsk(byModel(table));
    const result = await createLadder(config(), level, () => true).read(FLOOD, fresh());
    expect(models(level.calls)).toEqual(["model-small", "model-mid", "model-big"]);
    expect(result.reading?.decider).toBe("big");
    expect(level.calls[1]?.user).toContain("(small) gave the kind met.flood.flash");
  });

  it("climbs when a model disagrees with the reading before it", async () => {
    const ask = fakeAsk(byModel({ "model-small": { kind: "met.flood", probability: 0.9 }, "model-mid": { kind: "met.flood", probability: 0.9 } }));
    await createLadder(config(), ask).read(FLOOD, fresh());
    expect(models(ask.calls)).toEqual(["model-small", "model-mid"]);
  });

  it("gives the best reading so far and marks it capped when the cap stops a rung", async () => {
    const ask = fakeAsk(byModel({ "model-small": { kind: "met.flood.flash", probability: 0.5 } }));
    // The worst cost of a small call is below 0.01, and the worst cost of a mid call is above 0.01.
    const result = await createLadder(config(0.01), ask).read(FLOOD, fresh());
    expect(models(ask.calls)).toEqual(["model-small"]);
    expect(result).toMatchObject({ capped: true, reading: { decider: "small" } });
    expect(result.steps.map((step) => step.status)).toEqual(["read", "capped"]);
  });

  it("records a bad answer and a failed call without a throw", async () => {
    const first = await createLadder(config(), fakeAsk(() => ({ kind: 3 }))).read(FLOOD, fresh());
    expect(first).toMatchObject({ steps: [{ status: "bad-answer" }], reading: { decider: "rules" } });
    const failing = async () => Promise.reject(new Error("down"));
    const state = fresh();
    const second = await createLadder(config(), failing).read(FLOOD, state);
    expect(second.steps[0]).toMatchObject({ status: "failed", error: "down" });
    expect(state.spend.total(NOW)).toBeGreaterThan(0);
  });

  it("makes no model call for a dropped item", async () => {
    const titles = fc.constantFrom("A bakery opens a second shop downtown", "Local team wins the cup", "New library hours");
    const noise = fc.string({ maxLength: 40 }).map((text) => text.replace(/[\p{L}\p{N}]/gu, " "));
    await fc.assert(
      fc.asyncProperty(titles, noise, async (title, text) => {
        const ask = fakeAsk(() => answer("met.flood", 0.9));
        const state = fresh();
        const result = await createLadder(config(), ask).read(item("x", title, text), state);
        expect(result).toMatchObject({ outcome: "drop", steps: [] });
        expect(ask.calls).toEqual([]);
        expect(state.spend.total(NOW)).toBe(0);
      }),
    );
  });

  it("never calls a higher rung when a lower rung is sure, and never passes the cap", async () => {
    const reading = fc.record({
      kind: fc.constantFrom("met.flood.flash", "met.flood", "met.tornado"),
      probability: fc.double({ min: 0, max: 1, noNaN: true }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(reading, { minLength: 3, maxLength: 3 }), fc.boolean(), fc.double({ min: 0, max: 0.05, noNaN: true }), async (answers, level, cap) => {
        let index = 0;
        const ask = fakeAsk(() => {
          const next = answers[index++]!;
          return answer(next.kind, next.probability);
        });
        const state = fresh();
        const result = await createLadder(config(cap), ask, () => level).read(FLOOD, state);
        expect(state.spend.total(NOW)).toBeLessThanOrEqual(cap);
        const reads = result.steps.flatMap((step) => (step.status === "read" ? [step.reading] : []));
        const kinds = [result.rules.kind, ...reads.map((read) => read.kind)];
        reads.forEach((read, at) => {
          const sure = (read.probability < UNSURE.low || read.probability > UNSURE.high) && kinds[at] === read.kind;
          if (sure) expect(result.steps).toHaveLength(at + 1);
        });
      }),
    );
  });
});

describe("the ladder with a spend store (AL-296)", () => {
  const sure = byModel({ "model-small": { kind: "met.flood.flash", probability: 0.95 } });

  it("holds the worst cost before the call, and settles the real cost after it", async () => {
    const store = memorySpendStore();
    let during = 0;
    const ask = fakeAsk((request) => {
      during = store.total(NOW);
      return sure(request);
    });
    const result = await createLadder(config(), ask).read(FLOOD, { now: NOW, spend: store });
    const step = result.steps[0];
    if (step?.status !== "read") throw new Error("the rung did not read");
    // During the call, the store has the worst cost. After the call, it has the real cost.
    expect(during).toBeGreaterThan(step.cost);
    expect(store.total(NOW)).toBeCloseTo(step.cost, 12);
  });

  it("reads the cap from the store", async () => {
    // The store has the spend of the month, also after a lost cursor.
    const store = memorySpendStore();
    store.hold(0.9999, NOW);
    const ask = fakeAsk(sure);
    const result = await createLadder(config(1), ask).read(FLOOD, { now: NOW, spend: store });
    expect(ask.calls).toEqual([]);
    expect(result).toMatchObject({ capped: true, steps: [{ status: "capped" }] });
  });

  it("keeps the worst cost of a failed call in the store", async () => {
    const store = memorySpendStore();
    const failing = async () => Promise.reject(new Error("down"));
    const result = await createLadder(config(), failing).read(FLOOD, { now: NOW, spend: store });
    expect(result.steps[0]).toMatchObject({ status: "failed" });
    expect(store.total(NOW)).toBe(result.steps[0]!.cost);
    expect(store.total(NOW)).toBeGreaterThan(0);
  });

  it("makes no model call with no store (AL-301)", async () => {
    const ask = fakeAsk(sure);
    const result = await createLadder(config(), ask).read(FLOOD, { now: NOW });
    expect(ask.calls).toEqual([]);
    expect(result).toMatchObject({ capped: true, steps: [{ status: "capped" }], reading: { decider: "rules" } });
  });

  it("makes no call when the store refuses the hold or fails", async () => {
    const refusing: SpendStore = { hold: () => undefined, settle: () => undefined, total: () => 0 };
    const broken: SpendStore = {
      hold: () => {
        throw new Error("disk full");
      },
      settle: () => undefined,
      total: () => {
        throw new Error("disk full");
      },
    };
    for (const spend of [refusing, broken]) {
      const ask = fakeAsk(sure);
      const result = await createLadder(config(), ask).read(FLOOD, { now: NOW, spend });
      expect(ask.calls).toEqual([]);
      expect(result).toMatchObject({ capped: true, reading: { decider: "rules" } });
    }
  });

  it("keeps the worst cost when the settle fails", async () => {
    const inner = memorySpendStore();
    const store: SpendStore = {
      hold: (cost, at) => inner.hold(cost, at),
      settle: () => {
        throw new Error("disk full");
      },
      total: (at) => inner.total(at),
    };
    const result = await createLadder(config(), fakeAsk(sure)).read(FLOOD, { now: NOW, spend: store });
    const step = result.steps[0];
    if (step?.status !== "read") throw new Error("the rung did not read");
    expect(store.total(NOW)).toBeGreaterThan(step.cost);
  });
});
