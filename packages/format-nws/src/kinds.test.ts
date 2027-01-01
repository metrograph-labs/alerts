import { categoryOf, knownKind, LIFE_SAFETY_KINDS, hasKind, UNKNOWN_KIND, unknownKinds } from "@mark1russell7/alerts";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  fromEventName,
  fromNwsCode,
  fromPhenomenon,
  fromSameCode,
  hasVtec,
  isTestEvent,
  kindOfEvent,
  MARINE_PHENOMENA,
  NAME_ALIASES,
  NWS_ALERT_KINDS,
  NWS_CODES,
  NWS_KINDS,
  NWS_NOT_SENT,
  PHENOMENA,
  resolveKind,
  SAME_CODES,
  SAME_KINDS,
  sameEventCode,
  SIGNIFICANCE,
  VTEC_KINDS,
} from "./kinds.ts";
import { parseVtec, type Vtec } from "./vtec.ts";

/** Each code with a row of its own, in one of the two systems. */
const CODE_ROWS = { ...SAME_CODES, ...NWS_CODES };

describe("the kind tables", () => {
  it("start each code with a category of the system", () => {
    for (const hazard of [...Object.values(PHENOMENA), ...Object.values(CODE_ROWS)]) {
      expect(categoryOf(hazard.code), hazard.code).not.toBe("other");
      expect(hazard.code).toMatch(/^[a-z]+(\.[a-z0-9-]+)+$/);
    }
  });

  // The gate of the taxonomy: a code with a typo does not match the life-safety class.
  const tableCodes = [...Object.values(PHENOMENA), ...Object.values(CODE_ROWS), ...Object.values(NAME_ALIASES)].map((hazard) => hazard.code);

  it("give only codes of the taxonomy of the core", () => {
    expect(unknownKinds(tableCodes)).toEqual([]);
    expect(knownKind(UNKNOWN_KIND)).toBe(true);
  });

  it("give a code of the taxonomy for each input, also for an input that no table knows", () => {
    const codes = [...Object.keys(CODE_ROWS), ...Object.keys(PHENOMENA).flatMap((phenomenon) => Object.keys(SIGNIFICANCE).map((letter) => phenomenon + letter))];
    const names = [...Object.keys(NAME_ALIASES), ...Object.values(CODE_ROWS).map((event) => event.label)];
    const text = (known: readonly string[]): fc.Arbitrary<string> => fc.oneof(fc.constantFrom(...known), fc.string());
    const facts = fc.record({ nwsCode: text(codes), sameCode: text([...codes, "NWS"]), name: text(names) }, { requiredKeys: [] });
    fc.assert(fc.property(facts, (input) => knownKind(resolveKind(input).kind.code)));
  });

  it("reach each kind of the life-safety class", () => {
    for (const prefix of LIFE_SAFETY_KINDS) expect(tableCodes.filter((code) => hasKind([prefix], code)), prefix).not.toEqual([]);
  });

  it("calculate a code of phenomenon and significance", () => {
    expect(fromPhenomenon("TO", "W")).toEqual({ code: "met.tornado", label: "Tornado Warning", significance: "warning" });
    expect(fromPhenomenon("FA", "A")).toEqual({ code: "met.flood.areal", label: "Flood Watch", significance: "watch" });
    expect(fromPhenomenon("QQ", "W")).toBeUndefined();
    expect(fromPhenomenon("TO", "Q")).toBeUndefined();
  });

  it("read an NWS code as a row, then as phenomenon and significance, then as a SAME code", () => {
    expect(fromNwsCode("TOW")).toEqual({ code: "met.tornado", label: "Tornado Warning", significance: "warning" });
    expect(fromNwsCode("TOR")?.code).toBe("met.tornado");
    expect(fromNwsCode(" glw ")).toEqual({ code: "met.marine.gale", label: "Gale Warning", significance: "warning" });
    expect(fromNwsCode("HWO")?.code).toBe("met.outlook");
    expect(fromNwsCode("SMW")).toEqual({ code: "met.marine.special", label: "Special Marine Warning", significance: "warning" });
    expect(fromNwsCode("FRW")?.code).toBe("fire.wildfire");
    expect(fromNwsCode("CEM")?.code).toBe("safety.civil-emergency");
    expect(fromNwsCode("ZZZ")).toBeUndefined();
  });

  it("read a SAME code from its own table only, and not as a phenomenon and a significance", () => {
    expect(fromSameCode(" tor ")?.code).toBe("met.tornado");
    // 47 CFR 11.31 has no such code. As a VTEC, the letters are a beach hazard, a gale and a dense fog.
    for (const code of ["BHW", "GLW", "FGY", "AQA", "HWO", "MWS"]) {
      expect(fromSameCode(code), code).toBeUndefined();
      expect(resolveKind({ sameCode: code }), code).toEqual({ kind: { code: UNKNOWN_KIND, label: "Unknown event" }, known: false });
      expect(fromNwsCode(code), code).toBeDefined();
    }
  });

  it("read the two meanings of LEW: the snow of the lakes in an NWS code, and the civil message in a SAME code or with its name", () => {
    expect(fromNwsCode("LEW")).toEqual({ code: "met.winter.lake-effect-snow", label: "Lake Effect Snow Warning", significance: "warning" });
    expect(fromNwsCode("LEW", "Lake Effect Snow Warning")?.code).toBe("met.winter.lake-effect-snow");
    expect(fromNwsCode("LEW", "  Law  enforcement WARNING ")?.code).toBe("security.law-enforcement");
    expect(fromSameCode("LEW")?.code).toBe("security.law-enforcement");
    expect(resolveKind({ nwsCode: "LEW", sameCode: "LEW", name: "Law Enforcement Warning" }).kind.code).toBe("security.law-enforcement");
    expect(hasVtec("LEW")).toBe(true);
    expect(hasVtec("LEW", "Law Enforcement Warning")).toBe(false);
  });

  // The same hazard by its NWS code, by its VTEC and by its name. Only the floods differ: one name and one SAME code are for more than one event.
  it("give one kind for the NWS code and the VTEC, and a kind above it for the name", () => {
    const own = new Set(["FRW", "HWO", "SMW", "SVS"]);
    for (const phenomenon of Object.keys(PHENOMENA)) {
      for (const letter of ["W", "A", "Y", "S", "O"]) {
        const code = phenomenon + letter;
        const event = fromPhenomenon(phenomenon, letter);
        if (event === undefined || own.has(code)) continue;
        expect(fromNwsCode(code), code).toEqual(event);
        const named = fromEventName(event.label)?.code ?? "";
        if (named !== event.code) expect([code.slice(0, 2), named]).toEqual([expect.stringMatching(/^F[AL]$/), "met.flood"]);
      }
    }
    expect(["FFA", "FLW", "FLA", "FLS"].map((code) => fromSameCode(code)?.code)).toEqual(Array.from({ length: 4 }, () => "met.flood"));
    expect(fromNwsCode("FFA")?.code).toBe("met.flood.flash");
  });

  it("know each test of a system, and no other event", () => {
    expect(Object.keys(SAME_CODES).filter(isTestEvent).sort()).toEqual(["DMO", "NAT", "NPT", "NST", "RMT", "RWT", "TST"]);
    expect(["TOR", "ADR", "BHW", ""].some(isTestEvent)).toBe(false);
  });

  it("give the kind of an event, with no significance for an event with no stage", () => {
    expect(kindOfEvent({ code: "safety.civil-emergency", label: "Civil Emergency Message" })).toEqual({ code: "safety.civil-emergency", label: "Civil Emergency Message" });
    expect(kindOfEvent({ code: "met.tornado", label: "Tornado Warning", significance: "warning" })).toEqual({ code: "met.tornado", significance: "warning", label: "Tornado Warning" });
  });

  it("have a row for each marine phenomenon", () => {
    for (const phenomenon of MARINE_PHENOMENA) expect(Object.keys(PHENOMENA)).toContain(phenomenon);
  });

  it.each(["SRF", "CWF", "WCN", "FWF", "TOQ", "TO", "TORN", "constructor", "__proto__", ""])("give no kind for %j, which is no event code", (text) => {
    expect(fromNwsCode(text)).toBeUndefined();
    expect(hasVtec(text)).toBe(false);
    expect(resolveKind({ nwsCode: text, sameCode: text })).toEqual({ kind: { code: UNKNOWN_KIND, label: "Unknown event" }, known: false });
  });

  it("give no kind for the name of a member of each object", () => {
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      expect(fromSameCode(name)).toBeUndefined();
      expect(fromNwsCode(name)).toBeUndefined();
      expect(fromPhenomenon(name, "W")).toBeUndefined();
      expect(fromPhenomenon("TO", name)).toBeUndefined();
    }
  });

  it("read the SAME value NWS and an empty text as no code", () => {
    expect(["NWS", " nws", "", "  "].map(sameEventCode)).toEqual([undefined, undefined, undefined, undefined]);
    expect(sameEventCode(" tor ")).toBe("TOR");
  });

  it("find each calculated event name: the same code, or a broader one for a shared name", () => {
    for (const phenomenon of Object.keys(PHENOMENA)) {
      for (const letter of Object.keys(SIGNIFICANCE)) {
        const event = fromPhenomenon(phenomenon, letter);
        if (event === undefined) continue;
        const found = fromEventName(event.label)?.code ?? "";
        expect(event.code === found || event.code.startsWith(`${found}.`), `${event.label}: ${found}`).toBe(true);
      }
    }
    expect(fromEventName("Flash Flood Watch")?.code).toBe("met.flood.flash");
    expect(fromEventName("Flood Warning")?.code).toBe("met.flood");
    expect(fromEventName("  red   FLAG warning ")?.code).toBe("fire.weather");
    // The name by the pattern stays a name of the event.
    expect(fromEventName("Areal Flood Warning")).toEqual({ ...fromPhenomenon("FA", "W"), label: "Areal Flood Warning" });
  });
});

