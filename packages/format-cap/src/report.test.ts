import { readFileSync } from "node:fs";
import { CAP_MESSAGE_SYSTEM, CAP_REFERENCE_SENDERS_PARAMETER, CAP_SENDER_PARAMETER, capSenderMark, incidents, normalize, Problems, reportId, reportSchema, type Observation, type ObservationId, type Report, type SourceId } from "@mark1russell7/alerts";
import { DEFAULT_END_PARAMETER, eventSpan } from "@mark1russell7/alerts-format-nws";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_LANGUAGES } from "./info.ts";
import { OET_TERMS } from "./kinds.ts";
import { NWS_PROFILE, type CapProfile } from "./profile.ts";
import { readCap } from "./read.ts";
import { capReports, mapCap, type CapReportOptions } from "./report.ts";

const SOURCE = "test-cap" as SourceId;
const OPTIONS: CapReportOptions = { source: SOURCE, origin: "nws", keyed: true, languages: DEFAULT_LANGUAGES, region: ["US"], profile: NWS_PROFILE };
const SENT = "2026-11-15T12:00:00-00:00";
const SENT_MS = Date.parse(SENT);
const SENDER = "alerts@example.org";
const MARK = capSenderMark(SENDER)!;

/** One info block of a made-up message. The places are public zones of a Kansas office. */
interface Block {
  readonly event: string;
  readonly severity: string;
  readonly area: string;
  readonly ugc: string;
  readonly vtec?: string;
  readonly language?: string;
  readonly expires?: string;
}

const blockText = (block: Block): string =>
  `<info>${block.language === undefined ? "" : `<language>${block.language}</language>`}<category>Met</category><event>${block.event}</event>` +
  `<urgency>Expected</urgency><severity>${block.severity}</severity><certainty>Likely</certainty>` +
  `${block.expires === undefined ? "" : `<expires>${block.expires}</expires>`}` +
  `${block.vtec === undefined ? "" : `<parameter><valueName>VTEC</valueName><value>${block.vtec}</value></parameter>`}` +
  `<area><areaDesc>${block.area}</areaDesc><geocode><valueName>UGC</valueName><value>${block.ugc}</value></geocode></area></info>`;

const messageText = (identifier: string, blocks: readonly Block[], sent = SENT, head = "<msgType>Alert</msgType>"): string =>
  `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${identifier}</identifier><sender>alerts@example.org</sender><sent>${sent}</sent>` +
  `<status>Actual</status>${head}<scope>Public</scope>${blocks.map(blockText).join("")}</alert>`;

/** A warning, an advisory and a watch in one message, as a tsunami center of the NWS sends them. */
const THREE: readonly Block[] = [
  { event: "Winter Storm Warning", severity: "Severe", area: "Zone A", ugc: "KSZ083", vtec: "/O.NEW.KICT.WS.W.0005.261115T1200Z-261116T1200Z/" },
  { event: "Winter Weather Advisory", severity: "Minor", area: "Zone B", ugc: "KSZ082", vtec: "/O.NEW.KICT.WW.Y.0009.261115T1200Z-261116T1200Z/" },
  { event: "Winter Storm Watch", severity: "Moderate", area: "Zone C", ugc: "KSZ081", vtec: "/O.NEW.KICT.WS.A.0006.261116T0000Z-261117T0000Z/" },
];

const observe = (body: string): Observation => ({
  id: `observation-${String(body.length)}` as ObservationId,
  source: SOURCE,
  fetched: SENT_MS + 60_000,
  contentType: "application/xml",
  body,
  transport: { url: "https://cap.test/alerts", status: 200, latency: 0 },
});

/** This function maps one CAP text with the options, and gives the reports and the problems. */
function mapText(body: string, options: CapReportOptions = OPTIONS): { reports: Report[]; problems: Problems } {
  const read = readCap(body);
  if (!read.ok) throw new Error(`the test message is not CAP: ${read.reason}`);
  const problems = new Problems();
  return { reports: capReports(read.alert, observe(body), options, problems), problems };
}

const codesOf = (report: Report): string[] => report.areas.flatMap((area) => (area.type === "code" ? [`${area.system}:${area.code}`] : []));

