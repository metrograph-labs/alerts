import { describe, expect, it } from "vitest";

import { hetznerLocations, hetznerStopsHost, readHetznerFeed } from "./hetzner-feed.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

// An invented entry in the format of the feed.
const entry = (id: string, update: number, title: string, times: string, system = "Network"): string =>
  `<entry><id>https://status.hetzner.com/${id}/${String(update)}</id><updated>2026-12-01T10:00:00+00:00</updated>` +
  `<link href="https://status.hetzner.com/incident/${id}"/><title>${title}</title><category term="${system}"/>` +
  `<content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">${times}<strong>In_progress</strong><small>2026-12-01</small><p>Text</p></div></content></entry>`;
const feed = (...entries: readonly string[]): string =>
  `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Status</title><id>x</id><updated>2026-12-01T10:00:00+00:00</updated>${entries.join("")}</feed>`;

const START = "<p>Start: 2026-12-01T08:00:00+00:00</p>";

describe("the status feed of Hetzner", () => {
  it("gives one report for each id, with the times and the systems of its newest update", () => {
    const body = feed(
      entry(ID, 1, "Old title", START),
      entry(ID, 2, "Outage &amp; repair", `${START}<p>Ends on: 2026-12-01T12:00:00+00:00</p>`),
      entry(OTHER, 1, "Slow orders", "", "General"),
    );
    expect(readHetznerFeed(body)).toEqual({
      reports: [
        { id: ID, title: "Outage & repair", systems: ["Network"], start: Date.UTC(2026, 11, 1, 8), end: Date.UTC(2026, 11, 1, 12) },
        { id: OTHER, title: "Slow orders", systems: ["General"] },
      ],
      skipped: 0,
    });
  });

  it("reads a feed with no entry as no open report, and refuses a body that is not the feed", () => {
    expect(readHetznerFeed(feed())).toEqual({ reports: [], skipped: 0 });
    expect(readHetznerFeed("<html><body>Fault</body></html>")).toBeUndefined();
    expect(readHetznerFeed("")).toBeUndefined();
    expect(readHetznerFeed(feed(entry(ID, 1, "Cut", START)).slice(0, -20))).toBeUndefined();
  });

  it("counts an entry with no id of a report", () => {
    expect(readHetznerFeed(feed("<entry><id>x</id><title>No id</title></entry>"))).toEqual({ reports: [], skipped: 1 });
    expect(readHetznerFeed(feed("<entry/>", "<entry><id>x</id><title>No id</title><title>Two</title></entry>"))).toEqual({ reports: [], skipped: 2 });
  });

  it.each([
    ["Network outage in FSN1", [], true],
    ["Fault report", ["Network"], true],
    ["Power failure FSN1-DC14", ["General"], true],
    ["Planned maintenance: network outage", ["Network"], false],
    ["Delayed provisioning of some models", ["Dedicated Root Server"], false],
    ["Outage of the support portal", ["Support"], false],
  ] as const)("tells if the report %s stops a host", (title, systems, expected) => {
    expect(hetznerStopsHost({ title, systems })).toBe(expected);
  });

  it("gives the locations of a title", () => {
    expect(hetznerLocations("Power failure FSN1-DC14 and NBG1")).toEqual(["fsn1", "nbg1"]);
    expect(hetznerLocations("Fault in ASH")).toEqual(["ash"]);
    expect(hetznerLocations("Washing the singular dash")).toEqual([]);
  });
});
