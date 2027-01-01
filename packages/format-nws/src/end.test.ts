import { hasKind } from "@mark1russell7/alerts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { defaultEnd, kindSpan } from "./end.ts";
import { NWS_CODES, PHENOMENA, SAME_CODES } from "./kinds.ts";
import { eventSpan, parseVtec, type Vtec } from "./vtec.ts";

const SENT = Date.parse("2026-11-15T12:00:00Z");
const DAY = 86_400_000;
const vtec = (...texts: readonly string[]): Vtec[] => texts.map((text) => parseVtec(text)!);

describe("kindSpan", () => {
  it("gives the span of the phenomenon of a kind, also for a kind below it", () => {
    expect(kindSpan("met.tornado")).toBe(7 * DAY);
    expect(kindSpan("met.tornado.emergency")).toBe(7 * DAY);
    expect(kindSpan("met.winter.blizzard")).toBe(45 * DAY);
  });

  it("gives the longest span for a kind above the phenomena, and the longest time of all for a kind with no phenomenon", () => {
    expect(kindSpan("met")).toBe(eventSpan("FL"));
    expect(kindSpan("met.unknown-weather")).toBe(eventSpan("FL"));
    expect(kindSpan("security.child-abduction")).toBe(eventSpan());
    expect(kindSpan("")).toBe(eventSpan());
  });

  it("is not less than the span of each phenomenon of the kind", () => {
    const kinds = [...Object.values(PHENOMENA), ...Object.values(SAME_CODES), ...Object.values(NWS_CODES)].map((hazard) => hazard.code);
    for (const kind of kinds) {
      for (const [phenomenon, hazard] of Object.entries(PHENOMENA)) if (hasKind([kind], hazard.code)) expect(kindSpan(kind)).toBeGreaterThanOrEqual(eventSpan(phenomenon));
    }
  });
});

describe("defaultEnd", () => {
  it("takes the end of the event when it is after the sent time", () => {
    const ends = SENT + DAY;
    expect(defaultEnd({ kind: "met.tornado", sent: SENT, ends, vtec: [] })).toEqual({ expires: ends, basis: "event" });
    expect(defaultEnd({ kind: "met.tornado", sent: SENT, vtec: vtec("/O.NEW.KICT.TO.W.0001.261115T1200Z-261115T1300Z/", "/O.NEW.KICT.SV.W.0001.261115T1200Z-261115T1400Z/") })).toEqual({
      expires: SENT + 2 * 3_600_000,
      basis: "event",
    });
  });

  it("uses the longest time of the phenomena when a VTEC string has no end, or its end is over", () => {
    const open = vtec("/O.NEW.KICT.TO.W.0001.261115T1200Z-261115T1300Z/", "/O.CON.KICT.FL.W.0005.000000T0000Z-000000T0000Z/");
    expect(defaultEnd({ kind: "met.tornado", sent: SENT, vtec: open })).toEqual({ expires: SENT + eventSpan("FL"), basis: "kind" });
    expect(defaultEnd({ kind: "met.tornado", sent: SENT, vtec: vtec("/O.CON.KICT.TO.W.0001.000000T0000Z-261115T1100Z/") })).toEqual({ expires: SENT + eventSpan("TO"), basis: "kind" });
  });

  it("is a finite time after the sent time for each kind, onset and end", () => {
    const times = fc.option(fc.integer({ min: SENT - 200 * DAY, max: SENT + 200 * DAY }), { nil: undefined });
    fc.assert(
      fc.property(fc.constantFrom("met.tornado", "met.flood", "geo.tsunami", "other"), times, times, (kind, onset, ends) => {
        const { expires } = defaultEnd({ kind, sent: SENT, onset, ends, vtec: [] });
        expect(Number.isFinite(expires) && expires > SENT).toBe(true);
      }),
    );
  });
});