describe("the reports of one CAP message", () => {
  it("gives no report for a message with a scope other than Public, and a note that does not change the health (AL-92)", () => {
    for (const scope of ["Private", "Restricted"]) {
      const { reports, problems } = mapText(messageText("TEST-S", THREE).replace("<scope>Public</scope>", `<scope>${scope}</scope>`));
      expect(reports).toEqual([]);
      expect(problems.list).toEqual([{ path: "scope", message: expect.stringContaining(JSON.stringify(scope)), fatal: false, skipped: true }]);
    }
    expect(mapText(messageText("TEST-S", THREE).replace("<scope>Public</scope>", "<scope>public</scope>")).reports).toHaveLength(3);
  });

  it("maps the Public message of a fetch with one Restricted message, and counts no fatal and no lossy problem (AL-92)", () => {
    const restricted = mapText(messageText("TEST-R", THREE).replace("<scope>Public</scope>", "<scope>Restricted</scope>"));
    const open = mapText(messageText("TEST-P", THREE));
    expect([...restricted.reports, ...open.reports].map((report) => report.key)).toEqual(["TEST-P", "TEST-P", "TEST-P"]);
    // A fetch sums these two counts of each message. With 0 and 0, the health of the source stays as it is.
    expect(restricted.problems.fatal + open.problems.fatal).toBe(0);
    expect(restricted.problems.lossy + open.problems.lossy).toBe(0);
    expect([...restricted.problems.list, ...open.problems.list].filter((problem) => problem.skipped === true).map((problem) => problem.path)).toEqual(["scope"]);
  });

  it("gives one report for each block, with the key of the message and the part of the block in its id", () => {
    const { reports, problems } = mapText(messageText("TEST-3", THREE));
    expect(problems.fatal + problems.lossy).toBe(0);
    expect(reports.map((report) => report.key)).toEqual(["TEST-3", "TEST-3", "TEST-3"]);
    expect(reports.map((report) => report.id)).toEqual([0, 1, 2].map((index) => reportId({ source: SOURCE, key: "TEST-3", sent: SENT_MS, sender: MARK, part: `info[${String(index)}]` })));
    expect(reports.map(codesOf)).toEqual([["ugc:KSZ083"], ["ugc:KSZ082"], ["ugc:KSZ081"]]);
    expect(reports.map((report) => report.areaText)).toEqual(["Zone A", "Zone B", "Zone C"]);
    expect(reports.map((report) => report.severity)).toEqual(["severe", "minor", "moderate"]);
    // Each block has its own VTEC and its own part, so each report has its own two correlation keys.
    expect(reports.map((report) => report.correlation.map((key) => key.system))).toEqual([0, 1, 2].map(() => ["vtec", CAP_MESSAGE_SYSTEM]));
    expect(new Set(reports.flatMap((report) => report.correlation.map((key) => key.id))).size).toBe(6);
    // Keyed areas: each area has the path of its own block.
    expect(reports.map((report) => report.areas.map((area) => (area.type === "place" ? "" : area.block)))).toEqual([["info[0].area[0]"], ["info[1].area[0]"], ["info[2].area[0]"]]);
  });

  it("joins the blocks of a message in one incident with one line for each block, and a later reference ends each block", () => {
    const { reports } = mapText(messageText("TEST-3", THREE));
    const at = SENT_MS + 3_600_000;
    const [incident, ...others] = incidents(normalize({ reports }), at);
    expect(others).toEqual([]);
    expect(incident?.live).toBe(true);
    expect(new Set(incident?.reports)).toEqual(new Set(reports.map((report) => report.id)));
    expect(incident?.lines?.map((line) => line.severity).sort()).toEqual(["minor", "moderate", "severe"]);

    const cancel = mapText(
      messageText(
        "TEST-4",
        [{ event: "Winter Weather Advisory", severity: "Minor", area: "Zone B", ugc: "KSZ082", vtec: "/O.CAN.KICT.WW.Y.0009.000000T0000Z-261116T1200Z/" }],
        "2026-11-15T12:30:00-00:00",
        `<msgType>Cancel</msgType><references>alerts@example.org,TEST-3,${SENT}</references>`,
      ),
    ).reports;
    expect(cancel).toHaveLength(1);
    const ended = incidents(normalize({ reports: [...reports, ...cancel] }), at);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.live).toBe(false);
  });

  it("keeps the id of a report with no part for a message of one block in the chosen language", () => {
    const blocks: Block[] = [{ ...THREE[0]!, language: "en-US" }, { ...THREE[1]!, language: "es-US" }];
    const { reports, problems } = mapText(messageText("TEST-1", blocks));
    expect(problems.fatal + problems.lossy).toBe(0);
    expect(reports.map((report) => report.id)).toEqual([reportId({ source: SOURCE, key: "TEST-1", sent: SENT_MS, sender: MARK })]);
  });

  it("gives the reports of the blocks of the chosen language only, in the order of the message", () => {
    const languages = fc.array(fc.constantFrom("en-US", "es-US"), { minLength: 1, maxLength: 6 });
    fc.assert(
      fc.property(languages, (order) => {
        const blocks = order.map((language, index): Block => ({ ...THREE[index % THREE.length]!, language }));
        const { reports } = mapText(messageText("TEST-P", blocks));
        const chosen = order.includes("en-US") ? "en-US" : "es-US";
        const indexes = order.flatMap((language, index) => (language === chosen ? [index] : []));
        const parts = indexes.map((index) => (indexes.length > 1 ? `info[${String(index)}]` : undefined));
        expect(reports.map((report) => report.id)).toEqual(parts.map((part) => reportId({ source: SOURCE, key: "TEST-P", sent: SENT_MS, sender: MARK, part })));
        expect(new Set(reports.map((report) => report.id)).size).toBe(indexes.length);
        expect(reports.every((report) => report.key === "TEST-P")).toBe(true);
      }),
    );
  });

  it("gives a note for an expires time before the sent time, and keeps the value", () => {
    const { reports, problems } = mapText(messageText("TEST-E", [{ ...THREE[1]!, expires: "2026-11-15T00:30:00-00:00" }]));
    expect(reports[0]?.expires).toBe(Date.parse("2026-11-15T00:30:00Z"));
    expect(problems.list).toEqual([{ path: "info[0].expires", message: "the expires time is before the sent time, so the report is not live", fatal: false }]);
  });

  it("gives no report and a skip for an alert with no info block (AL-251)", () => {
    const { reports, problems } = mapText(messageText("TEST-0", []));
    expect(reports).toEqual([]);
    expect(problems.list).toEqual([{ path: "info", message: expect.stringContaining('"Alert" has no info block'), fatal: false, skipped: true }]);
  });

  it("gives no problem for a cancel with references and no info block, and a skip for a cancel with no references", () => {
    const head = `<msgType>Cancel</msgType><references>alerts@example.org,TEST-3,${SENT}</references>`;
    const { reports, problems } = mapText(messageText("TEST-C0", [], "2026-11-15T12:30:00-00:00", head));
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ key: "TEST-C0", op: "cancel", references: ["TEST-3"], areas: [] });
    expect(problems.list).toEqual([]);
    const bare = mapText(messageText("TEST-C1", [], SENT, "<msgType>Cancel</msgType>"));
    expect(bare.reports).toEqual([]);
    expect(bare.problems.list.map((problem) => [problem.path, problem.skipped])).toEqual([["info", true]]);
  });

  it("ends the referenced incident in the merge for a cancel with no info block, as a cancel with info does", () => {
    const { reports } = mapText(messageText("TEST-3", THREE));
    const at = SENT_MS + 3_600_000;
    expect(incidents(normalize({ reports }), at).map((incident) => incident.live)).toEqual([true]);
    const cancel = mapText(
      messageText("TEST-C2", [], "2026-11-15T12:30:00-00:00", `<msgType>Cancel</msgType><references>alerts@example.org,TEST-3,${SENT}</references>`),
    ).reports;
    const ended = incidents(normalize({ reports: [...reports, ...cancel] }), at);
    expect(ended).toHaveLength(1);
    expect(ended[0]?.live).toBe(false);
  });

  it("gives no report for an acknowledgment, and a fatal problem for a message with no identifier", () => {
    expect(mapText(messageText("TEST-A", THREE, SENT, "<msgType>Ack</msgType>")).reports).toEqual([]);
    const { reports, problems } = mapText(messageText("", THREE));
    expect(reports).toEqual([]);
    expect(problems.fatal).toBe(1);
  });

  it("gives areas with no key when the areas are not keyed", () => {
    const { reports } = mapText(messageText("TEST-3", THREE), { ...OPTIONS, keyed: false });
    expect(reports.flatMap((report) => report.areas.map((area) => (area.type === "place" ? "" : area.block ?? "none")))).toEqual(["none", "none", "none"]);
  });
});

