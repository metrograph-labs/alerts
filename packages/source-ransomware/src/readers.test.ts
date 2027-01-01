import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";


import { claimCorrelation, cleanName, domainOf, isClaimBody, MAX_NAME } from "./claim.ts";
import { readRansomfeed } from "./ransomfeed.ts";
import { readDiscovered, readRansomLook } from "./ransomlook.ts";

/** The synthetic answers (`fixtures/README.md`). */
const LOOK = readFileSync(new URL("../fixtures/ransomlook-recent-synthetic.json", import.meta.url), "utf8");
const FEED = readFileSync(new URL("../fixtures/ransomfeed-rss-complete-synthetic.xml", import.meta.url), "utf8");

describe("the reader of RansomLook", () => {
  it("reads each public post with an id and a time, and counts the others", () => {
    const read = readRansomLook(LOOK);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.claims).toHaveLength(8);
    expect(read.invalid).toBe(2);
    expect(read.withheld).toBe(1);
    expect(read.claims[0]).toEqual({ key: "00000000-0000-5000-8000-000000000001", victim: "Fabrikam Dental Group (Springfield)", group: "rhysida", time: "2026-11-28T23:22:42.000Z" });
  });

  it("keeps no text, link, magnet link or screenshot of a post", () => {
    const read = readRansomLook(LOOK);
    const text = JSON.stringify(read);
    for (const word of ["SYNTHETIC", "magnet", "screenshots", "archive.php", "/leaks/"]) expect(text).not.toContain(word);
  });

  it("tells a body that is not JSON from a body that is not an array", () => {
    expect(readRansomLook(LOOK.slice(0, 300))).toMatchObject({ ok: false, malformed: true });
    expect(readRansomLook('{"error":"rate"}')).toMatchObject({ ok: false, malformed: false });
  });

  it("reads a time in UTC and refuses a day that does not exist", () => {
    expect(readDiscovered("2026-11-28 00:00:00")).toBe(Date.parse("2026-11-28T00:00:00Z"));
    expect(readDiscovered("2026-11-28 18:17:05.229903")).toBe(Date.parse("2026-11-28T18:17:05Z"));
    expect(readDiscovered("2026-02-30 10:00:00")).toBeUndefined();
    expect(readDiscovered("yesterday")).toBeUndefined();
  });
});

describe("the reader of Ransomfeed", () => {
  it("reads each item with a valid time, its country and its website", () => {
    const read = readRansomfeed(FEED);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.claims).toHaveLength(8);
    expect(read.invalid).toBe(1);
    const byVictim = new Map(read.claims.map((claim) => [claim.victim, claim]));
    expect(byVictim.get("Tailspin Furniture")).toEqual({
      key: "00000000000000000000000000000003",
      victim: "Tailspin Furniture",
      group: "qilin",
      time: "2026-11-28T15:17:42.000Z",
      country: "Canada",
      website: "tailspin-furniture.example",
      link: "https://ransomfeed.it/index.php?page=post_details&id_post=90003",
    });
    expect(byVictim.get("Relecloud Bank & Trust")?.website).toBe("relecloud.example");
    expect(byVictim.get("Café Ünïcode GmbH")?.country).toBe("Austria");
  });

  it("gives no country for Non Disponibile, and no website for N/D or an onion address", () => {
    const read = readRansomfeed(FEED);
    if (!read.ok) throw new Error("no read");
    const litware = read.claims.find((claim) => claim.victim === "Litware Clinic")!;
    expect(litware.country).toBeUndefined();
    expect(litware.website).toBeUndefined();
    expect(read.claims.find((claim) => claim.victim === "Northwind Analytics")!.website).toBeUndefined();
  });

  it("keeps no part of the text of an item but the country and the website", () => {
    const text = JSON.stringify(readRansomfeed(FEED));
    for (const word of ["hash code", "claims attack", "0000000000000000000000000000000000000000000000000000000000000001", "<b>"]) expect(text).not.toContain(word);
  });

  it("reads the zones of the feed and refuses a zone that it does not know", () => {
    const timeAt = (text: string): string | undefined => {
      const read = readRansomfeed(FEED.replace(/<pubDate>[^<]*<\/pubDate>/g, `<pubDate>${text}</pubDate>`));
      return read.ok ? read.claims[0]?.time : undefined;
    };
    expect(timeAt("Sat, 28 Nov 2026 18:17:05 CET")).toBe("2026-11-28T17:17:05.000Z");
    expect(timeAt("Sat, 27 Jun 2026 18:17:05 CEST")).toBe("2026-06-27T16:17:05.000Z");
    expect(timeAt("Sat, 28 Nov 2026 18:17:05 GMT")).toBe("2026-11-28T18:17:05.000Z");
    expect(timeAt("Sat, 28 Nov 2026 18:17:05 +0100")).toBe("2026-11-28T17:17:05.000Z");
    expect(timeAt("Wed, 25 Nov 2026 07:00:00 XYZ")).toBeUndefined();
    expect(timeAt("soon")).toBeUndefined();
  });

  it("tells a cut feed and a body that is not a feed", () => {
    expect(readRansomfeed(FEED.slice(0, 900))).toMatchObject({ ok: false, malformed: true });
    expect(readRansomfeed("<html><body>maintenance</body></html>").ok).toBe(false);
  });
});

describe("the claim", () => {
  it("gives one correlation key for the two forms of a group and of a name", () => {
    expect(claimCorrelation("inc ransom", "Adatum Metals Ltd.")).toEqual(claimCorrelation("incransom", "Adatum Metals Ltd"));
    expect(claimCorrelation("the gentlemen", "Litware  Clinic")).toEqual({ system: "ransomware-claim", id: "thegentlemen/litware clinic" });
    expect(claimCorrelation("qilin", "Tailspin Furniture")).not.toEqual(claimCorrelation("akira", "Tailspin Furniture"));
    expect(claimCorrelation("qilin", "...")).toBeUndefined();
    expect(claimCorrelation("LockBit 5.0", "ＡＢＣ  Co.")?.id).toBe("lockbit50/abc co");
  });

  it("gives the domain of a website or a name, and no onion address", () => {
    expect(domainOf("https://www.Contoso.example/about")).toBe("contoso.example");
    expect(domainOf("contoso-logistics.example")).toBe("contoso-logistics.example");
    expect(domainOf("Northwind Analytics")).toBeUndefined();
    expect(domainOf("abcdefghijklmnop.onion")).toBeUndefined();
    expect(domainOf("example.")).toBeUndefined();
  });

  it("cuts a long name and checks a body", () => {
    expect(cleanName("x".repeat(500))).toHaveLength(MAX_NAME);
    expect(isClaimBody({ key: "a", victim: "b", group: "c", time: "2026-11-28T00:00:00.000Z" })).toBe(true);
    expect(isClaimBody({ key: "a", victim: "b", group: "c", time: "never" })).toBe(false);
    expect(isClaimBody({ key: "a", victim: "b", group: "c", time: "2026-11-28T00:00:00.000Z", country: 1 })).toBe(false);
  });
});
