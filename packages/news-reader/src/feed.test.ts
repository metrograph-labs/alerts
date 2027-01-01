import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { atomLink, ATOM_NAMESPACE, attributeOf, feedElements, hasMediaType, listOf, nodeText, openFeed, readFeed, type FeedRead } from "./feed.ts";

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/feeds/${name}`, import.meta.url), "utf8");

/** The real feeds (`fixtures/feeds/README.md`). */
const NIUE = fixture("nu-gov-en.rss.xml");
const DWD = fixture("dwd-en.atom.xml");

const rss = (items: string): string => `<?xml version="1.0"?><rss version="2.0"><channel><title> The feed </title>${items}</channel></rss>`;
const atom = (entries: string): string => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>A</title>${entries}</feed>`;

const entriesOf = (read: FeedRead) => (read.ok ? read.entries : []);

describe("readFeed", () => {
  it("reads each item of an RSS feed: the guid, the title, the link, the time and the text, also in CDATA", () => {
    const read = readFeed(
      rss(`<item><title><![CDATA[Service disruption: Errors]]></title><link>https://example.org/</link><pubDate>Tue, 15 Sep 2026 03:27:10 PDT</pubDate>
        <guid isPermaLink="false">https://example.org/#ec2-eu-west-1_1789468030</guid><description><![CDATA[We are <b>working</b> on it.\n\nNext line.]]></description></item><item><title>Only a title</title></item>`),
    );
    expect(read).toEqual({
      ok: true,
      format: "rss",
      title: "The feed",
      problems: [],
      entries: [
        { id: "https://example.org/#ec2-eu-west-1_1789468030", title: "Service disruption: Errors", link: "https://example.org/", updated: "Tue, 15 Sep 2026 03:27:10 PDT", time: Date.UTC(2026, 8, 15, 10, 27, 10), summary: "We are <b>working</b> on it.\n\nNext line." },
        { title: "Only a title" },
      ],
    });
  });

  it("reads each entry of an Atom feed: the alternate link, the time updated, else published, and the summary, else the content", () => {
    const read = readFeed(
      atom(`<entry><id>urn:a</id><title>A</title><link rel="related" href="https://example.org/r"/><link href="https://example.org/a"/><updated>2026-11-16T19:02:00Z</updated><summary type="text">S</summary></entry>
        <entry><id>urn:b</id><published>2026-11-16T19:03:00Z</published><content>C</content></entry>`),
    );
    expect(entriesOf(read)).toEqual([
      { id: "urn:a", title: "A", titleType: "text", link: "https://example.org/a", updated: "2026-11-16T19:02:00Z", time: Date.UTC(2026, 10, 16, 19, 2), summary: "S", summaryType: "text" },
      { id: "urn:b", updated: "2026-11-16T19:03:00Z", time: Date.UTC(2026, 10, 16, 19, 3), summary: "C", summaryType: "text" },
    ]);
  });

  it("reads the categories of an RSS item and the terms of the categories of an Atom entry, in the order of the document", () => {
    const fromRss = entriesOf(readFeed(rss(`<item><guid>a</guid><category>Storage</category><category domain="x"> West Europe </category><category> </category></item><item><guid>b</guid></item>`)));
    expect(fromRss).toEqual([{ id: "a", categories: ["Storage", "West Europe"] }, { id: "b" }]);
    const fromAtom = entriesOf(readFeed(atom(`<entry><id>c</id><category term="Met" scheme="s"/><category label="no term"/><category term="Geo"/></entry>`)));
    expect(fromAtom).toEqual([{ id: "c", categories: ["Met", "Geo"] }]);
    expect(entriesOf(readFeed(NIUE)).map((entry) => entry.categories)).toEqual(Array.from({ length: 5 }, () => ["Met"]));
  });

  it("reads each item of an RSS 1.0 feed: the rdf:about as the id and dc:date as the time, with a note", () => {
    const read = readFeed(
      `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
        <channel rdf:about="https://example.org/rss.rdf"><title>Alerts</title><items><rdf:Seq><rdf:li rdf:resource="https://example.org/a.html"/></rdf:Seq></items></channel>
        <item rdf:about="https://example.org/a.html"><title>Security Alert: A</title><link>https://example.org/a.html</link><dc:date>2026-11-11T11:21+09:00</dc:date></item>
        <item rdf:about="https://example.org/b.html"><title>B</title><description>Text</description></item></rdf:RDF>`,
    );
    expect(read).toEqual({
      ok: true,
      format: "rss",
      title: "Alerts",
      problems: [{ path: "rdf:RDF", message: "the feed is RSS 1.0", fatal: false }],
      entries: [
        { id: "https://example.org/a.html", title: "Security Alert: A", link: "https://example.org/a.html", updated: "2026-11-11T11:21+09:00", time: Date.UTC(2026, 10, 11, 2, 21) },
        { id: "https://example.org/b.html", title: "B", summary: "Text" },
      ],
    });
    expect(readFeed(`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><item/></rdf:RDF>`)).toEqual({ ok: false, reason: "the rdf:RDF element has no channel", malformed: false });
  });

  it("reads the real feeds of Niue and the DWD", () => {
    const niue = entriesOf(readFeed(NIUE));
    expect(niue).toHaveLength(5);
    expect(niue[0]).toMatchObject({ id: "urn:oid:2.49.0.1.570.0.2026.10.23.0.31.33", title: "STRONG WIND WARNING FOR NIUE LAND AREAS AND COASTAL WATERS", updated: "Fri, 23 Oct 2026 00:31:33 +0000" });
    const dwd = readFeed(DWD);
    expect(dwd).toMatchObject({ ok: true, format: "atom", title: "Official Warnings", problems: [] });
    expect(entriesOf(dwd)).toHaveLength(36);
    for (const entry of entriesOf(dwd)) expect(entry.summary, entry.id).toBeDefined();
  });

  it("gives a lossy problem for an empty item, and a note for a version that is not RSS 2.0", () => {
    const read = readFeed(`<rss version="0.91"><channel><item></item><item><title>T</title></item></channel></rss>`);
    expect(entriesOf(read)).toEqual([{ title: "T" }]);
    expect(read.ok ? read.problems.map((problem) => [problem.path, problem.lossy === true]) : []).toEqual([
      ["rss", false],
      ["item[0]", true],
    ]);
  });

  it("refuses a DOCTYPE and a document that is not a feed, and marks only a text that is not well formed as malformed", () => {
    expect(readFeed(`<!DOCTYPE rss [<!ENTITY e "x">]>${rss("")}`)).toMatchObject({ ok: false, reason: expect.stringContaining("DOCTYPE"), malformed: false });
    expect(readFeed(NIUE.slice(0, NIUE.indexOf("</channel>")))).toMatchObject({ ok: false, reason: expect.stringContaining("not well formed"), malformed: true });
    expect(readFeed("<html><body/></html>")).toEqual({ ok: false, reason: "the root element is html, not rss, rdf:RDF or an Atom feed", malformed: false });
    expect(readFeed('<rss version="2.0"></rss>')).toEqual({ ok: false, reason: "the rss element has no channel", malformed: false });
  });

  it("marks a text on which the XML parser throws as malformed", () => {
    // The validator of fast-xml-parser accepts this text, and its parser throws on it. A property test found it.
    expect(readFeed("<:/")).toMatchObject({ ok: false, reason: expect.stringContaining("not well formed"), malformed: true });
  });

  it("reads an item whose text has the page of an HTML document in a CDATA section, a comment or an attribute", () => {
    const page = "<!DOCTYPE html><p>Text</p>";
    expect(readFeed(rss(`<!-- ${page} --><item><title>A</title><description><![CDATA[${page}]]></description></item><item><title>B</title></item>`))).toMatchObject({
      ok: true,
      entries: [{ title: "A", summary: page }, { title: "B" }],
    });
  });

  it("gives all the text of an element with markup, in the order of the document", () => {
    const read = readFeed(
      rss(`<item><title>Storm <b>warning</b> for <i>all</i></title><description>Line one<br/>line two<p>Part &amp; <em>end</em></p>.</description></item><item><title>x<sup>2</sup></title></item>`),
    );
    expect(entriesOf(read)).toEqual([{ title: "Storm warning for all", summary: "Line one line two Part & end ." }, { title: "x2" }]);
    expect(read.ok ? read.problems : undefined).toEqual([]);
    const old = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><channel><title>T</title></channel><item><title>a</title></item><item><title>a <b>b</b> c</title></item></rdf:RDF>`;
    expect(entriesOf(readFeed(old)).map((entry) => entry.title)).toEqual(["a", "a b c"]);
  });

  it("gives the text and the type of each text of an Atom entry", () => {
    const read = readFeed(
      atom(
        `<entry><title type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">A <b>bold</b> c</div></title><content type="xhtml"><div><p>One</p><p>Two</p></div></content></entry>` +
          `<entry><title type="text">a &lt;b&gt; c</title><summary type="html">a &lt;b&gt;bold&lt;/b&gt; c</summary></entry><entry><title>plain</title><content type="text/html">&lt;p&gt;</content></entry>`,
      ),
    );
    expect(entriesOf(read)).toEqual([
      { title: "A bold c", titleType: "text", summary: "One Two", summaryType: "text" },
      { title: "a <b> c", titleType: "text", summary: "a <b>bold</b> c", summaryType: "html" },
      { title: "plain", titleType: "text", summary: "<p>", summaryType: "html" },
    ]);
  });

  it("keeps the first text of an element that occurs two times, with a lossy problem", () => {
    const read = readFeed(rss(`<item><title>First</title><title>Second</title><description/><description>Text</description></item>`));
    expect(entriesOf(read)).toEqual([{ title: "First", summary: "Text" }]);
    expect(read.ok ? read.problems : []).toEqual(["title", "description"].map((name) => ({ path: `item[0].${name}`, message: "the element occurs 2 times: the reader keeps its first text", fatal: false, lossy: true })));
  });

  it("gives the instant of each time with a zone, and a lossy problem for a different text", () => {
    const item = (time: string): string => `<item><title>T</title><pubDate>${time}</pubDate></item>`;
    const read = readFeed(rss(["Wed, 30 Dec 2026 10:00:00 +0100", "2026-12-30T10:00:00Z", "Wed, 30 Dec 2026 10:00:00", "31 Feb 2026 10:00:00 GMT", "Flight 370", "Wed, 30 Dec 2026 10:00:00 CET"].map(item).join("")));
    expect(entriesOf(read).map((entry) => entry.time)).toEqual([Date.UTC(2026, 11, 30, 9), Date.UTC(2026, 11, 30, 10), undefined, undefined, undefined, undefined]);
    expect(read.ok ? read.problems.map((problem) => [problem.path, problem.lossy]) : []).toEqual([2, 3, 4, 5].map((index) => [`item[${String(index)}].pubDate`, true]));
    expect(read.ok ? read.problems[2]?.message : "").toBe('the text "Flight 370" is not a time with a zone');
  });

  it("reads a zone that the caller names, in capital or small letters", () => {
    const at = (time: string, zones?: Readonly<Record<string, number>>) => entriesOf(readFeed(rss(`<item><pubDate>${time}</pubDate></item>`), zones === undefined ? undefined : { zones }))[0]?.time;
    expect(at("Wed, 30 Dec 2026 10:00:00 CET", { CET: 60 })).toBe(Date.UTC(2026, 11, 30, 9));
    expect(at("Wed, 30 Dec 2026 10:00:00 cet", { CET: 60 })).toBe(Date.UTC(2026, 11, 30, 9));
    expect(at("Wed, 30 Dec 2026 10:00:00 NPT", { NPT: 345 })).toBe(Date.UTC(2026, 11, 30, 4, 15));
    expect(at("Wed, 30 Dec 2026 10:00:00 XYZ", { CET: 60 })).toBeUndefined();
    expect(at("soon", { SOON: 60 })).toBeUndefined();
    expect(at("Wed, 30 Dec 2026 10:00:00 constructor", { CET: 60 })).toBeUndefined();
  });

  it("reads the numeric references of a text", () => {
    expect(entriesOf(readFeed(rss("<item><title>It&#8217;s &#x26; done</title></item>")))[0]?.title).toBe("It’s & done");
  });

  // After a wanted change, `vitest run -u src/feed.test.ts` writes the expected answers again.
  it.each(["dwd-en.atom.xml", "geonet-quake.atom.xml", "nu-gov-en.rss.xml"])("gives the expected full answer for the recorded feed %s", async (name) => {
    await expect(`${JSON.stringify(readFeed(fixture(name)), undefined, 2)}\n`).toMatchFileSnapshot(`../fixtures/expected/${name}.json`);
  });

  it("does not throw for any text", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        expect(typeof readFeed(text).ok).toBe("boolean");
      }),
    );
  });
});