describe("the year of a VTEC event in a CAP message", () => {
  const block = (vtec: string): Block => ({ event: "Flood Warning", severity: "Severe", area: "Zone A", ugc: "KSC173", vtec });
  const FLOOD = block("/O.CON.KICT.FL.W.0005.000000T0000Z-270220T1200Z/");
  /** This function gives the VTEC keys of a message that refers to messages with these sent times. */
  const keysOf = (sent: string, earlier: readonly string[], one: Block = FLOOD): { ids: string[]; paths: string[] } => {
    const list = earlier.map((time, index) => `alerts@example.org,TEST-Y${String(index)},${time}`).join(" ");
    const { reports, problems } = mapText(messageText("TEST-Y", [one], sent).replace("</scope>", `</scope>${list === "" ? "" : `<references>${list}</references>`}`));
    return {
      ids: reports.flatMap((report) => report.correlation).filter((key) => key.system === "vtec").map((key) => key.id),
      paths: problems.list.filter((problem) => problem.lossy === true).map((problem) => problem.path),
    };
  };

  it("is the year of the oldest message that the message refers to", () => {
    const read = keysOf("2027-01-01T04:00:00-06:00", ["2027-01-01T01:00:00-06:00", "2026-12-31T10:00:00-06:00"]);
    expect(read).toEqual({ ids: ["KICT.FL.W.0005.2026"], paths: [] });
  });

  it("is not known when a message of the new year refers only to its last message", () => {
    // The copies of NWWS-OI and IPAWS refer to one earlier message, so the first message is possibly of the old year.
    expect(keysOf("2027-01-20T04:00:00-06:00", ["2027-01-19T10:00:00-06:00"]).ids).toEqual([]);
    expect(keysOf("2027-01-20T04:00:00-06:00", []).ids).toEqual([]);
  });

  it("is the year of the sent time for the first message of an event, also in the first hour of the year", () => {
    const first = block("/O.NEW.KICT.FL.W.0005.270101T0030Z-270102T1200Z/");
    expect(keysOf("2027-01-01T00:30:00-00:00", [], first).ids).toEqual(["KICT.FL.W.0005.2027"]);
  });

  it("tells of a reference with a time that is not a CAP time, and uses the other references", () => {
    const read = keysOf("2027-01-01T04:00:00-06:00", ["yesterday", "2026-12-31T10:00:00-06:00"]);
    expect(read).toEqual({ ids: ["KICT.FL.W.0005.2026"], paths: ["references"] });
  });
});

describe("the CAP messages with no info block (AL-251)", () => {
  const fixture = (name: string): string => readFileSync(new URL(`../fixtures/no-info/${name}.xml`, import.meta.url), "utf8");
  const advisory = (): Report[] => mapText(fixture("advisory")).reports;
  const at = Date.parse("2026-11-30T12:00:00Z");

  it("maps the advisory of the fixtures to one live incident", () => {
    const { reports, problems } = mapText(fixture("advisory"));
    expect(problems.list).toEqual([]);
    expect(reports.map(codesOf)).toEqual([["ugc:TXZ251"]]);
    expect(incidents(normalize({ reports }), at).map((incident) => incident.live)).toEqual([true]);
  });

  it("gives no report and a skip for an update with references and no info block", () => {
    const { reports, problems } = mapText(fixture("update"));
    // The health reads only the fatal and the lossy counts. A skip is no format change.
    expect(reports).toEqual([]);
    expect(problems.list).toEqual([{ path: "info", message: expect.stringContaining("the update has no info block"), fatal: false, skipped: true }]);
  });

  it("keeps the referenced advisory live in the merge after an update with no info block", () => {
    const merged = incidents(normalize({ reports: [...advisory(), ...mapText(fixture("update")).reports] }), at);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.live).toBe(true);
    expect(merged[0]?.areas.length).toBeGreaterThan(0);
  });

  it("maps a cancel with references and no info block to a cancel of the referenced report, with no problem", () => {
    const { reports, problems } = mapText(fixture("cancel"));
    expect(problems.list).toEqual([]);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ key: "TEST-TSU-3-0001", op: "cancel", references: ["TEST-TSU-1-0001"], areas: [] });
    const merged = incidents(normalize({ reports: [...advisory(), ...reports] }), at);
    expect(merged.map((incident) => incident.live)).toEqual([false]);
  });

  it("gives no report for an alert with no info block, and a skip that tells the cause and is no format change", () => {
    const { reports, problems } = mapText(fixture("alert"));
    expect(reports).toEqual([]);
    expect(problems.list).toEqual([
      { path: "info", message: 'the message of the type "Alert" has no info block, and it updates or cancels no earlier message, so the map gives no report', fatal: false, skipped: true },
    ]);
    expect(problems.fatal + problems.lossy).toBe(0);
  });
});

