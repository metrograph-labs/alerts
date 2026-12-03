import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { NOW, PRICES } from "./fixtures.ts";
import { charge, checkCap, costOf, emptyLedger, ledgerAt, memorySpendStore, monthOf, worstInputTokens } from "./spend.ts";

describe("the spend ledger", () => {
  it("gives the calendar month in UTC", () => {
    expect(monthOf(Date.UTC(2026, 0, 31, 23, 59))).toBe("2026-01");
    expect(monthOf(Date.UTC(2026, 1, 1, 0, 0))).toBe("2026-02");
  });

  it("starts again at 0 in a new month", () => {
    const ledger = charge(emptyLedger(NOW), 3, NOW);
    expect(ledgerAt(ledger, NOW)).toEqual({ month: "2026-12", spent: 3 });
    expect(ledgerAt(ledger, Date.UTC(2027, 0, 1))).toEqual({ month: "2027-01", spent: 0 });
  });

  it("gives the cost from the prices, and no cost for a model with no price", () => {
    expect(costOf(PRICES, "model-small", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(6);
    expect(costOf(PRICES, "model-none", { inputTokens: 1, outputTokens: 1 })).toBeUndefined();
    expect(checkCap(emptyLedger(NOW), 100, PRICES, "model-none", { inputTokens: 1, outputTokens: 1 }).allowed).toBe(false);
  });

  it("counts each UTF-8 byte of a request as a token in the worst case", () => {
    const ascii = worstInputTokens({ system: "ab", user: "c", schema: {} });
    const wide = worstInputTokens({ system: "ab", user: "\u6c34", schema: {} });
    expect(wide - ascii).toBe(2);
  });

  it("never passes the cap when each charge is at or below its checked worst cost", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 5, noNaN: true }),
        fc.array(fc.record({ input: fc.nat(200_000), output: fc.nat(50_000), share: fc.double({ min: 0, max: 1, noNaN: true }), model: fc.constantFrom("model-small", "model-mid", "model-big") }), { maxLength: 40 }),
        (cap, calls) => {
          let ledger = emptyLedger(NOW);
          for (const call of calls) {
            const check = checkCap(ledger, cap, PRICES, call.model, { inputTokens: call.input, outputTokens: call.output });
            if (!check.allowed) continue;
            ledger = charge(ledger, check.worst * call.share, NOW);
            expect(ledger.spent).toBeLessThanOrEqual(cap + 1e-12);
          }
        },
      ),
    );
  });
});

describe("the spend store in memory", () => {
  it("counts a hold at once, and a settle changes it to the real cost", () => {
    const store = memorySpendStore();
    const hold = store.hold(0.5, NOW);
    expect(hold).toBeDefined();
    expect(store.total(NOW)).toBe(0.5);
    store.settle(hold!, 0.125);
    expect(store.total(NOW)).toBe(0.125);
    // A second settle of the same hold changes nothing.
    store.settle(hold!, 0);
    expect(store.total(NOW)).toBe(0.125);
  });

  it("keeps the worst cost of a hold with no settle", () => {
    const store = memorySpendStore();
    store.hold(0.25, NOW);
    expect(store.total(NOW)).toBe(0.25);
  });

  it("refuses a cost that is not a number of 0 or more", () => {
    const store = memorySpendStore();
    expect(store.hold(-1, NOW)).toBeUndefined();
    expect(store.hold(Number.NaN, NOW)).toBeUndefined();
    expect(store.total(NOW)).toBe(0);
  });

  it("keeps the months apart in UTC, also for a settle in the next month", () => {
    const store = memorySpendStore();
    // 02:00 UTC on 1 December is still 30 November in the Eastern time zone. The month of the store is the UTC month.
    const early = Date.UTC(2026, 11, 1, 2, 0, 0);
    const late = Date.UTC(2026, 10, 30, 23, 30, 0);
    const november = store.hold(0.5, late);
    store.hold(0.25, early);
    expect(store.total(late)).toBe(0.5);
    expect(store.total(early)).toBe(0.25);
    store.settle(november!, 0.375);
    expect(store.total(late)).toBe(0.375);
    expect(store.total(early)).toBe(0.25);
  });
});
