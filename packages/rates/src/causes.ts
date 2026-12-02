/**
 * The cited shares of the deaths of a kind from one cause, for example CO poisoning after a hurricane. A planner
 * multiplies the harm of a kind by the share of a cause. Then it multiplies by the share of that cause that a step averts.
 *
 * - Each read is a count from a cited source: the deaths of the cause in all the deaths that the source counted.
 * - The value of a share is the pooled share of its reads. The interval is the hull of the Wilson interval of the
 *   pooled counts and the share of each read. Thus the interval holds the spread of the sources.
 * - A cause with no cited read is absent. It does not take 0.
 */

import type { CauseRate, CauseRead, CauseShare, RateRead } from "@mark1russell7/alerts";
import { poissonInterval, wilson } from "@mark1russell7/rigor-statistics";

import { LEVEL } from "./rates.ts";

/** The cited counts of each cause, by the prefix of the kind and then by the id of the cause. */
export const CAUSE_READS: Readonly<Record<string, Readonly<Record<string, readonly CauseRead[]>>>> = {
  // Each death of these floods has a cause in its report, and no report names CO poisoning. A short count can miss a CO death after the flood.
  "met.flood": {
    "co-poisoning": [
      {
        deaths: 0,
        of: 43,
        source: "Donnell HD, Hamm R. Flood-Related Mortality -- Missouri, 1993. MMWR, 1993",
        url: "https://www.cdc.gov/mmwr/preview/mmwrhtml/00022339.htm",
      },
      {
        deaths: 0,
        of: 30,
        source: "CDC. Flood-Related Mortality -- Georgia, July 4-14, 1994. MMWR, 1994",
        url: "https://www.cdc.gov/mmwr/preview/mmwrhtml/00032058.htm",
      },
      {
        deaths: 0,
        of: 31,
        source: "CDC. Storm-Related Mortality -- Central Texas, October 17-31, 1998. MMWR 49(7), 2000",
        url: "https://www.cdc.gov/mmwr/preview/mmwrhtml/mm4907a1.htm",
      },
    ],
  },
  "met.winter": {
    "co-poisoning": [
      {
        deaths: 19,
        of: 246,
        source: "Texas Department of State Health Services. February 2021 Winter Storm-Related Deaths, Texas. December 31, 2021",
        url: "https://www.dshs.texas.gov/sites/default/files/news/updates/SMOC_FebWinterStorm_MortalitySurvReport_12-30-21.pdf",
      },
    ],
  },
  "met.tropical": {
    "co-poisoning": [
      {
        deaths: 9,
        of: 117,
        source: "CDC. Deaths Associated with Hurricane Sandy, October-November 2012. MMWR 62(20), 2013",
        url: "https://www.cdc.gov/mmwr/preview/mmwrhtml/mm6220a1.htm",
      },
      {
        deaths: 16,
        of: 129,
        source: "CDC. Deaths Related to Hurricane Irma, Florida, Georgia, and North Carolina, 2017. MMWR 67(30), 2018",
        url: "https://www.cdc.gov/mmwr/volumes/67/wr/mm6730a5.htm",
      },
    ],
  },
};

/**
 * The cited national counts of each cause, by the id of the cause. A planner uses the rate as a bound. No step of one
 * person averts more deaths of a cause than this rate.
 */
export const RATE_READS: Readonly<Record<string, RateRead>> = {
  // Unintentional, non-fire-related CO poisoning: ICD-10 X47 with T58, US residents, 1999 to 2004 (400 in 1999 to 473 in 2003).
  "co-poisoning": {
    deaths: 2631,
    years: 6,
    fewest: 400,
    most: 473,
    perMillion: 1.5,
    source: "King M, Bailey C. Carbon Monoxide-Related Deaths -- United States, 1999-2004. MMWR 56(50), 2007",
    url: "https://www.cdc.gov/mmwr/preview/mmwrhtml/mm5650a1.htm",
  },
};

/**
 * This function gives the national deaths of one person in one year from a read. The value is the rate of the source.
 * The interval scales the value by the hull of the exact Poisson interval of the count and the range of the years.
 *
 * @throws RangeError when the read has a count that is not valid
 */
export function causeRateOf(read: RateRead): CauseRate {
  const valid = [read.deaths, read.years, read.fewest, read.most].every((count) => Number.isInteger(count) && count >= 0);
  if (!valid || read.years < 1 || read.deaths < 1 || read.perMillion <= 0 || read.fewest > read.most || read.fewest * read.years > read.deaths || read.deaths > read.most * read.years) {
    throw new RangeError(`The rate read of ${read.source} has a count that is not valid.`);
  }
  const value = read.perMillion / 1_000_000;
  const exact = poissonInterval(read.deaths, read.deaths, LEVEL);
  const mean = read.deaths / read.years;
  const low = Math.min(exact.low, read.fewest / mean, 1);
  const high = Math.max(exact.high, read.most / mean, 1);
  return { rate: { value, low: value * low, high: value * high }, read };
}

/** This function gives the national rate of each cause in the table, in the order of the ids. */
export function causeRatesOf(table: Readonly<Record<string, RateRead>>): Record<string, CauseRate> {
  return Object.fromEntries(
    Object.keys(table)
      .sort()
      .map((cause) => [cause, causeRateOf(table[cause] as RateRead)] as const),
  );
}

/**
 * This function gives the share of a cause from its reads.
 *
 * @throws RangeError when the list has no read, or when a read has a count that is not valid
 */
export function causeShareOf(reads: readonly CauseRead[]): CauseShare {
  if (reads.length === 0) throw new RangeError("A cause share has one read or more.");
  for (const read of reads) {
    if (!Number.isInteger(read.deaths) || !Number.isInteger(read.of) || read.deaths < 0 || read.of < 1 || read.deaths > read.of) {
      throw new RangeError(`The read of ${read.source} has a count that is not valid: ${read.deaths} of ${read.of}.`);
    }
  }
  const deaths = reads.reduce((sum, read) => sum + read.deaths, 0);
  const of = reads.reduce((sum, read) => sum + read.of, 0);
  const value = deaths / of;
  const pooled = wilson(deaths, of);
  const shares = reads.map((read) => read.deaths / read.of);
  return { share: { value, low: Math.min(pooled.low, value, ...shares), high: Math.max(pooled.high, value, ...shares) }, reads };
}

/** This function gives the cause shares of each prefix of a kind in the table. */
export function causeSharesOf(table: typeof CAUSE_READS): Map<string, Record<string, CauseShare>> {
  const kinds = new Map<string, Record<string, CauseShare>>();
  for (const [kind, causes] of Object.entries(table)) {
    const shares = Object.fromEntries(Object.entries(causes).map(([cause, reads]) => [cause, causeShareOf(reads)] as const));
    if (Object.keys(shares).length > 0) kinds.set(kind, shares);
  }
  return kinds;
}