describe("the fire zones of a CAP message (AL-33)", () => {
  // A made-up Red Flag Warning for public zones of a Kansas office.
  const noVtec = (ugc: string): Block => ({ event: "Red Flag Warning", severity: "Severe", area: "Zone A", ugc });
  const redFlag = (ugc: string): Block => ({ ...noVtec(ugc), vtec: "/O.NEW.KICT.FW.W.0004.261118T1800Z-261119T0300Z/" });

  it("gives a fire zone code for a zone code of an alert with the VTEC phenomenon FW", () => {
    const { reports } = mapText(messageText("TEST-FW-1", [redFlag("KSZ083")]));
    expect(reports.map(codesOf)).toEqual([["ugc-fire:KSZ083"]]);
  });

  it("keeps a county code, a value of an unknown form and the codes of another phenomenon in the system ugc", () => {
    const codes = (block: Block): string[] => mapText(messageText("TEST-FW-2", [block])).reports.flatMap(codesOf);
    expect(codes(redFlag("KSC173"))).toEqual(["ugc:KSC173"]);
    expect(codes(redFlag("KS-Z-083"))).toEqual(["ugc:KS-Z-083", "source-region:US"]);
    expect(codes(noVtec("KSZ083"))).toEqual(["ugc:KSZ083"]);
    expect(codes({ ...redFlag("KSZ083"), event: "Wind Advisory", vtec: "/O.NEW.KICT.WI.Y.0004.261118T1800Z-261119T0300Z/" })).toEqual(["ugc:KSZ083"]);
  });
});

describe("an area with no readable form", () => {
  const base = messageText("TEST-AREA", [{ event: "Tornado Warning", severity: "Extreme", area: "Zone A", ugc: "KSZ083", expires: "2026-11-15T13:00:00-00:00" }]);
  const code = (value: string, name = "UGC"): string => `<geocode><valueName>${name}</valueName><value>${value}</value></geocode>`;
  const RING = "<polygon>37.6,-97.5 37.6,-97.2 37.8,-97.2 37.6,-97.5</polygon>";
  const BAD_RING = "<polygon>37.6,-97.5 no-point 37.8,-97.2 37.6,-97.5</polygon>";
  const withArea = (parts: string, head = "<msgType>Alert</msgType>"): string =>
    base.replace(/<geocode>.*<\/geocode>/, parts).replace("<msgType>Alert</msgType>", head);
  const regionOf = (body: string, options: CapReportOptions = { ...OPTIONS, region: ["US", "PR"] }): string[] =>
    mapText(body, options).reports.flatMap(codesOf).filter((one) => one.startsWith("source-region:"));
  const WIDE = ["source-region:US", "source-region:PR"];

  it.each([
    ["a polygon with a bad point", BAD_RING],
    ["a circle with no radius", "<circle>37.6,-97.5</circle>"],
    ["no shape and no code", ""],
    ["only a code of an unknown system", code("X", "OTHER")],
    ["a UGC code of an unknown form", code("KS-Z-083")],
    ["a good and a bad SAME code", code("020173", "SAME") + code("20173", "SAME")],
    ["one good and one bad polygon, with no code", RING + BAD_RING],
    ["a bad polygon and a bad code", BAD_RING + code("KSZ83")],
  ])("gives the region of the source and a lossy problem for %s", (_name, parts) => {
    expect(regionOf(withArea(parts))).toEqual(WIDE);
    const { reports, problems } = mapText(withArea(parts));
    expect(reports).toHaveLength(1);
    // The region has no block, so a readable shape of the alert does not decide for it.
    expect(reports[0]?.areas.at(-1)).toEqual({ type: "code", system: "source-region", code: "US" });
    expect(problems.list).toContainEqual({ path: "info[0].area[0]", message: expect.stringContaining("no readable form"), fatal: false, lossy: true });
  });

  it("gives the region of the source for an info block with no area element", () => {
    const body = base.replace(/<area>.*<\/area>/, "");
    expect(regionOf(body)).toEqual(WIDE);
    expect(mapText(body).problems.list).toContainEqual({ path: "info[0].area", message: expect.stringContaining("no readable form"), fatal: false, lossy: true });
  });

  it("does not give the region when the shapes or the codes of the area are readable", () => {
    for (const parts of [RING, code("KSZ083"), RING + code("KSZ083"), BAD_RING + code("KSZ083"), RING + code("X", "OTHER"), RING + code("KS-Z-083")]) expect(regionOf(withArea(parts))).toEqual([]);
  });

  it("gives the region for a bad code next to a shape when the area is the union of its parts", () => {
    expect(regionOf(withArea(RING + code("KS-Z-083")), { ...OPTIONS, keyed: false, region: ["US"] })).toEqual(["source-region:US"]);
  });

  it("does not let a readable polygon hide the codes when a second polygon is not readable", () => {
    const [report] = mapText(withArea(RING + BAD_RING + code("KSZ083"))).reports;
    expect(report?.areas.map((area) => (area.type === "place" ? "" : `${area.block ?? "none"} ${area.type}`))).toEqual(["info[0].area[0] polygon", "none code"]);
  });

  it("keeps the readable areas of the other elements", () => {
    const body = withArea(BAD_RING).replace("</info>", `<area><areaDesc>Zone B</areaDesc>${code("KSZ082")}</area></info>`);
    expect(mapText(body).reports.flatMap(codesOf)).toEqual(["ugc:KSZ082", "source-region:US"]);
  });

  it("does not give the region to a cancel, because a cancel warns nobody", () => {
    const { reports } = mapText(withArea(BAD_RING, `<msgType>Cancel</msgType><references>${SENDER},TEST-0,${SENT}</references>`));
    expect(reports.map((report) => [report.op, report.areas])).toEqual([["cancel", []]]);
  });
});

