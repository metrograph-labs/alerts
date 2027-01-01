import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readCap } from "./read.ts";
import { splitAlerts, splitFeed } from "./split.ts";

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
const FIRST = fixture("pairs/kewx-ff-w-0108-new.ipaws.xml");
const UPDATE = fixture("pairs/kewx-ff-w-0108-ext.ipaws.xml");

/** The envelope of an answer of the IPAWS feed. An answer with no alert is this envelope with nothing in it. */
const feed = (...alerts: string[]): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ns1:alerts xmlns:ns1="http://gov.fema.ipaws.services/feed">${alerts.join("")}</ns1:alerts>`;

describe("splitAlerts", () => {
  it("gives no alert for an answer of the IPAWS feed with no alert", () => {
    expect(splitAlerts(feed())).toEqual([]);
  });

  it("gives the text of each alert of a feed as the feed has it", () => {
    expect(splitAlerts(feed(FIRST, UPDATE))).toEqual([FIRST, UPDATE]);
  });

  it("gives alerts that the reader reads with no problem", () => {
    for (const alert of splitAlerts(feed(FIRST, UPDATE))) {
      const read = readCap(alert);
      expect(read.ok && read.problems).toEqual([]);
    }
  });

  it("finds alerts with a prefix, and does not take the envelope alerts for an alert", () => {
    const prefixed = '<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2"><cap:identifier>P-1</cap:identifier></cap:alert>';
    expect(splitAlerts(`<feed>${prefixed}<alerts></alerts></feed>`)).toEqual([prefixed]);
  });

  it("skips an alert in a comment and a close tag in a CDATA section", () => {
    const cdata = `<alert><note><![CDATA[a text with </alert> in it]]></note></alert>`;
    expect(splitAlerts(`<feed><!-- <alert>old</alert> -->${cdata}</feed>`)).toEqual([cdata]);
  });

  it("does not end a tag at a > in a quoted value", () => {
    const alert = `<alert data-x="a>b"><identifier>Q-1</identifier></alert>`;
    expect(splitAlerts(`<feed>${alert}</feed>`)).toEqual([alert]);
  });

  it("gives the rest of a cut feed as the last alert, and the reader refuses it", () => {
    const cut = feed(FIRST, UPDATE).slice(0, -2000);
    const alerts = splitAlerts(cut);
    expect(alerts[0]).toBe(FIRST);
    expect(alerts).toHaveLength(2);
    expect(readCap(alerts[1] as string).ok).toBe(false);
  });
});

describe("splitFeed", () => {
  const NAMESPACE = "http://gov.fema.ipaws.services/feed";

  it("reads the root, its namespace and the alerts of a whole feed", () => {
    expect(splitFeed(feed(FIRST, UPDATE))).toEqual({ root: "ns1:alerts", namespace: NAMESPACE, alerts: [FIRST, UPDATE], whole: true });
    expect(splitFeed(feed())).toEqual({ root: "ns1:alerts", namespace: NAMESPACE, alerts: [], whole: true });
  });

  it("takes blanks, comments and processing instructions after the root", () => {
    expect(splitFeed(`${feed()}\r\n <!-- end --> <?done?>\n`).whole).toBe(true);
    expect(splitFeed('<alerts xmlns="urn:x"/>  ')).toEqual({ root: "alerts", namespace: "urn:x", alerts: [], whole: true });
  });

  it("finds no whole feed in a text with no element, or with text after the root", () => {
    expect(splitFeed("")).toEqual({ alerts: [], whole: false });
    expect(splitFeed("no xml")).toEqual({ alerts: [], whole: false });
    expect(splitFeed(`${feed()}<more/>`).whole).toBe(false);
    expect(splitFeed(`${feed()} text`).whole).toBe(false);
    expect(splitFeed(`${feed()}<!-- no end`).whole).toBe(false);
  });

  it("finds each cut of a feed: a cut feed is not whole at any cut point", () => {
    const whole = feed(FIRST, UPDATE);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: whole.length - 1 }), (cut) => !splitFeed(whole.slice(0, cut)).whole),
      { numRuns: 300 },
    );
    // The edges: a cut of the last character, and a cut of the last close tag
    expect(splitFeed(whole.slice(0, -1)).whole).toBe(false);
    expect(splitFeed(whole.slice(0, -"</ns1:alerts>".length)).whole).toBe(false);
  });

  it("does not end the root at a close tag in a comment or a CDATA section", () => {
    const text = `<ns1:alerts xmlns:ns1="${NAMESPACE}"><!-- </ns1:alerts> --><x><![CDATA[</ns1:alerts>]]></x>`;
    expect(splitFeed(text).whole).toBe(false);
    expect(splitFeed(`${text}</ns1:alerts>`).whole).toBe(true);
  });
});

describe("the guards of the splitter", () => {
  const CAP11 = "urn:oasis:names:tc:emergency:cap:1.1";

  it("does not take a comment with no end after the root for a whole feed", () => {
    expect(splitFeed(`${feed()}<!-->`).whole).toBe(false);
    expect(splitFeed(`${feed()}<!---->`).whole).toBe(true);
    expect(splitFeed(`${feed()}<?>`).whole).toBe(false);
  });

  it("gives an empty alert, and an alert with an element of its own name in it", () => {
    expect(splitAlerts("<feed><alert/><alert><alert>in</alert><alert/>out</alert></feed>")).toEqual(["<alert/>", "<alert><alert>in</alert><alert/>out</alert>"]);
  });

  it("gives the alert the namespace of the envelope, so the reader finds the version of CAP", () => {
    const body = "<cap:identifier>E-1</cap:identifier>";
    const [nearest] = splitAlerts(`<e xmlns:cap="urn:other"><in xmlns:cap="${CAP11}"><x xmlns:cap="urn:closed"></x><cap:alert id="1">${body}</cap:alert></in></e>`);
    expect(nearest).toBe(`<cap:alert xmlns:cap="${CAP11}" id="1">${body}</cap:alert>`);
    expect(readCap(nearest as string)).toMatchObject({ ok: true, alert: { version: "1.1", identifier: "E-1" } });
    expect(splitAlerts(`<e xmlns='${CAP11}'><alert/></e>`)).toEqual([`<alert xmlns="${CAP11}"/>`]);
  });

  it("keeps a namespace that is not CAP out of the alert, so the reader takes the alert as CAP 1.2", () => {
    const alert = "<alert><identifier>E-2</identifier></alert>";
    const alerts = splitAlerts(`<feed xmlns="http://www.w3.org/2005/Atom"><entry><content>${alert}</content></entry></feed>`);
    expect(alerts).toEqual([alert]);
    expect(readCap(alert)).toMatchObject({ ok: true, alert: { version: "1.2", identifier: "E-2" } });
  });

  it("does not take the text of an attribute for a declaration", () => {
    const text = `<e data-x=' xmlns="urn:false" '><alert note='xmlns="urn:false"'/></e>`;
    expect(splitFeed(text)).toEqual({ root: "e", alerts: [`<alert note='xmlns="urn:false"'/>`], whole: true });
  });

  it("gives back each alert of an envelope, in order", () => {
    const text = fc.constantFrom("plain", "<!-- </alert> -->", "<![CDATA[</alert>]]>", '<x a=">"/>', "<alert>in</alert>", "<?p </alert> ?>");
    const alert = fc.array(text, { maxLength: 4 }).map((parts) => (parts.length === 0 ? "<alert/>" : `<alert a="1">${parts.join("")}</alert>`));
    fc.assert(
      fc.property(fc.array(alert, { maxLength: 5 }), (alerts) => {
        const read = splitFeed(feed(...alerts));
        expect(read).toMatchObject({ alerts, whole: true });
      }),
    );
  });
});