describe("openFeed", () => {
  const notes = (xml: string): unknown => {
    const open = openFeed(xml);
    return open.ok ? [open.format, open.nodes.length, open.problems.list.map(({ path, message, lossy }) => [path, message, lossy])] : open;
  };

  it("gives the format and the items of a feed, and a note for a namespace or a version that it does not know", () => {
    expect(notes(`<feed xmlns="${ATOM_NAMESPACE}"><entry/><entry/></feed>`)).toEqual(["atom", 2, []]);
    expect(notes("<feed/>")).toEqual(["atom", 0, [["feed", "the namespace of the feed is absent, not the namespace of Atom 1.0", undefined]]]);
    expect(notes(`<feed xmlns="urn:x"><entry/></feed>`)).toEqual(["atom", 1, [["feed", "the namespace of the feed is urn:x, not the namespace of Atom 1.0", undefined]]]);
    expect(notes("<rss><channel><item/></channel></rss>")).toEqual(["rss", 1, [["rss", "the version of RSS is absent, not 2.0", undefined]]]);
    expect(notes(`<rdf:RDF xmlns="urn:x"><channel><title>t</title></channel><item/></rdf:RDF>`)).toEqual([
      "rss",
      1,
      [["rdf:RDF", "the feed is RDF with the namespace urn:x, not the namespace of RSS 1.0", undefined]],
    ]);
  });

  it("keeps the first of two channels, with a lossy problem, and does not tell that there is no channel", () => {
    const lossy = (path: string) => [path, "the element has 2 channels: the reader keeps the first one", true];
    expect(notes(`<rss version="2.0"><channel><item/></channel><channel><item/><item/></channel></rss>`)).toEqual(["rss", 1, [lossy("rss")]]);
    expect(notes(`<rdf:RDF xmlns="http://purl.org/rss/1.0/"><channel><title>a</title></channel><channel/><item/></rdf:RDF>`)).toEqual(["rss", 1, [lossy("rdf:RDF"), ["rdf:RDF", "the feed is RSS 1.0", undefined]]]);
  });

  it("gives the reason of each refusal", () => {
    expect(notes("<html/>")).toEqual({ ok: false, reason: "the root element is html, not rss, rdf:RDF or an Atom feed", malformed: false });
    expect(notes(`<?xml version="1.0"?><html/>`)).toEqual({ ok: false, reason: "the root element is html, not rss, rdf:RDF or an Atom feed", malformed: false });
    expect(notes(`<rss version="2.0"/>`)).toEqual({ ok: false, reason: "the rss element has no channel", malformed: false });
    expect(notes("<rdf:RDF/>")).toEqual({ ok: false, reason: "the rdf:RDF element has no channel", malformed: false });
  });
});

