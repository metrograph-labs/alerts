import { readFileSync } from "node:fs";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readCap, type CapAlert, type CapRead } from "./read.ts";

/** Two FEMA IPAWS copies of one NWS flash flood warning in Texas: the first message and its update. */
const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
const FIRST = fixture("pairs/kewx-ff-w-0108-new.ipaws.xml");
const UPDATE = fixture("pairs/kewx-ff-w-0108-ext.ipaws.xml");

const CAP = 'xmlns="urn:oasis:names:tc:emergency:cap:1.2"';

/** This function gives the alert of a read, and fails the test for a text that the reader refused. */
function alertOf(read: CapRead): CapAlert {
  if (!read.ok) throw new Error(read.reason);
  return read.alert;
}

/** A small message with the required elements only, and the elements of the test in the info block. */
const message = (alert: string, info = ""): string =>
  `<alert ${CAP}><identifier>T-1</identifier><sender>test@example.org</sender><sent>2026-11-08T13:23:00-06:00</sent>` +
  `<status>Test</status><msgType>Alert</msgType><scope>Public</scope>${alert}` +
  `<info><category>Met</category><event>Test</event><urgency>Unknown</urgency><severity>Unknown</severity>` +
  `<certainty>Unknown</certainty>${info}</info></alert>`;