describe("resolveKind", () => {
  const vtec = [parseVtec("/O.CON.KPSR.FA.W.0044.000000T0000Z-261117T1800Z/") as Vtec];

  it("prefers the VTEC to the codes and the name", () => {
    expect(resolveKind({ vtec, nwsCode: "FLW", sameCode: "FLS", name: "Flood Warning" })).toEqual({
      kind: { code: "met.flood.areal", significance: "warning", label: "Flood Warning" },
      known: true,
    });
  });

  it("uses the NWS code, then the SAME code, then the name", () => {
    expect(resolveKind({ nwsCode: "SPS", name: "Special Weather Statement" }).kind.code).toBe("met.special");
    expect(resolveKind({ sameCode: "CEM", name: "Civil Emergency Message" }).kind.code).toBe("safety.civil-emergency");
    expect(resolveKind({ sameCode: "NWS", name: "Tornado Warning" }).kind.code).toBe("met.tornado");
  });

  it("knows the names of the tsunami bulletins: the statement with no VTEC and each stage", () => {
    expect(resolveKind({ name: "Tsunami Information" })).toEqual({
      kind: { code: "geo.tsunami", significance: "statement", label: "Tsunami Information" },
      known: true,
    });
    for (const [name, significance] of [["Tsunami Warning", "warning"], ["Tsunami Advisory", "advisory"], ["Tsunami Watch", "watch"]] as const) {
      expect(resolveKind({ name }).kind).toMatchObject({ code: "geo.tsunami", significance });
    }
  });

  it("keeps the name of an unknown event and says so", () => {
    expect(resolveKind({ name: "Volcanic Haze Notice" })).toEqual({ kind: { code: UNKNOWN_KIND, label: "Volcanic Haze Notice" }, known: false });
    expect(resolveKind({})).toEqual({ kind: { code: UNKNOWN_KIND, label: "Unknown event" }, known: false });
  });
});