describe("the sender of a CAP message", () => {
  const SECOND = "second@example.net";
  const TORNADO: Block = { event: "Tornado Warning", severity: "Extreme", area: "Zone A", ugc: "KSZ083", expires: "2026-11-15T13:00:00-00:00" };
  const LATER = "2026-11-15T12:10:00-00:00";
  const from = (sender: string, text: string): string => text.replace(`<sender>${SENDER}</sender>`, `<sender>${sender}</sender>`);
  const cancelOf = (sender: string, reference: string, identifier: string): string =>
    from(sender, messageText(identifier, [], LATER, `<msgType>Cancel</msgType><references>${reference},100,${SENT}</references>`));
  const at = SENT_MS + 1_200_000;
  /** This function gives the sender of the alert of each live incident. */
  const live = (...bodies: readonly string[]): string[] => {
    const reports = bodies.flatMap((body) => mapText(body).reports);
    const senderOf = new Map(reports.filter((report) => report.op === "alert").map((report) => [report.id, report.sender]));
    return incidents(normalize({ reports }), at).flatMap((incident) => (incident.live ? incident.reports.flatMap((id) => senderOf.get(id) ?? []) : []));
  };

  it("gives two reports for the messages of two senders with one identifier and one sent time", () => {
    const first = messageText("100", [TORNADO]);
    expect(live(first, from(SECOND, first)).sort()).toEqual([SENDER, SECOND]);
  });

  it("does not end the alert of a second sender with a cancel of the same identifier", () => {
    const first = messageText("100", [TORNADO]);
    const second = from(SECOND, first);
    expect(live(first, second, cancelOf(SECOND, SECOND, "101"))).toEqual([SENDER]);
    expect(live(first, second, cancelOf(SENDER, SENDER, "101"))).toEqual([SECOND]);
  });

  it("ends the alert of another sender when the cancel names that sender in its reference", () => {
    const first = messageText("100", [TORNADO]);
    const second = from(SECOND, first);
    expect(live(first, second, cancelOf(SECOND, SENDER, "101"))).toEqual([SECOND]);
  });

  it("keeps a reference to a message of another sender with the identifier of the message itself", () => {
    const [report] = mapText(cancelOf(SECOND, SENDER, "100")).reports;
    expect(report?.references).toEqual(["100"]);
    expect(report?.parameters[CAP_SENDER_PARAMETER]).toEqual([capSenderMark(SECOND)]);
    expect(report?.parameters[CAP_REFERENCE_SENDERS_PARAMETER]).toEqual([MARK]);
    // A reference to the message itself is no reference. Such a cancel states nothing.
    expect(mapText(cancelOf(SENDER, SENDER, "100")).reports).toEqual([]);
  });

  it("writes the senders of the references only when one of them differs, and takes no mark from the message", () => {
    const own = mapText(cancelOf(SENDER, SENDER.toUpperCase(), "101")).reports[0];
    expect(own?.parameters).toEqual({ scope: ["Public"], [CAP_SENDER_PARAMETER]: [MARK] });
    const forged = messageText("100", [TORNADO]).replace("<area>", `<parameter><valueName>${CAP_SENDER_PARAMETER}</valueName><value>x</value></parameter><parameter><valueName>${CAP_REFERENCE_SENDERS_PARAMETER}</valueName><value>x</value></parameter><area>`);
    expect(mapText(forged).reports[0]?.parameters).toEqual({ scope: ["Public"], language: ["en-US"], [CAP_SENDER_PARAMETER]: [MARK] });
  });

  it("joins the form of a message from before the marks, and a cancel ends the two forms", () => {
    const [report] = mapText(messageText("100", [TORNADO])).reports;
    const { [CAP_SENDER_PARAMETER]: _mark, ...parameters } = report!.parameters;
    const old: Report = { ...report!, id: reportId({ source: SOURCE, key: "100", sent: SENT_MS }), parameters };
    expect(old.id).not.toBe(report!.id);
    expect(incidents(normalize({ reports: [old, report!] }), at)).toHaveLength(1);
    const cancel = mapText(cancelOf(SENDER, SENDER, "101")).reports;
    for (const alerts of [[old], [report!], [old, report!]]) {
      const merged = incidents(normalize({ reports: [...alerts, ...cancel] }), at);
      expect(merged.map((incident) => incident.live)).toEqual([false]);
    }
  });
});