describe("the parts of a feed element", () => {
  const entry = (links: string): Record<string, unknown> => {
    const open = openFeed(`<feed xmlns="${ATOM_NAMESPACE}"><entry>${links}</entry></feed>`);
    return (open.ok ? open.nodes[0] : undefined) as Record<string, unknown>;
  };
  const LINKS = `<link rel="self" href="urn:self"/><link href="urn:page"/><link rel="enclosure" type="application/x" href="urn:x"/><link type="application/x"/>`;

  it("give the link of the wanted media type, else the alternate link", () => {
    expect(atomLink(entry(LINKS))).toBe("urn:page");
    expect(atomLink(entry(LINKS), "application/x")).toBe("urn:x");
    expect(atomLink(entry(LINKS), "application/y")).toBe("urn:page");
    expect(atomLink(entry(`<link rel="alternate" href="urn:alternate"/>`))).toBe("urn:alternate");
    expect(atomLink(entry(`<link rel="self" href="urn:self"/>`))).toBeUndefined();
    expect(atomLink(entry("<title>x</title>"))).toBeUndefined();
  });

  it("compare a media type with no case and with no parameters", () => {
    expect(atomLink(entry(`<link href="urn:page"/><link type="Application/CAP+xml; charset=utf-8" href="urn:cap"/>`), "application/cap+xml")).toBe("urn:cap");
    expect([hasMediaType({ "@_type": "text/html" }, "text/htm"), hasMediaType({}, "text/html"), hasMediaType("text/html", "text/html")]).toEqual([false, false, false]);
  });

  it("give a list, a text and an attribute, and nothing for a value of a different form", () => {
    expect([listOf(undefined), listOf("a"), listOf(["a", "b"])]).toEqual([[], ["a"], ["a", "b"]]);
    const link = listOf(entry(`<link rel="self">x</link>`)["link"])[0];
    expect([nodeText(link), attributeOf(link, "rel"), attributeOf(link, "href"), attributeOf("x", "rel")]).toEqual(["x", "self", undefined, undefined]);
    expect([nodeText(undefined), nodeText("a")]).toEqual([undefined, "a"]);
  });
});