describe("readCap", () => {
  it("reads the elements of an IPAWS message, with no problem", () => {
    const read = readCap(FIRST);
    expect(read.ok && read.problems).toEqual([]);
    const alert = alertOf(read);
    expect(alert).toMatchObject({
      version: "1.2",
      identifier: "urn:oid:2.49.0.1.840.0.01008b96dac39f7a04ddcc53eb85874a9b3b68cb.001.1.IPAWS",
      sender: "w-nws.webmaster@noaa.gov",
      sent: "2026-11-08T13:23:00-06:00",
      status: "Actual",
      msgType: "Alert",
      scope: "Public",
      codes: ["IPAWSv1.0"],
      references: [],
    });
    expect(alert.infos.map((info) => info.language)).toEqual(["en-US", "es-US"]);
    const [english] = alert.infos;
    expect(english).toMatchObject({
      categories: ["Met"],
      event: "Flash Flood Warning",
      responseTypes: ["Avoid"],
      urgency: "Immediate",
      severity: "Severe",
      certainty: "Likely",
      senderName: "NWS Austin/San Antonio TX",
    });
    expect(english?.eventCodes).toContainEqual({ valueName: "SAME", value: "FFW" });
    expect(english?.parameters.find((pair) => pair.valueName === "VTEC")?.value).toBe("/O.NEW.KEWX.FF.W.0108.261108T1923Z-261109T0200Z/");
    expect(english?.areas).toHaveLength(1);
    expect(english?.areas[0]?.polygons[0]?.startsWith("30.29,-100.79 ")).toBe(true);
  });

  it("keeps each code as a text: a SAME code is not a number", () => {
    const area = alertOf(readCap(FIRST)).infos[0]?.areas[0];
    expect(area?.geocodes).toContainEqual({ valueName: "SAME", value: "048019" });
    expect(area?.geocodes).toContainEqual({ valueName: "UGC", value: "TXC019" });
  });

  it("reads the references of an update", () => {
    const alert = alertOf(readCap(UPDATE));
    expect(alert.msgType).toBe("Update");
    expect(alert.references).toEqual([
      {
        sender: "w-nws.webmaster@noaa.gov",
        identifier: "urn:oid:2.49.0.1.840.0.01008b96dac39f7a04ddcc53eb85874a9b3b68cb.001.1.IPAWS",
        sent: "2026-11-08T13:23:00-06:00",
      },
    ]);
  });

  it("refuses each cut of a message, and never gives a part as a whole message", () => {
    for (const end of [0, 1, 40, FIRST.indexOf("<info>"), FIRST.indexOf("<Signature"), FIRST.length - 1]) {
      expect(readCap(FIRST.slice(0, end)).ok, `a text of ${String(end)} characters`).toBe(false);
    }
  });

  it("refuses a text with a DOCTYPE", () => {
    const read = readCap(`<!DOCTYPE alert [<!ENTITY x "y">]>${message("")}`);
    expect(read).toEqual({ ok: false, reason: "the text has a DOCTYPE: a CAP message has no DTD" });
  });

  it("refuses a text on which the XML parser throws, and does not throw for any text", () => {
    // The validator of fast-xml-parser accepts these texts, and its parser throws on them. The second text has a CAP root.
    expect(readCap("<:/")).toEqual({ ok: false, reason: "the root element is absent, not a CAP alert" });
    expect(readCap(`<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><:/</alert>`)).toMatchObject({ ok: false });
    fc.assert(
      fc.property(fc.string(), (text) => {
        expect(typeof readCap(text).ok).toBe("boolean");
      }),
    );
  });

  it("refuses a root element that is not an alert, and a namespace that is not CAP", () => {
    expect(readCap("<html><body>maintenance</body></html>")).toMatchObject({ ok: false });
    expect(readCap(message("").replace(CAP, 'xmlns="urn:example:other"'))).toEqual({
      ok: false,
      reason: 'the namespace "urn:example:other" is not CAP 1.1 or CAP 1.2',
    });
    expect(readCap(message("").replace(CAP, 'xmlns="constructor"'))).toMatchObject({ ok: false });
  });

  it("reads CAP 1.1 and an alert with a prefix", () => {
    expect(alertOf(readCap(message("").replace(":cap:1.2", ":cap:1.1"))).version).toBe("1.1");
    const prefixed = '<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2"><cap:identifier>P-1</cap:identifier></cap:alert>';
    const read = readCap(prefixed);
    expect(alertOf(read).identifier).toBe("P-1");
  });

  it("gives a note for an alert with no namespace, and takes CAP 1.2", () => {
    const read = readCap(message("").replace(` ${CAP}`, ""));
    expect(alertOf(read).version).toBe("1.2");
    expect(read.ok && read.problems).toContainEqual({
      path: "",
      message: "the alert does not declare its namespace: the reader takes CAP 1.2",
      fatal: false,
    });
  });

  it("gives a lossy problem for each absent required element, and a note for each unknown element", () => {
    const read = readCap(`<alert ${CAP}><identifier>T-2</identifier><colour>red</colour><info><event>Test</event></info></alert>`);
    const lossy = read.ok ? read.problems.filter((problem) => problem.lossy === true).map((problem) => problem.path) : [];
    const notes = read.ok ? read.problems.filter((problem) => problem.lossy !== true && !problem.fatal).map((problem) => problem.path) : [];
    expect(lossy).toEqual(expect.arrayContaining(["sender", "sent", "scope", "info[0].category", "info[0].urgency"]));
    expect(notes).toEqual(["colour"]);
    expect(alertOf(read).sent).toBe("");
  });

  it("gives en-US as the language of an info block with no language", () => {
    expect(alertOf(readCap(message(""))).infos[0]?.language).toBe("en-US");
  });

  it("splits the addresses and the incidents, with quotes for an item with spaces", () => {
    const alert = alertOf(readCap(message('<addresses>one "two three"</addresses><incidents>A-1 "Big Fire"</incidents>')));
    expect(alert.addresses).toEqual(["one", "two three"]);
    expect(alert.incidents).toEqual(["A-1", "Big Fire"]);
  });

  it("gives a problem for a reference that is not three parts", () => {
    const read = readCap(message("<references>test@example.org,T-0 bad</references>"));
    expect(alertOf(read).references).toEqual([]);
    expect(read.ok && read.problems.map((problem) => problem.path)).toEqual(["references", "references"]);
  });

  it("reads the entities of XML, and no other entity", () => {
    const info = alertOf(readCap(message("", "<headline>Rain &amp; wind &lt;now&gt; &#169;</headline>"))).infos[0];
    expect(info?.headline).toBe("Rain & wind <now> ©");
    const hex = alertOf(readCap(message("", "<headline>It&#x27;s &quot;near&quot; &apos;here&apos;</headline>"))).infos[0];
    expect(hex?.headline).toBe(`It's "near" 'here'`);
    // An HTML entity is not an entity of XML, so the reader keeps its text as written.
    const html = alertOf(readCap(message("", "<headline>a&nbsp;b &copy;</headline>"))).infos[0];
    expect(html?.headline).toBe("a&nbsp;b &copy;");
  });

  it("reads the areas, the circles and the resources", () => {
    const info = alertOf(
      readCap(
        message(
          "",
          "<resource><resourceDesc>map</resourceDesc><mimeType>image/png</mimeType><uri>https://example.org/map.png</uri><derefUri>AAAA</derefUri></resource>" +
            "<area><areaDesc>A circle</areaDesc><circle>32.9,-97.0 10</circle><altitude>100</altitude></area>",
        ),
      ),
    ).infos[0];
    expect(info?.resources).toEqual([{ resourceDesc: "map", mimeType: "image/png", uri: "https://example.org/map.png" }]);
    expect(info?.areas).toEqual([{ index: 0, areaDesc: "A circle", polygons: [], circles: ["32.9,-97.0 10"], geocodes: [], altitude: "100" }]);
  });
});