describe("an alert with no expiry time", () => {
  const block = (event: string, extra: Partial<Block> = {}): Block => ({ event, severity: "Severe", area: "Zone A", ugc: "KSZ083", ...extra });
  const DAY = 86_400_000;
  const endOf = (one: Block, edit = (text: string): string => text): [number | undefined, readonly string[] | undefined] => {
    const [report] = mapText(edit(messageText("TEST-END", [one]))).reports;
    return [report?.expires, report?.parameters[DEFAULT_END_PARAMETER]];
  };

  it("ends after the longest time of its kind, from the sent time or the onset", () => {
    expect(endOf(block("Tornado Warning"))).toEqual([SENT_MS + eventSpan("TO"), ["kind"]]);
    expect(endOf(block("Flood Warning"))).toEqual([SENT_MS + eventSpan("FL"), ["kind"]]);
    expect(endOf(block("Tornado Warning"), (text) => text.replace("<severity>", "<onset>2026-11-17T12:00:00-00:00</onset><severity>"))).toEqual([SENT_MS + 2 * DAY + eventSpan("TO"), ["kind"]]);
  });

  it("ends at the end of its event when the message tells it", () => {
    expect(endOf(THREE[0]!)).toEqual([Date.parse("2026-11-16T12:00:00Z"), ["event"]]);
    const ending = "<parameter><valueName>eventEndingTime</valueName><value>2026-11-15T20:00:00-00:00</value></parameter>";
    expect(endOf(block("Tornado Warning"), (text) => text.replace("<area>", `${ending}<area>`))).toEqual([Date.parse("2026-11-15T20:00:00Z"), ["event"]]);
  });

  it("gets an end also when its expiry time is not a time, and keeps an expiry time of the message", () => {
    expect(endOf(block("Tornado Warning", { expires: "soon" }))).toEqual([SENT_MS + eventSpan("TO"), ["kind"]]);
    expect(endOf(block("Tornado Warning", { expires: "2026-11-15T13:00:00-00:00" }))).toEqual([Date.parse("2026-11-15T13:00:00Z"), undefined]);
  });

  it("is live before that end, and not after it. A note tells it and does not change the health", () => {
    const { reports, problems } = mapText(messageText("TEST-END", [block("Tornado Warning")]));
    const state = normalize({ reports });
    expect(incidents(state, SENT_MS + eventSpan("TO") - 1).map((incident) => incident.live)).toEqual([true]);
    expect(incidents(state, SENT_MS + eventSpan("TO")).map((incident) => incident.live)).toEqual([false]);
    expect(problems.list).toEqual([{ path: "info[0].expires", message: "the alert has no expiry time: the map uses the longest time of its kind", fatal: false }]);
  });
});

describe("the profile of an authority", () => {
  const code = (name: string, value: string): string => `<geocode><valueName>${name}</valueName><value>${value}</value></geocode>`;
  const withCodes = (...codes: readonly string[]): string =>
    messageText("TEST-P", [{ event: "Tornado Warning", severity: "Extreme", area: "Zone A", ugc: "KSZ083", expires: "2026-11-15T13:00:00-00:00" }]).replace(/<geocode>.*<\/geocode>/, codes.join(""));

  /** The codes of MeteoAlarm: the NUTS regions of the European Union and the codes of its own regions. */
  const EUROPE: CapProfile = {
    geocodes: [
      { name: "NUTS3", read: (one) => ({ codes: [{ system: "nuts3", code: one }], readable: /^[A-Z]{2}[0-9A-Z]{3}$/.test(one) }) },
      { name: "EMMA_ID", read: (one) => ({ codes: [{ system: "emma", code: one }], readable: /^[A-Z]{2}\d{3}$/.test(one) }) },
    ],
  };

  it("reads the region codes of a second authority from its profile, with no problem and no region of the source", () => {
    const { reports, problems } = mapText(withCodes(code("NUTS3", "FRK21"), code("EMMA_ID", "IT020")), { ...OPTIONS, profile: EUROPE });
    expect(reports.flatMap(codesOf)).toEqual(["nuts3:FRK21", "emma:IT020"]);
    expect(problems.list).toEqual([]);
  });

  it("compares the name of a region code with no case", () => {
    const { reports, problems } = mapText(withCodes(code("ugc", "ksz083"), code("Same", "020173")));
    expect(reports.flatMap(codesOf)).toEqual(["ugc:KSZ083", "same:020173"]);
    expect(problems.list).toEqual([]);
  });

  it("reads each code of a value with blanks between its codes", () => {
    const { reports, problems } = mapText(withCodes(code("SAME", " 020173 020015\n020079 "), code("UGC", "KSC173 KSC015")));
    expect(reports.flatMap(codesOf)).toEqual(["same:020173", "same:020015", "same:020079", "ugc:KSC173", "ugc:KSC015"]);
    expect(problems.list).toEqual([]);
    expect(mapText(withCodes(code("SAME", "020173 20015"))).problems.list[0]).toEqual({ path: "info[0].area[0].geocode", message: 'the value "20015" is not a SAME code', fatal: false, lossy: true });
  });

  it("keeps a code of an unknown system with the name of its value, and tells of the name", () => {
    const { reports, problems } = mapText(withCodes(code("NUTS3", "FRK21")));
    expect(reports[0]?.areas).toEqual([
      { type: "code", system: "nuts3", code: "FRK21", block: "info[0].area[0]" },
      { type: "code", system: "source-region", code: "US" },
    ]);
    expect(problems.list.map((problem) => problem.message)).toEqual(['the map function does not know the geocode "NUTS3"', expect.stringContaining("no readable form")]);
    expect(mapText(withCodes(code("NUTS3", "FRK21")), { ...OPTIONS, keyed: false }).reports[0]?.areas[0]).toEqual({ type: "code", system: "nuts3", code: "FRK21" });
  });

  it("does not take the region of the source from a message", () => {
    const { reports } = mapText(withCodes(code("source-region", "GB"), code(" ", "X"), code("OTHER", " "), code("UGC", "KSZ083")));
    expect(reports.flatMap(codesOf)).toEqual(["ugc:KSZ083"]);
  });

  it("reads the parameters of the NWS only with the profile of the NWS", () => {
    const parameters =
      "<parameter><valueName>VTEC</valueName><value>/O.NEW.KICT.TO.W.0005.261115T1200Z-261115T1300Z/</value></parameter><parameter><valueName>VTEC</valueName><value>no VTEC</value></parameter>" +
      "<parameter><valueName>NWSheadline</valueName><value>A TORNADO IS NEAR</value></parameter><parameter><valueName>eventEndingTime</valueName><value>2026-11-15T12:45:00-00:00</value></parameter>";
    const body = withCodes(code("UGC", "KSZ083")).replace("<area>", `${parameters}<area>`);
    const facts = ({ reports: [report], problems }: ReturnType<typeof mapText>) => [report?.correlation.map((key) => key.system), report?.headline, report?.ends, problems.list.map((problem) => problem.path)];
    expect(facts(mapText(body))).toEqual([["vtec", CAP_MESSAGE_SYSTEM], "A TORNADO IS NEAR", Date.parse("2026-11-15T12:45:00Z"), ["info[0].parameter.VTEC"]]);
    expect(facts(mapText(body, { ...OPTIONS, profile: { geocodes: NWS_PROFILE.geocodes } }))).toEqual([[CAP_MESSAGE_SYSTEM], "Tornado Warning", undefined, []]);
  });

  it("reads the kind from the NWS code, then from the SAME code, when the event has no known name", () => {
    const kindOf = (name: string, value: string): string | undefined =>
      mapText(withCodes(code("UGC", "KSZ083")).replace("<event>Tornado Warning</event>", "<event>Something</event>").replace("<area>", `<eventCode><valueName>${name}</valueName><value>${value}</value></eventCode><area>`)).reports[0]?.kind.code;
    const tornado = mapText(withCodes(code("UGC", "KSZ083"))).reports[0]?.kind.code;
    expect(tornado).toMatch(/tornado/);
    expect([kindOf("SAME", "TOR"), kindOf("NationalWeatherService", "TOW"), kindOf("NWS", "TOW")]).toEqual([tornado, tornado, tornado]);
    expect(kindOf("SAME", "XXX")).not.toBe(tornado);
  });

  it("joins only an operational VTEC event to its incident", () => {
    const systems = (type: string) => mapText(messageText("TEST-V", [{ ...THREE[0]!, vtec: THREE[0]!.vtec!.replace("/O.", `/${type}.`) }])).reports.flatMap((report) => report.correlation.map((key) => key.system));
    expect(systems("O")).toEqual(["vtec", CAP_MESSAGE_SYSTEM]);
    for (const type of ["T", "E", "X"]) expect(systems(type), type).toEqual([CAP_MESSAGE_SYSTEM]);
  });
});

