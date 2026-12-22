/**
 * The durable spend of the news reader (AL-296), on a quota gate of `polite-crawler/api`. The runtime keeps the records
 * of its gates in its file of quotas. Thus the spend of the month stays after a lost cursor, a failed fetch, a crash
 * and a restart. The Twilio cap of the spend uses the same gates and the same file.
 *
 * The gate counts whole units: millionths of the currency of the cap. A cost goes up to the next unit, so the count is
 * not less than the cost at any time. The window of the gate is the calendar month in UTC, the month of `monthOf` of the reader.
 *
 * The count of the gate is also a use read of `@mark1russell7/stack-spend` (source `count`), as for the other caps of the runtime.
 */

import type { SpendStore } from "@mark1russell7/alerts-news-reader";
import { isQuotaError, type Quota, type QuotaGate } from "polite-crawler/api";

/** The count of units of the gate in one unit of the currency of the cap. */
export const SPEND_UNITS = 1_000_000;

/** The name of the quota of the spend of the news reader in the store of the quotas. */
export const NEWS_SPEND_QUOTA = "news-reader spend";

/** The key of the quota of the spend of the news reader in the store of the quotas. */
export const NEWS_SPEND_KEY = "news:spend";

/** This function gives the units of a cost in the currency of the cap, rounded up. */
export function newsSpendUnits(cost: number): number {
  return Math.ceil(Math.round(cost * SPEND_UNITS * 1000) / 1000);
}

/**
 * This function gives the quota of the spend of the news reader for a monthly cap, in the currency of the cap. The window
 * is the calendar month in UTC.
 *
 * @throws RangeError when the cap is not above 0 or not finite.
 */
export function newsSpendQuota(cap: number): Quota {
  if (!(Number.isFinite(cap) && cap > 0)) throw new RangeError("The monthly cap of the news reader is not a finite number above 0.");
  return { name: NEWS_SPEND_QUOTA, limit: Math.floor(Math.round(cap * SPEND_UNITS * 1000) / 1000), window: { kind: "calendar", unit: "month", timeZone: "UTC" } };
}

/**
 * This function makes the spend store of the news reader on a quota gate. The gate keeps the count of the month.
 *
 * - `hold` takes the units of the worst cost before the call. A refusal of the gate, a cost over the quota and a fault of
 *   the store each give no hold. Then the call does not start.
 * - `settle` gives back the units over the real cost. A real cost over the worst cost takes the extra units. When the
 *   gate refuses them, the store notes a full window, so the gate refuses each hold until the window ends.
 * - `total` gives the count of the window of the time `at`. The gate reads its own clock, so `at` must be the time of that clock.
 *
 * A fault of a settle keeps the worst cost. Thus the cap can stop a call too early, but not too late.
 */
export function quotaSpendStore(gate: QuotaGate): SpendStore {
  return {
    hold(cost) {
      if (!(Number.isFinite(cost) && cost >= 0)) return undefined;
      try {
        // A state with no time gives a hold that cannot settle, so its worst cost stays.
        return { cost, key: gate.take(newsSpendUnits(cost)).at ?? Number.NaN };
      } catch {
        return undefined;
      }
    },
    settle(hold, actual) {
      if (!(Number.isFinite(actual) && actual >= 0)) return;
      const held = newsSpendUnits(hold.cost);
      const real = newsSpendUnits(actual);
      if (real < held) {
        if (!Number.isNaN(hold.key)) gate.giveBack?.(held - real, hold.key);
        return;
      }
      if (real === held) return;
      try {
        gate.take(real - held);
      } catch (error) {
        if (!isQuotaError(error)) throw error;
        // The real spend passed the cap. A reading with no unit left makes the window full.
        gate.note({ remaining: 0 });
      }
    },
    total() {
      return gate.state().used / SPEND_UNITS;
    },
  };
}
