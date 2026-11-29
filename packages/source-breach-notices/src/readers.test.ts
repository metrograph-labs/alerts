import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { matchKey } from "@mark1russell7/text/search";

import { readBreachDates, readCalifornia, readUsDate } from "./california.ts";
import { cleanText, isNoticeBody, isoDate, MAX_NAME, NOTICE_SYSTEM, noticeCorrelation, organizationKey } from "./notice.ts";
import { readCount, readSocrataDate, readWashington } from "./washington.ts";

/** The synthetic answers (`fixtures/README.md`). */
const CA = readFileSync(new URL("../fixtures/ca-ag-list-export-synthetic.csv", import.meta.url), "utf8");
const WA = readFileSync(new URL("../fixtures/wa-sb4j-ca4h-synthetic.json", import.meta.url), "utf8");

describe("the dates", () => {
  it("reads the dates of California and of Socrata as YYYY-MM-DD, and refuses a day that does not exist", () => {
    expect(readUsDate("11/25/2026")).toBe("2026-11-25");
    expect(readUsDate(" 1/5/2026 ")).toBe("2026-01-05");
    expect(readUsDate("02/30/2026")).toBeUndefined();
    expect(readUsDate("13/45/2026")).toBeUndefined();
    expect(readUsDate("2026-11-25")).toBeUndefined();
    expect(readSocrataDate("2026-11-14T00:00:00.000")).toBe("2026-11-14");
    expect(readSocrataDate("2026-11-14")).toBe("2026-11-14");
    expect(readSocrataDate("2026-11-14T00:00:00Z")).toBeUndefined();
    expect(readSocrataDate(20261114)).toBeUndefined();
    expect(isoDate(2028, 2, 29)).toBe("2028-02-29");
    expect(isoDate(2026, 2, 29)).toBeUndefined();
  });

  it("reads the dates of a breach in order, each one time, and gives undefined for no valid date", () => {
    expect(readBreachDates("05/12/2026, 05/07/2026, 05/12/2026")).toEqual(["2026-05-07", "2026-05-12"]);
    expect(readBreachDates("")).toBeUndefined();
    expect(readBreachDates("unknown")).toBeUndefined();
    expect(readBreachDates("05/07/2026, n/a")).toEqual(["2026-05-07"]);
  });

  it("reads a count of residents from a text or a number", () => {
    expect(readCount("16307")).toBe(16307);
    expect(readCount(42)).toBe(42);
    expect(readCount("-1")).toBeUndefined();
    expect(readCount("1,250")).toBeUndefined();
    expect(readCount("")).toBeUndefined();
    expect(readCount(1.5)).toBeUndefined();
  });
});

describe("the California reader", () => {
  it("reads each valid row, keeps one notice of two equal rows, and counts the invalid rows", () => {
    const read = readCalifornia(CA);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.invalid).toBe(2);
    expect(read.notices.map((notice) => notice.organization)).toEqual([
      "A. Datum Corporation",
      "Coho Winery",
      "Contoso Pharmacy, Inc.",
      "Fabrikam Dental Group",
      "Northwind Analytics LLC",
      "Tailspin Toys",
      "Adventure Works Cycles",
      "Alpine Ski House",
    ]);
    expect(read.notices[2]).toEqual({
      key: "2026-11-25/contoso pharmacy inc/2026-11-10,2026-11-11",
      organization: "Contoso Pharmacy, Inc.",
      reported: "2026-11-25",
      breach: ["2026-11-10", "2026-11-11"],
    });
    expect(read.notices[4]).not.toHaveProperty("breach");
  });

  it("finds the columns with each form of white space, and in each order", () => {
    const body = '"Reported Date","Organization   Name","Date(s) of Breach (if known)"\n"11/25/2026","Contoso Pharmacy",""\n';
    const read = readCalifornia(body);
    expect(read).toEqual({ ok: true, invalid: 0, notices: [{ key: "2026-11-25/contoso pharmacy/", organization: "Contoso Pharmacy", reported: "2026-11-25" }] });
  });

  it("gives no notice for a list with only the header", () => {
    expect(readCalifornia('"Organization Name","Date(s) of Breach  (if known)","Reported Date"\r\n')).toEqual({ ok: true, notices: [], invalid: 0 });
  });

  it("refuses a cut body, a body that is not CSV and a CSV text of other columns", () => {
    expect(readCalifornia(CA.slice(0, -40))).toMatchObject({ ok: false, malformed: true });
    expect(readCalifornia("")).toMatchObject({ ok: false, malformed: true });
    expect(readCalifornia('"open quote\n')).toMatchObject({ ok: false, malformed: true });
    expect(readCalifornia('"Name","Date"\n"Contoso","11/25/2026"\n')).toMatchObject({ ok: false, malformed: false });
  });

  it("cuts a long name and puts one space for each run of white space", () => {
    expect(cleanText("  Contoso \t  Pharmacy\n")).toBe("Contoso Pharmacy");
    expect(cleanText("x".repeat(500))).toHaveLength(MAX_NAME);
  });
});