describe("mapCap", () => {
  const body = messageText("TEST-M", [THREE[0]!]);

  it("gives the reports of the message, and the problems of the reader before the problems of the map", () => {
    const text = body.replace("<scope>", "<novel>1</novel><scope>").replace("KSZ083", "KS-Z-083");
    const result = mapCap(observe(text), OPTIONS);
    const { reports, problems } = mapText(text);
    expect(result.reports).toEqual(reports);
    const read = readCap(text);
    expect(read.ok && read.problems.length > 0 && problems.list.length > 0).toBe(true);
    expect(result.problems).toEqual([...(read.ok ? read.problems : []), ...problems.list]);
  });

  it("gives the options from the message", () => {
    const result = mapCap(observe(body), ({ sender }) => ({ source: SOURCE, origin: `of ${sender}`, keyed: false, region: ["US"], profile: NWS_PROFILE }));
    expect(result.reports[0]).toMatchObject({ origin: "of alerts@example.org", areas: [{ type: "code", system: "ugc", code: "KSZ083" }] });
  });

  it("gives a fatal problem for a body that is not a CAP message, and for an error of the options", () => {
    expect(mapCap(observe("<html/>"), OPTIONS)).toEqual({ reports: [], problems: [{ path: "", message: "the body is not a CAP message: the root element is \"html\", not a CAP alert", fatal: true }] });
    const failed = mapCap(observe(body), () => {
      throw new Error("no config");
    });
    expect(failed).toEqual({ reports: [], problems: [{ path: "", message: expect.stringContaining("no config"), fatal: true }] });
  });
});

