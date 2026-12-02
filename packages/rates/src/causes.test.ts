import { readFileSync } from "node:fs";
import { causeRateSchema, causeShareSchema, type CauseRead, type RateRead } from "@mark1russell7/alerts";
import { poissonInterval, wilson } from "@mark1russell7/rigor-statistics";
import { describe, expect, it } from "vitest";

import { CAUSE_READS, causeRateOf, causeRatesOf, causeShareOf, causeSharesOf, RATE_READS } from "./causes.ts";
import { priorsOf } from "./priors.ts";
import type { RatesFile } from "./rates.ts";

const read = (deaths: number, of: number): CauseRead => ({ deaths, of, source: `A source of ${deaths} in ${of}`, url: "https://example.org/source" });

describe("the share of a cause", () => {
  it("is the pooled share of the reads, with the hull of the Wilson interval and the share of each read", () => {
    const share = causeShareOf([read(9, 117), read(16, 129)]);
    const pooled = wilson(25, 246);
    expect(share.share.value).toBe(25 / 246);
    expect(share.share.low).toBe(Math.min(pooled.low, 9 / 117));
    expect(share.share.high).toBe(Math.max(pooled.high, 16 / 129));
  });

  it("holds the share of each read in its interval", () => {
    const share = causeShareOf([read(1, 100), read(40, 50)]);
    expect(share.share.low).toBeLessThanOrEqual(0.01);
    expect(share.share.high).toBeGreaterThanOrEqual(0.8);
  });

  it("gives a wide interval to a count of 0, not a point at 0", () => {
    const share = causeShareOf([read(0, 20)]);
    expect(share.share.value).toBe(0);
    expect(share.share.high).toBeGreaterThan(0.1);
  });

  it("refuses no read and a read with a count that is not valid", () => {
    expect(() => causeShareOf([])).toThrow(RangeError);
    expect(() => causeShareOf([read(5, 4)])).toThrow(/not valid/);
    expect(() => causeShareOf([read(1, 0)])).toThrow(/not valid/);
    expect(() => causeShareOf([read(1.5, 10)])).toThrow(/not valid/);
  });
});

describe("the cited table", () => {
  const shares = causeSharesOf(CAUSE_READS);

  it("gives a share that passes the schema of the core for each cause", () => {
    for (const causes of shares.values()) {
      for (const share of Object.values(causes)) expect(causeShareSchema.parse(share)).toEqual(share);
    }
  });

  it("gives the CO poisoning of tropical cyclones from the two CDC counts", () => {
    const co = shares.get("met.tropical")?.["co-poisoning"];
    expect(co?.reads.map((r) => [r.deaths, r.of])).toEqual([
      [9, 117],
      [16, 129],
    ]);
    expect(co?.share.value).toBeCloseTo(0.1016, 4);
  });

  it("gives the CO poisoning of winter storms from the count of the Texas storm of 2021", () => {
    const co = shares.get("met.winter")?.["co-poisoning"];
    expect(co?.reads.map((r) => [r.deaths, r.of])).toEqual([[19, 246]]);
    expect(co?.share.value).toBeCloseTo(0.0772, 4);
    expect(co?.share.low).toBeGreaterThan(0.04);
    expect(co?.share.high).toBeLessThan(0.12);
  });

  it("gives the CO poisoning of floods as 0 of the 104 deaths of three counted floods, with an upper bound", () => {
    const co = shares.get("met.flood")?.["co-poisoning"];
    expect(co?.reads.map((r) => [r.deaths, r.of])).toEqual([[0, 43], [0, 30], [0, 31]]);
    expect(co?.share.value).toBe(0);
    expect(co?.share.low).toBe(0);
    expect(co?.share.high).toBeCloseTo(0.0356, 4);
  });

  it("goes into the priors of the kind", () => {
    const rates = JSON.parse(readFileSync(new URL("../data/rates.json", import.meta.url), "utf8")) as RatesFile;
    expect(priorsOf(rates).kinds["met.tropical"]?.causes).toEqual(shares.get("met.tropical"));
    expect(priorsOf(rates).kinds["met.winter"]?.causes).toEqual(shares.get("met.winter"));
    expect(priorsOf(rates).kinds["met.flood"]?.causes).toEqual(shares.get("met.flood"));
  });
});

describe("the national rate of a cause", () => {
  const rateRead = (deaths: number, years: number, fewest: number, most: number, perMillion: number): RateRead => ({
    deaths,
    years,
    fewest,
    most,
    perMillion,
    source: `A source of ${deaths} deaths in ${years} years`,
    url: "https://example.org/source",
  });

  it("gives the rate of the source, scaled by the hull of the Poisson interval of the count and the range of the years", () => {
    const rate = causeRateOf(rateRead(600, 6, 80, 130, 2));
    const exact = poissonInterval(600, 600, 0.95);
    expect(rate.rate.value).toBe(2e-6);
    expect(rate.rate.low).toBeCloseTo(2e-6 * Math.min(exact.low, 0.8), 18);
    expect(rate.rate.high).toBeCloseTo(2e-6 * Math.max(exact.high, 1.3), 18);
  });

  it("holds the rate in its interval, also for a count with no spread over the years", () => {
    for (const read of [rateRead(600, 6, 100, 100, 2), rateRead(5, 1, 5, 5, 0.1)]) {
      const { rate } = causeRateOf(read);
      expect(rate.low).toBeLessThan(rate.value);
      expect(rate.value).toBeLessThan(rate.high);
    }
  });

  it("refuses a read with a count that is not valid", () => {
    expect(() => causeRateOf(rateRead(0, 6, 0, 0, 1))).toThrow(RangeError);
    expect(() => causeRateOf(rateRead(600, 0, 100, 100, 2))).toThrow(RangeError);
    expect(() => causeRateOf(rateRead(600, 6, 120, 110, 2))).toThrow(RangeError);
    expect(() => causeRateOf(rateRead(600, 6, 110, 120, 2))).toThrow(RangeError);
    expect(() => causeRateOf(rateRead(600, 6, 90, 120, 0))).toThrow(RangeError);
    expect(() => causeRateOf(rateRead(600.5, 6, 90, 120, 2))).toThrow(RangeError);
  });

  it("gives the CO poisoning of the CDC count of 1999 to 2004: 1.5 per million persons in one year", () => {
    const rates = causeRatesOf(RATE_READS);
    expect(Object.keys(rates)).toEqual(["co-poisoning"]);
    const co = rates["co-poisoning"];
    expect(co?.rate.value).toBe(1.5e-6);
    expect(co?.read).toMatchObject({ deaths: 2631, years: 6, fewest: 400, most: 473 });
    for (const rate of Object.values(rates)) expect(causeRateSchema.parse(rate)).toEqual(rate);
  });

  it("goes into the priors", () => {
    const rates = JSON.parse(readFileSync(new URL("../data/rates.json", import.meta.url), "utf8")) as RatesFile;
    expect(priorsOf(rates).causeRates).toEqual(causeRatesOf(RATE_READS));
  });
});