describe("the forms of a feed", () => {
  const ENTRY = '<entry><id>urn:1</id><title type="html">A <b>b</b></title><updated>2026-12-30T10:00:00Z</updated><link href="urn:page"/></entry>';
  const prefixed = (text: string): string => text.replace(/<(\/?)(feed|entry|id|title|updated|link)\b/g, "<$1atom:$2").replace('xmlns="', 'xmlns:atom="');

  it("reads an Atom feed with a prefix as the same feed with no prefix", () => {
    const text = `<feed xmlns="${ATOM_NAMESPACE}"><title>T</title>${ENTRY}</feed>`;
    const read = readFeed(text);
    expect(read).toMatchObject({ ok: true, title: "T", entries: [{ id: "urn:1", title: "A b", link: "urn:page" }], problems: [] });
    expect(readFeed(prefixed(text))).toEqual(read);
  });

  it("does not read a root with the prefix of a different namespace as an Atom feed", () => {
    expect(readFeed('<x:feed xmlns:x="urn:x"/>')).toEqual({ ok: false, reason: "the root element is x:feed, not rss, rdf:RDF or an Atom feed", malformed: false });
  });

  it("keeps the blank between a text and a CDATA section, and gives no text for an element with blanks only", () => {
    const [entry] = entriesOf(readFeed(rss("<item><title>Storm <![CDATA[over Kansas]]></title><description> \n </description></item>")));
    expect(entry).toEqual({ title: "Storm over Kansas" });
  });

  it("gives the elements of each item with its key, and only notes for the faults of the key", () => {
    const text = rss("<item><guid>g</guid><pubDate>soon</pubDate><link>urn:a</link></item><item/>");
    const open = openFeed(text);
    if (!open.ok) throw new Error(open.reason);
    const elements = feedElements(text, open);
    expect(elements.map(({ path, key }) => [path, key])).toEqual([["item[0]", { id: "g", updated: "soon" }]]);
    expect(nodeText(listOf(elements[0]?.node["link"])[0])).toBe("urn:a");
    expect(open.problems.list).toEqual([
      { path: "item[1]", message: "the item is empty", fatal: false, lossy: true },
      { path: "item[0].pubDate", message: 'the text "soon" is not a time with a zone', fatal: false },
    ]);
  });
});