describe("the small faults of a message", () => {
  const problemsOf = (read: CapRead) => (read.ok ? read.problems : []);

  it("takes the first of two equal elements, and tells it with one lossy problem", () => {
    const read = readCap(message("<sender>second@example.org</sender>", "<severity>Extreme</severity><headline>one</headline><headline>two</headline>"));
    expect(alertOf(read)).toMatchObject({ sender: "test@example.org", infos: [{ severity: "Unknown", headline: "one" }] });
    const text = "the element occurs 2 times: the reader takes the first one";
    expect(problemsOf(read)).toEqual(["sender", "info[0].severity", "info[0].headline"].map((path) => ({ path, message: text, fatal: false, lossy: true })));
  });

  it("does not join an element of another namespace to an element of CAP", () => {
    const read = readCap(message("", '<x:severity xmlns:x="urn:example:x">9</x:severity>'));
    expect(alertOf(read).infos[0]?.severity).toBe("Unknown");
    expect(problemsOf(read)).toEqual([{ path: "info[0].x:severity", message: "the reader does not know this element", fatal: false }]);
  });

  it("reads an element whose prefix has the namespace of CAP, and does not read a signature with a prefix", () => {
    const signature = '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:Object><note>x</note></ds:Object></ds:Signature>';
    const read = readCap(message(`<c:note xmlns:c="urn:oasis:names:tc:emergency:cap:1.2">n</c:note>${signature}`));
    expect(alertOf(read).note).toBe("n");
    expect(problemsOf(read)).toEqual([]);
  });

  it("tells an empty element, and keeps the index of the document for the elements after it", () => {
    const read = readCap(message("", "<area/><area><areaDesc>second</areaDesc></area>").replace("<info>", "<info> </info><info>").replace("<scope>Public</scope>", "<scope> </scope>"));
    expect(alertOf(read).infos.map((info) => [info.index, info.areas.map((area) => [area.index, area.areaDesc])])).toEqual([[1, [[1, "second"]]]]);
    expect(problemsOf(read)).toEqual(["scope", "info[0]", "info[1].area[0]"].map((path) => ({ path, message: "the element is empty", fatal: false, lossy: true })));
  });

  it("keeps the blanks at the border of a CDATA section", () => {
    const info = alertOf(readCap(message("", "<description> Move to <![CDATA[ higher ground ]]> now </description><event/>".replace("<event/>", "")))).infos[0];
    expect(info?.description).toBe("Move to  higher ground  now");
  });

  it("gives a lossy problem for a lapse that changes a value, and a note for a lapse that does not", () => {
    const of = (text: string) => problemsOf(readCap(message("", `<headline>${text}</headline>`))).map(({ path, message: one, lossy }) => [path, one, lossy === true]);
    expect(of("a&nbsp;b &copy; &nbsp;")).toEqual([["", "the text has an entity with no declaration: nbsp, copy", true]]);
    expect(of("a&#0;b")).toEqual([["", "the text has a character that XML does not permit", true]]);
    expect(of("a]]>b")).toEqual([["", "the text has the characters ]]> outside a CDATA section", false]]);
    expect(of("a &amp; b &#xA9; <![CDATA[&nbsp; &#0;]]>")).toEqual([]);
  });

  it("reads a message in the same way after any other message", () => {
    const text = fc.constantFrom("a", "&#x85;", "&#x1;", "&#169;", "&amp;", "&nbsp;", " b ");
    const body = fc.tuple(fc.constantFrom("", '<?xml version="1.0"?>', '<?xml version="1.1"?>'), fc.array(text, { maxLength: 4 })).map(([head, parts]) => `${head}${message("", `<headline>${parts.join("")}</headline>`)}`);
    fc.assert(
      fc.property(body, body, (first, second) => {
        const alone = readCap(second);
        readCap(first);
        expect(readCap(second)).toEqual(alone);
      }),
      { examples: [[`<?xml version="1.1"?>${message("")}`, message("", "<headline>a&#x1;b</headline>")]] },
    );
  });

  it("gives each element of a complete message, and a note for an unknown element at each level", () => {
    const pair = (name: string, value: string) => `<${name}><valueName>${value}</valueName><value>1</value><more/></${name}>`;
    const read = readCap(
      `<alert ${CAP}><identifier>C-1</identifier><sender>s@example.org</sender><sent>2026-11-08T13:23:00-06:00</sent><status>Actual</status><msgType>Alert</msgType>` +
        "<source>desk</source><scope>Restricted</scope><restriction>staff</restriction><addresses>one</addresses><code>c1</code><code>c2</code><note>n</note>" +
        "<references>s@example.org,C-0,2026-11-08T13:00:00-06:00</references><incidents>fire</incidents><extra1/>" +
        "<info><language>en-US</language><category>Met</category><event>Test</event><responseType>Monitor</responseType><urgency>Future</urgency><severity>Minor</severity><certainty>Likely</certainty>" +
        `<audience>all</audience>${pair("eventCode", "E")}<effective>t1</effective><onset>t2</onset><expires>t3</expires><senderName>Desk</senderName><headline>h</headline><description>d</description>` +
        `<instruction>i</instruction><web>https://example.org</web><contact>c</contact>${pair("parameter", "P")}<extra2/>` +
        "<resource><resourceDesc>map</resourceDesc><mimeType>image/png</mimeType><size>9</size><uri>u</uri><derefUri>AA</derefUri><digest>dd</digest><extra3/></resource>" +
        `<area><areaDesc>A</areaDesc><polygon>p1</polygon><circle>c1</circle>${pair("geocode", "G")}<altitude>1</altitude><ceiling>2</ceiling><extra4/></area></info></alert>`,
    );
    const one = (valueName: string) => [{ valueName, value: "1" }];
    expect(read).toEqual({
      ok: true,
      alert: {
        version: "1.2", identifier: "C-1", sender: "s@example.org", sent: "2026-11-08T13:23:00-06:00", status: "Actual", msgType: "Alert", source: "desk", scope: "Restricted", restriction: "staff",
        addresses: ["one"], codes: ["c1", "c2"], note: "n", references: [{ sender: "s@example.org", identifier: "C-0", sent: "2026-11-08T13:00:00-06:00" }], incidents: ["fire"],
        infos: [
          {
            index: 0, language: "en-US", categories: ["Met"], event: "Test", responseTypes: ["Monitor"], urgency: "Future", severity: "Minor", certainty: "Likely", audience: "all", eventCodes: one("E"),
            effective: "t1", onset: "t2", expires: "t3", senderName: "Desk", headline: "h", description: "d", instruction: "i", web: "https://example.org", contact: "c", parameters: one("P"),
            resources: [{ resourceDesc: "map", mimeType: "image/png", size: "9", uri: "u", digest: "dd" }],
            areas: [{ index: 0, areaDesc: "A", polygons: ["p1"], circles: ["c1"], geocodes: one("G"), altitude: "1", ceiling: "2" }],
          },
        ],
      },
      problems: ["extra1", "info[0].extra2", "info[0].eventCode[0].more", "info[0].parameter[0].more", "info[0].resource[0].extra3", "info[0].area[0].extra4", "info[0].area[0].geocode[0].more"].map((path) => ({
        path,
        message: "the reader does not know this element",
        fatal: false,
      })),
    });
  });
});
