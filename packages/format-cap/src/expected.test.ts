/**
 * The full answer of the package for each recorded document: each field of each report or entry, and each problem. The
 * expected answers are in `fixtures/expected`. After a wanted change, `vitest run -u src/expected.test.ts` writes them again.
 */
import { readFileSync } from "node:fs";
import type { ObservationId, SourceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { readCapIndex } from "./feed-index.ts";
import { readFeed } from "./feed.ts";
import { NWS_PROFILE } from "./profile.ts";
import { mapCap, type CapReportOptions } from "./report.ts";

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
const expected = (name: string): string => `../fixtures/expected/${name.replaceAll("/", "-")}.json`;
const text = (value: unknown): string => `${JSON.stringify(value, undefined, 2)}\n`;

const US: CapReportOptions = { source: "test-us" as SourceId, origin: "nws", keyed: true, region: ["US", "PR"], profile: NWS_PROFILE };
/** A feed of the hub of the WMO: its authority has no profile. */
const NIUE: CapReportOptions = { source: "test-nu" as SourceId, origin: "nu-met", keyed: false, region: ["NU"] };

describe("the expected answer for each recorded document", () => {
  it.each([
    ...["pairs/kewx-ff-w-0108-new.ipaws.xml", "pairs/kewx-ff-w-0108-ext.ipaws.xml", "pairs/tjsj-sps-20261121.cap.xml"].map((name) => [name, US] as const),
    ...["no-info/advisory.xml", "no-info/alert.xml", "no-info/cancel.xml", "no-info/update.xml"].map((name) => [name, US] as const),
    ...["2026-10-08-23-18-03", "2026-10-09-02-38-33", "2026-10-15-23-02-27", "2026-10-16-01-37-10"].map((name) => [`hub/nu-gov-en/${name}.xml`, NIUE] as const),
    ...["hub/oet-thunderstorm.xml", "hub/oet-wind.xml"].map((name) => [name, NIUE] as const),
  ])("maps %s", async (name, options) => {
    const observation = { id: "test-observation" as ObservationId, source: options.source, fetched: 0, contentType: "application/xml", body: fixture(name), transport: { url: "https://cap.test/", status: 200, latency: 0 } };
    await expect(text(mapCap(observation, options))).toMatchFileSnapshot(expected(name));
  });

  it.each(["index/dwd-en.atom.xml", "index/geonet-quake.atom.xml", "index/nu-gov-en.rss.xml"])("reads %s", async (name) => {
    await expect(text({ feed: readFeed(fixture(name)), index: readCapIndex(fixture(name)) })).toMatchFileSnapshot(expected(name));
  });
});
