import { describe, expect, it } from "vitest";
import type { Report } from "@mark1russell7/alerts";
import { NWS_API_SOURCE, NWS_ORIGIN, nwsEvent, US_COVERAGE, US_REGIONS, VTEC_OFFICES, vtecOffice } from "./nws.ts";

describe("NWS_ORIGIN", () => {
  it("is the origin of the NWS messages in each source", () => {
    expect(NWS_ORIGIN).toBe("nws");
  });
});

describe("the coverage of the US warning system", () => {
  it("has the country and its five territories, and the three countries that the office of Guam serves", () => {
    expect(NWS_API_SOURCE).toBe("nws-api");
    expect(US_REGIONS).toEqual(["US", "PR", "GU", "AS", "VI", "MP", "FM", "MH", "PW"]);
    expect(US_COVERAGE).toEqual(US_REGIONS.map((code) => ({ type: "code", system: "iso3166", code })));
  });
});

describe("vtecOffice", () => {
  it("adds K to an office of the contiguous states", () => {
    expect(vtecOffice("EWX")).toBe("KEWX");
    expect(vtecOffice("TOP")).toBe("KTOP");
  });

  it("gives the own ids of the offices of Alaska, Hawaii, Guam and Puerto Rico", () => {
    expect(["AFC", "AFG", "AJK", "HFO", "GUM", "SJU"].map(vtecOffice)).toEqual(["PAFC", "PAFG", "PAJK", "PHFO", "PGUM", "TJSJ"]);
  });

  it("gives San Juan one VTEC id for the id of IEM and for the id of the NWS", () => {
    expect(vtecOffice("JSJ")).toBe("TJSJ");
    expect(vtecOffice("SJU")).toBe("TJSJ");
  });

  it("gives Pago Pago one VTEC id for its two ids", () => {
    expect(vtecOffice("PPG")).toBe("NSTU");
    expect(vtecOffice("STU")).toBe("NSTU");
  });

  it("knows the 122 forecast offices, the service office of Pago Pago and the four national centers", () => {
    const others = ["KNHC", "KWNS", "PAAQ", "PHEB", "NSTU"];
    const offices = new Set(VTEC_OFFICES.values());
    expect(others.filter((other) => !offices.has(other))).toEqual([]);
    expect(offices.size - others.length).toBe(122);
    for (const office of offices) expect(office).toMatch(/^(K[A-Z]{3}|PAFC|PAFG|PAJK|PAAQ|PHFO|PHEB|PGUM|TJSJ|NSTU)$/);
  });

  it.each(["ZZZ", "XYZ", "TJS"])("gives no id for the unknown office %s, and it does not guess one", (id) => {
    expect(vtecOffice(id)).toBeUndefined();
  });

  it.each(["", "ewx", "KEWX", "EW", "E1X", " EWX"])("refuses %j", (id) => {
    expect(vtecOffice(id)).toBeUndefined();
  });
});

describe("nwsEvent", () => {
  // Only the parameters and the kind change the result, so the test gives only these fields.
  const report = (parameters: Report["parameters"]): Report => ({ parameters, kind: { code: "met.flood", label: "Flood" } }) as unknown as Report;

  it("gives the SAME code first", () => {
    expect(nwsEvent(report({ "eventCode.SAME": ["FFW"], "eventCode.NationalWeatherService": ["FFW2"] }))).toBe("FFW");
  });

  it("gives the NWS code when the message has no SAME code", () => {
    expect(nwsEvent(report({ "eventCode.NationalWeatherService": ["FLS"] }))).toBe("FLS");
  });

  it.each(["NWS", " nws ", ""])("does not take the SAME value %j as a code", (value) => {
    expect(nwsEvent(report({ "eventCode.SAME": [value], "eventCode.NationalWeatherService": ["MWS"] }))).toBe("MWS");
    expect(nwsEvent(report({ "eventCode.SAME": [value] }))).toBe("met.flood");
    expect(nwsEvent(report({ "eventCode.SAME": [value, "TOR"] }))).toBe("TOR");
  });

  it("gives the code of the kind when the message has no event code", () => {
    expect(nwsEvent(report({}))).toBe("met.flood");
  });
});
