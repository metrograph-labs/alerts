import { hasKind } from "@mark1russell7/alerts";
import { fromEventCode, NWS_KINDS, WEA_EVENT_CODES } from "@mark1russell7/alerts-format-nws";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { createIpawsSource, IPAWS_BASE_URL, IPAWS_CARRIES, IPAWS_DESCRIPTOR, SOURCE_ID } from "./index.ts";

/** The codes of the tables that the record of the feed does not have. */
const NOT_CARRIED = [
  "cbrne.nuclear-plant", "env.air-quality", "fire.weather",
  "geo.avalanche", "geo.debris-flow", "geo.earthquake", "geo.volcano.ashfall", "geo.volcano.ashfall-marine", "geo.volcano.eruption",
  "met.beach-hazards", "met.cold", "met.cold.extreme", "met.cold.wind-chill",
  "met.flood", "met.flood.areal", "met.flood.hydrologic", "met.flood.lakeshore", "met.flood.river",
  "met.fog", "met.fog.freezing", "met.heat", "met.heat.extreme",
  "met.marine.brisk-wind", "met.marine.fog", "met.marine.freezing-spray", "met.marine.freezing-spray.heavy", "met.marine.gale", "met.marine.hazardous-seas",
  "met.marine.hurricane-force-wind", "met.marine.low-water", "met.marine.small-craft", "met.marine.small-craft.rough-bar", "met.marine.small-craft.seas",
  "met.marine.small-craft.wind", "met.marine.special", "met.marine.storm",
  "met.rip-current", "met.severe-weather", "met.surf",
  "met.winter.blizzard", "met.winter.freezing-rain", "met.winter.ice-storm", "met.winter.lake-effect-snow", "met.winter.storm", "met.winter.weather",
];

const clock = { now: () => 0, sleep: async () => {} };

describe("createIpawsSource", () => {
  it("gives the procedures of the source contract, with no check and no locate", () => {
    const source = createIpawsSource({
      pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
      transport: async () => ({ status: 200, statusText: "OK", headers: {}, body: "" }),
      userAgent: "alerts-tests",
    });
    expect(source.describe()).toBe(IPAWS_DESCRIPTOR);
    expect(source.check).toBeUndefined();
    expect(source.locate).toBeUndefined();
    expect(source.map({ observation: { id: "o" as never, source: SOURCE_ID, fetched: 0, contentType: "application/xml", body: "", transport: { latency: 0 } } }).reports).toEqual([]);
  });

  it("describes a national poll source with two origins and no key", () => {
    expect(IPAWS_DESCRIPTOR).toMatchObject({
      id: "ipaws",
      origins: ["nws", "ipaws-authority"],
      transport: "poll",
      interval: 60_000,
      auth: "none",
      uses: ["internet", "dns", "power"],
    });
    expect(IPAWS_DESCRIPTOR.dependsOn).not.toContain("provider:nws-api");
    expect(IPAWS_DESCRIPTOR.maxQuiet).toBeUndefined();
    expect(IPAWS_DESCRIPTOR.canary).toBeUndefined();
  });

  // The gate of the claims. A new row of the tables is a claim or a part of this list, thus a person decides it.
  it("claims each code of its tables that the feed carries, as exact codes, and no other code of the tables", () => {
    const { kinds, exact } = IPAWS_DESCRIPTOR;
    expect(exact).toBe(true);
    expect(kinds.filter((kind) => !NWS_KINDS.includes(kind))).toEqual([]);
    // Each part of the list has a code of the tables, and each message for the phones has its code in the claims.
    expect(IPAWS_CARRIES.filter((part) => !kinds.some((kind) => hasKind([part], kind)))).toEqual([]);
    expect(WEA_EVENT_CODES.filter((code) => !kinds.includes(fromEventCode(code)?.code ?? ""))).toEqual([]);
    expect(NWS_KINDS.filter((kind) => !kinds.includes(kind))).toEqual(NOT_CARRIED);
  });

  it("gives the signal of the caller to the fetch: a fetch behind a parked host sends no request after the abort", async () => {
    // The sleep of the pace ends only at the abort. Thus without the signal the fetch waits for ever.
    const parked = { now: () => 0, sleep: (_ms: number, signal?: AbortSignal) => new Promise<void>((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason as Error), { once: true })) };
    const scheduler = new HostScheduler(parked, 1);
    scheduler.park(new URL(IPAWS_BASE_URL).host, 60_000);
    let sent = 0;
    const source = createIpawsSource({
      pace: { scheduler, now: parked.now },
      transport: async () => {
        sent += 1;
        return { status: 200, statusText: "OK", headers: {}, body: "" };
      },
      userAgent: "alerts-tests",
    });
    const controller = new AbortController();
    const pending = source.fetch({ watch: { places: [] } }, controller.signal);
    controller.abort(new Error("The fetch ended at its limit."));
    await expect(pending).rejects.toThrow("The fetch ended at its limit.");
    expect(sent).toBe(0);
  });
});