describe("hasVtec", () => {
  it("is true for the code of each phenomenon and significance, in any case", () => {
    for (const [phenomenon, significance] of [["BZ", "W"], ["TO", "W"], ["FF", "W"], ["SC", "Y"], ["CF", "S"], ["HW", "A"]] as const) {
      expect(hasVtec(`${phenomenon}${significance}`)).toBe(true);
      expect(hasVtec(` ${phenomenon.toLowerCase()}${significance.toLowerCase()} `)).toBe(true);
    }
  });

  it("is false for the outlook, the civil messages, the tests and the statements with no VTEC", () => {
    for (const code of ["HWO", "FRW", "SPS", "TST", "ADR", "EAN", "CDW", "EVI", "NWS", "", "BZWX"]) expect(hasVtec(code)).toBe(false);
  });

  it("agrees with fromPhenomenon for each pair of the tables", () => {
    for (const phenomenon of Object.keys(PHENOMENA)) {
      for (const significance of Object.keys(SIGNIFICANCE)) {
        const code = `${phenomenon}${significance}`;
        if (["HWO", "FRW"].includes(code)) continue;
        expect(hasVtec(code)).toBe(!["F", "N"].includes(significance));
      }
    }
  });
});

describe("the kinds that a source claims", () => {
  const rows = [...Object.values(PHENOMENA), ...Object.values(CODE_ROWS), ...Object.values(NAME_ALIASES)].map((row) => row.code);

  // The gate of the claims: a claim with no row hides a gap, and a row with no claim shows a gap that is not real.
  it("has each code of the tables one time, and no code that no row gives", () => {
    expect(NWS_KINDS.filter((kind) => !rows.includes(kind))).toEqual([]);
    expect(rows.filter((code) => !NWS_KINDS.includes(code))).toEqual([]);
    expect(NWS_KINDS).toEqual([...new Set(rows)].sort());
  });

  it("gives each claimed code from a code or a name of a message, and no code above the codes of the tables", () => {
    const given = new Set([
      ...Object.keys(PHENOMENA).flatMap((phenomenon) => fromPhenomenon(phenomenon, "W")?.code ?? []),
      ...Object.keys(CODE_ROWS).flatMap((code) => [fromNwsCode(code)?.code, fromSameCode(code)?.code].filter((kind) => kind !== undefined)),
      ...Object.keys(NAME_ALIASES).flatMap((name) => fromEventName(name)?.code ?? []),
    ]);
    expect(new Set(NWS_KINDS)).toEqual(given);
    // No table has an early warning of an earthquake or a hotspot of a satellite. Thus no source of the NWS claims them.
    for (const kind of ["met", "geo", "cbrne", "geo.earthquake.early-warning", "fire.wildfire.hotspot"]) expect(NWS_KINDS).not.toContain(kind);
  });

  it("has only the phenomena for a source of VTEC events, and only the SAME codes for a source of SAME codes", () => {
    expect(VTEC_KINDS).toEqual([...new Set(Object.values(PHENOMENA).map((row) => row.code))].sort());
    for (const kind of ["fire.wildfire", "geo.earthquake", "safety.evacuation", "cbrne.radiological"]) expect(VTEC_KINDS).not.toContain(kind);
    expect(SAME_KINDS).toEqual([...new Set(Object.values(SAME_CODES).map((row) => row.code))].sort());
    for (const kind of ["met.outlook", "env.air-quality", "geo.debris-flow", "met.tropical.typhoon"]) expect(SAME_KINDS).not.toContain(kind);
  });

  it("does not claim a kind that the messages of the NWS do not have, and each such kind is in the tables with a reason", () => {
    expect(Object.keys(NWS_NOT_SENT).filter((kind) => !NWS_KINDS.includes(kind))).toEqual([]);
    expect([...NWS_ALERT_KINDS, ...Object.keys(NWS_NOT_SENT)].sort()).toEqual(NWS_KINDS);
    for (const reason of Object.values(NWS_NOT_SENT)) expect(reason).toMatch(/\.$/);
  });
});