describe("the small faults of the map", () => {
  const LF = { category: "Geo", event: "Landslide" };
  /** One message with the elements of its head, and with each text as the content of one info block after the necessary elements. */
  const text = (head: string, ...infos: readonly string[]): string =>
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>S-1</identifier><sender>${SENDER}</sender><sent>${SENT}</sent><status>Actual</status>${head.includes("<msgType>") ? "" : "<msgType>Alert</msgType>"}<scope>Public</scope>${head}` +
    infos.map((info) => `<info><category>${LF.category}</category>${info.includes("<event>") ? "" : `<event>${LF.event}</event>`}<urgency>Expected</urgency><severity>Minor</severity><certainty>Likely</certainty><expires>2099-01-01T00:00:00Z</expires>${info.includes("<area>") ? info : `${info}<area><areaDesc>A</areaDesc><circle>10,20 5</circle></area>`}</info>`).join("") +
    "</alert>";
  const pair = (element: string, valueName: string, value: string): string => `<${element}><valueName>${valueName}</valueName><value>${value}</value></${element}>`;
  const notesOf = (problems: Problems) => problems.list.filter((one) => one.lossy !== true && !one.fatal && one.skipped !== true).map(({ path, message }) => `${path}: ${message}`);

  it("reads a parameter, an event code and a geocode with the name of any property of an object", () => {
    const names = Object.getOwnPropertyNames(Object.prototype);
    fc.assert(
      fc.property(fc.constantFrom(...names), fc.constantFrom(...names), (one, two) => {
        const body = text("", pair("parameter", one, "1") + pair("parameter", one, "2") + pair("eventCode", two, "3") + `<area><areaDesc>A</areaDesc>${pair("geocode", two, "4")}</area>`);
        const { reports } = mapCap(observe(body), OPTIONS);
        expect(reports).toHaveLength(1);
        const [report] = reports;
        expect(Object.entries(report!.parameters)).toEqual(expect.arrayContaining([[one, ["1", "2"]], [`eventCode.${two}`, ["3"]]]));
        expect(report!.areas[0]).toMatchObject({ type: "code", system: two.toLowerCase(), code: "4" });
        expect(reportSchema.safeParse(report).success).toBe(true);
      }),
    );
  });

  it("keeps a parameter with the name of an element after the value of the element, and tells of a parameter that the map writes", () => {
    const body = text("<note>the note</note><code>c1</code>", pair("parameter", "note", "mine") + pair("parameter", "note", "the note") + pair("parameter", "code", "c2") + pair("parameter", CAP_SENDER_PARAMETER, "false mark"));
    const { reports, problems } = mapText(body);
    expect(reports[0]?.parameters).toMatchObject({ note: ["the note", "mine"], code: ["c1", "c2"], [CAP_SENDER_PARAMETER]: [MARK] });
    expect(notesOf(problems)).toEqual([`info[0].parameter: the map writes the parameter "${CAP_SENDER_PARAMETER}", so the value of the message stays out`]);
  });

  it("gives a report for a block of the same language with a different tag, when no chosen block has its event", () => {
    const block = (language: string, event: string): string => `<language>${language}</language><event>${event}</event>`;
    const { reports, problems } = mapText(text("", block("en-US", "Flood"), block("en", "Landslide"), block("en", " flood "), block("es", "Inundación"), block("en-GB", "Landslide")));
    expect(reports.map((report) => report.kind.label)).toEqual(["Flood", "Landslide"]);
    expect(new Set(reports.map((report) => report.id)).size).toBe(2);
    expect(notesOf(problems)).toEqual(['info[1].language: no block in "en-US" has the event of this block in "en", so it gives a report too']);
  });

  it("gives no second report for a block of a different region or script, because it can be a translation", () => {
    const block = (language: string, event: string): string => `<language>${language}</language><event>${event}</event>`;
    for (const [one, other] of [["zh-CN", "zh-TW"], ["sr-Latn", "sr-Cyrl"]] as const) {
      const { reports, problems } = mapText(text("", block(one, "A"), block(other, "B"), block(other, "a")));
      expect(reports.map((report) => report.kind.label)).toEqual(["A"]);
      expect(notesOf(problems)).toEqual([`info[1].language: the block in "${other}" can be a translation of a block in "${one}", so it gives no report`]);
    }
  });

  it("keeps the skip of a message with no scope next to the problem of the reader", () => {
    for (const scope of ["", "<scope> </scope>"]) {
      const { reports, problems } = mapCap(observe(text("", "").replace("<scope>Public</scope>", scope)), OPTIONS);
      expect(reports).toEqual([]);
      expect(problems.filter((problem) => problem.path === "scope").map((problem) => problem.skipped === true)).toEqual([false, true]);
    }
  });

  it("gives a note for each element that has no place in a report", () => {
    const body = text("<addresses>one two</addresses>", "<resource><resourceDesc>map</resourceDesc><mimeType>image/png</mimeType></resource><area><areaDesc>A</areaDesc><circle>10,20 5</circle><altitude>100</altitude><ceiling>200</ceiling></area>");
    const { reports, problems } = mapText(body);
    expect(reports).toHaveLength(1);
    expect(problems.lossy).toBe(0);
    expect(notesOf(problems).sort()).toEqual([
      "addresses: the report does not hold the addresses of the message: 2",
      "info[0].area[0].altitude: the report does not hold the altitude, so the area has each height",
      "info[0].area[0].ceiling: the report does not hold the ceiling, so the area has each height",
      "info[0].resource: the report does not hold the resources of the block: 1",
    ]);
  });

  it("gives a skip for an acknowledgment or an error, with its type and its references", () => {
    const { reports, problems } = mapText(text(`<msgType>Ack</msgType><references>${SENDER},A-1,${SENT}</references>`));
    expect([reports, problems.list]).toEqual([[], [{ path: "msgType", message: 'the message has the type "Ack", so the map gives no report. Its references: "A-1"', fatal: false, skipped: true }]]);
    expect(mapText(text("<msgType>Error</msgType>")).problems.list[0]?.message).toContain("Its references: none");
  });

  it("lets the codes of a keyed area decide when its circle has the radius 0", () => {
    const area = (circle: string, code: string): string => `<area><areaDesc>A</areaDesc><circle>10,20 ${circle}</circle>${pair("geocode", "SAME", code)}</area>`;
    const typesOf = (body: string, options = OPTIONS) => mapText(body, options).reports[0]?.areas.map((one) => one.type);
    expect(typesOf(text("", area("0", "048019")))).toEqual(["code"]);
    expect(notesOf(mapText(text("", area("0", "048019"))).problems)).toEqual(["info[0].area[0].circle: a circle with the radius 0 holds no place: the codes of the area decide"]);
    expect(typesOf(text("", area("1", "048019")))).toEqual(["circle", "code"]);
    expect(typesOf(text("", area("0", "bad")))?.[0]).toBe("circle");
    expect(typesOf(text("", area("0", "048019")), { ...OPTIONS, keyed: false })).toEqual(["circle", "code"]);
  });

  it("keeps the stage of the VTEC next to an OASIS code of the same kind, and not next to a different kind", () => {
    const kindOf = (code: string) => mapText(text("", `<event>Flood Warning</event>${pair("eventCode", "OET:v1.2", code)}${pair("parameter", "VTEC", "/O.NEW.KICT.FL.W.0005.261115T1200Z-261116T1200Z/")}`)).reports[0]?.kind;
    expect(OET_TERMS["OET-081"]?.name).toBe("flood");
    expect(kindOf("OET-081")).toMatchObject({ significance: "warning" });
    expect(kindOf("OET-218")).toEqual({ code: "met.wind", label: "Flood Warning" });
  });

  it("names the element of the document after an empty element, and tells of an absent element one time", () => {
    const body = text("", "<area/><area><areaDesc>second</areaDesc><polygon>bad</polygon></area>").replace("<severity>Minor</severity>", "").replace("<info>", "<info/><info>").replace("<status>Actual</status>", "<status> </status>");
    const { reports, problems } = mapCap(observe(body), OPTIONS);
    expect(reports[0]).toMatchObject({ severity: "unknown", status: "actual" });
    expect(problems.map((problem) => problem.path)).toEqual(["status", "info[0]", "info[1].severity", "info[1].area[0]", "info[1].area[1].polygon[0]", "info[1].area[1]"]);
  });
});