describe("the Washington reader", () => {
  it("reads each valid row with its count, cause, attack and industry", () => {
    const read = readWashington(WA);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.invalid).toBe(1);
    expect(read.notices.map((notice) => notice.key)).toEqual(["26301", "26300", "26299", "26290"]);
    expect(read.notices[0]).toEqual({
      key: "26301",
      organization: "Contoso Pharmacy",
      reported: "2026-11-20",
      breach: ["2026-11-10", "2026-11-12"],
      residents: 1250,
      cause: "Cyberattack",
      attack: "Ransomware",
      industry: "Health",
    });
    expect(read.notices[2]).not.toHaveProperty("breach");
    for (const notice of read.notices) expect(Object.keys(notice)).not.toContain("entitystate");
  });

  it("refuses a body that is not JSON or not an array", () => {
    expect(readWashington(WA.slice(0, 100))).toMatchObject({ ok: false, malformed: true });
    expect(readWashington('{"error":true}')).toMatchObject({ ok: false, malformed: false });
    expect(readWashington("[]")).toEqual({ ok: true, notices: [], invalid: 0 });
    expect(readWashington("[1, null]")).toEqual({ ok: true, notices: [], invalid: 2 });
  });
});

describe("the correlation keys", () => {
  it("removes the legal forms at the end of a name, but keeps a name that is only a legal form", () => {
    expect(organizationKey("Contoso Pharmacy, Inc.")).toBe("contoso pharmacy");
    expect(organizationKey("CONTOSO PHARMACY")).toBe("contoso pharmacy");
    expect(organizationKey("Northwind Analytics, L.L.C.")).toBe("northwind analytics");
    expect(organizationKey("Fabrikam Holdings Co., Ltd.")).toBe("fabrikam holdings");
    expect(organizationKey("Incorporated")).toBe("incorporated");
    expect(organizationKey("Inc. Media Group")).toBe("inc media group");
    expect(organizationKey("...")).toBe("");
    expect(organizationKey("Contoso Pharmacy")).toBe(matchKey("Contoso Pharmacy"));
  });

  it("gives a shared key to the notices of one breach to two states", () => {
    const ca = noticeCorrelation({ organization: "Contoso Pharmacy, Inc.", reported: "2026-11-25", breach: ["2026-11-10", "2026-11-11"] });
    const wa = noticeCorrelation({ organization: "Contoso Pharmacy", reported: "2026-11-20", breach: ["2026-11-10", "2026-11-12"] });
    expect(ca.every((key) => key.system === NOTICE_SYSTEM)).toBe(true);
    expect(ca[0]).toEqual({ system: NOTICE_SYSTEM, id: "contoso pharmacy/breach:2026-11-10" });
    expect(ca.filter((key) => wa.some((other) => other.id === key.id)).length).toBeGreaterThan(0);
  });

  it("gives a shared key to two notices of one organization within 15 days, with no date of a breach", () => {
    const start = Date.parse("2026-01-01T00:00:00Z");
    for (let day = 0; day < 60; day += 1) {
      for (let gap = 0; gap <= 15; gap += 1) {
        const date = (offset: number): string => new Date(start + (day + offset) * 86_400_000).toISOString().slice(0, 10);
        const a = noticeCorrelation({ organization: "Contoso", reported: date(0) }).map((key) => key.id);
        const b = noticeCorrelation({ organization: "Contoso", reported: date(gap) }).map((key) => key.id);
        expect(a.some((id) => b.includes(id))).toBe(true);
      }
    }
  });

  it("keeps apart two breaches of one organization more than 30 days apart", () => {
    const a = noticeCorrelation({ organization: "Contoso", reported: "2026-01-10", breach: ["2025-12-20"] }).map((key) => key.id);
    const b = noticeCorrelation({ organization: "Contoso", reported: "2026-02-20", breach: ["2026-02-01"] }).map((key) => key.id);
    expect(a.some((id) => b.includes(id))).toBe(false);
  });

  it("gives no key for a name with no letter and no digit", () => {
    expect(noticeCorrelation({ organization: "---", reported: "2026-11-25" })).toEqual([]);
  });
});

describe("the body check", () => {
  it("accepts a notice and refuses each wrong field", () => {
    const good = { key: "26301", organization: "Contoso", reported: "2026-11-20", breach: ["2026-11-10"], residents: 3, cause: "Cyberattack" };
    expect(isNoticeBody(good)).toBe(true);
    expect(isNoticeBody({ ...good, key: "" })).toBe(false);
    expect(isNoticeBody({ ...good, reported: "2026-02-30" })).toBe(false);
    expect(isNoticeBody({ ...good, breach: [] })).toBe(false);
    expect(isNoticeBody({ ...good, breach: ["11/10/2026"] })).toBe(false);
    expect(isNoticeBody({ ...good, residents: -1 })).toBe(false);
    expect(isNoticeBody({ ...good, residents: "3" })).toBe(false);
    expect(isNoticeBody({ ...good, industry: 4 })).toBe(false);
  });
});
