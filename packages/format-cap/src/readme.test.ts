/** The gate of the README: its example runs, and it gives what the text tells. */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mapCap, readCap, splitFeed } from "./index.ts";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");

const ALERT = `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>README-1</identifier><sender>alerts@example.org</sender><sent>2026-11-15T00:00:00-00:00</sent>
<status>Actual</status><msgType>Alert</msgType><scope>Public</scope><info><category>Met</category><event>Tornado Warning</event><urgency>Immediate</urgency>
<severity>Extreme</severity><certainty>Observed</certainty><expires>2026-11-15T01:00:00-00:00</expires><area><areaDesc>A county</areaDesc></area></info></alert>`;

describe("the README", () => {
  it("has an example that reads a feed and maps its first alert", () => {
    const code = /```ts\n([\s\S]*?)```/.exec(README)?.[1]?.replace(/^import .*$/gm, "") ?? "";
    const run = new Function("mapCap", "readCap", "splitFeed", "xml", `${code}\nreturn { feed, sender, result };`) as (...values: unknown[]) => {
      readonly feed: ReturnType<typeof splitFeed>;
      readonly sender: string;
      readonly result: ReturnType<typeof mapCap>;
    };
    const { feed, sender, result } = run(mapCap, readCap, splitFeed, `<feed xmlns="http://www.w3.org/2005/Atom">${ALERT}</feed>`);
    expect(feed).toMatchObject({ alerts: [expect.stringContaining("README-1")], whole: true });
    expect(sender).toBe("alerts@example.org");
    expect(result.reports).toEqual([expect.objectContaining({ key: "README-1", kind: expect.objectContaining({ code: "met.tornado" }) })]);
  });
});
