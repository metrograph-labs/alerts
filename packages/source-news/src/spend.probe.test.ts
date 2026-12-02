/**
 * The probe of the bug class of AL-296: a spend that the cap does not see. Before AL-296, the spend was in the cursor, so
 * a lost cursor, a failed fetch or a crash dropped it. The probe runs random sequences of fetches with each of these
 * faults and restarts, on the spend store of the runtime (`quotaSpendStore`). Two laws hold after each step:
 *
 * - The total of the store is never less than the cost that the provider can bill: the real cost of each answered call,
 *   and the worst cost of each call that failed or never ended.
 * - The total of the store is never more than the cap.
 */

import fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Cursor, FetchOutcome } from "@mark1russell7/alerts";
import { costOf, worstInputTokens, type Ask, type AskRequest } from "@mark1russell7/alerts-news-reader";
import { memoryQuotaStore, quotaGate, type Reply } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";

import { createNewsFetch } from "./fetch.ts";
import { ANSWERS, fakeLadder, json, NOW, PRICES, WATCH } from "./fixtures.ts";
import { newsSpendQuota, quotaSpendStore } from "./spend.ts";

/** The faults of one fetch. */
type Fault = "none" | "throw" | "abort" | "crash";

/** The usage of an answered call. */
const USAGE = { inputTokens: 100, outputTokens: 20 };

/** This function gives the worst cost of a request, as the ladder counts it. */
const worstOf = (request: AskRequest): number => costOf(PRICES, request.model, { inputTokens: worstInputTokens(request), outputTokens: request.maxTokens }) ?? Number.NaN;

/** This function gives a list of three new hazard articles for the step `step`. */
const listOf = (step: number): Reply =>
  json(
    JSON.stringify({
      articles: ["Flash flooding closes roads", "Wildfire forces evacuations", "Earthquake shakes a region"].map((title, index) => ({
        url: `https://news.example/step-${String(step)}-${String(index)}`,
        title: `${title}, report ${String(step)}`,
        seendate: "20261202T114500Z",
      })),
    }),
  );

describe("the probe of a lost spend (AL-296)", () => {
  it("never counts less than the provider can bill, and never more than the cap, over faults and restarts", async () => {
    const step = fc.record({ fault: fc.constantFrom<Fault>("none", "throw", "abort", "crash"), lose: fc.boolean(), restart: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 8 }), fc.double({ min: 0.001, max: 0.05, noNaN: true }), async (steps, cap) => {
        const records = memoryQuotaStore();
        let time = NOW;
        const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
        const gateOf = () => quotaGate(newsSpendQuota(cap), { key: "news:probe", store: records, now: clock.now });
        let gate = gateOf();
        let cursor: Cursor | undefined;
        let billed = 0;
        for (const [index, { fault, lose, restart }] of steps.entries()) {
          if (restart) gate = gateOf();
          const store = quotaSpendStore(gate);
          const control = new AbortController();
          let reached: () => void = () => undefined;
          const started = new Promise<void>((resolve) => {
            reached = resolve;
          });
          const ask: Ask = async (request) => {
            if (fault === "crash") {
              billed += worstOf(request);
              reached();
              return new Promise<never>(() => undefined);
            }
            if (fault === "throw") {
              billed += worstOf(request);
              throw new Error("the model service is down");
            }
            billed += costOf(PRICES, request.model, USAGE) ?? Number.NaN;
            if (fault === "abort") control.abort(new Error("the limit of the fetch"));
            return { answer: ANSWERS(request), usage: USAGE };
          };
          const fetch = createNewsFetch({ pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport: async () => listOf(index), userAgent: "alerts-probe", ladder: fakeLadder(ask, cap), spend: store });
          const run = fetch({ watch: WATCH, ...(cursor === undefined ? {} : { cursor }) }, control.signal);
          if (fault === "crash") {
            // The process stops during a call, or the cap stops each call first. The next step is a new process.
            await Promise.race([started, run.then(() => undefined)]);
            gate = gateOf();
            cursor = undefined;
          } else {
            const outcome: FetchOutcome | undefined = await run.catch(() => undefined);
            if (outcome?.ok === true && outcome.cursor !== undefined) cursor = outcome.cursor;
          }
          if (lose) cursor = undefined;
          const total = quotaSpendStore(gateOf()).total(time);
          expect(total + 1e-12).toBeGreaterThanOrEqual(billed);
          expect(total).toBeLessThanOrEqual(cap + 1e-12);
        }
      }),
      { numRuns: 60 },
    );
  });
});
