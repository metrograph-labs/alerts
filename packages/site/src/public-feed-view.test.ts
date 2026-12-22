import { addFeed, NO_FEEDS } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { publicFacts, publicIncidents, publicPayload, publicSentence, categoryCounts, ofCategory, severityTitle, webLink } from "./public-feed-view.ts";
import { FEED_AT, FEED_FIXTURE, FEED_START, feedOf, FLOOD } from "./feed.fixture.ts";
import { globeParts } from "./globe-view.ts";
import { mapNodes, type MapNode } from "./map-view.ts";

const feeds = addFeed(NO_FEEDS, FEED_FIXTURE);
const incidents = publicIncidents(feeds);
const texts = (node: MapNode): string[] => node.children.flatMap((child) => (typeof child === "string" ? [child] : texts(child)));

describe("publicIncidents", () => {
  it("gives the live incidents from the highest severity, and no incident that ended", () => {
    expect(incidents.map((incident) => [incident.map.kind.label, incident.map.severity])).toEqual([
      ["Tornado warning", "extreme"],
      ["Earthquake", "moderate"],
      ["Monthly test", "minor"],
    ]);
  });

  it("gives each incident its newest report, its shapes and its codes with no shape", () => {
    const [tornado, quake, drill] = incidents;
    expect(tornado?.report?.headline).toBe("The tornado is on the ground");
    expect(tornado?.changes).toBe(2);
    expect(tornado?.from).toBe(FEED_START);
    expect(tornado?.map.shapes).toHaveLength(1);
    expect(quake?.map.shapes.map((shape) => shape.type)).toEqual(["circle"]);
    expect(drill?.map.shapes).toEqual([]);
    expect(drill?.map.unshaped).toEqual([{ system: "ugc", code: "KSZ999" }]);
  });

  it("puts a code whose shape the feed does not have in the list of the codes", () => {
    const [tornado] = publicIncidents({ ...feeds, regions: [] });
    expect(tornado?.map.unshaped).toEqual([{ system: "ugc", code: "KSZ083" }]);
  });
});

describe("the words of the public feed", () => {
  it("tell the severity on the map and on the globe, and no level of a person", () => {
    const payload = publicPayload(FEED_AT, incidents);
    const flat = texts(mapNodes(payload.view, { title: severityTitle }));
    const globe = globeParts(payload, { title: severityTitle }).areas.map((area) => area.value.words);
    for (const words of [flat, globe]) {
      expect(words).toContain("Tornado warning: Extreme");
      expect(words.join(" ")).not.toMatch(/Life-safety|Urgent|Notice|Digest/);
    }
    expect(severityTitle({ status: "test", kind: { code: "other.unknown", label: "Monthly test" }, severity: "minor" })).toBe("Test. Monthly test: Minor");
  });

  it("tell the count of the incidents and of the incidents with no shape", () => {
    expect(publicSentence(incidents)).toBe("The feed has 3 live incidents. Incidents with no shape for the map: 1.");
    expect(publicSentence(incidents.slice(0, 1))).toBe("The feed has 1 live incident.");
    expect(publicSentence(publicIncidents(addFeed(NO_FEEDS, feedOf([FLOOD]))))).toBe("The feed has no live incident.");
  });

  it("tell the facts of a card", () => {
    const [tornado, quake] = incidents;
    const time = (at: number): string => `T+${String((at - FEED_START) / 60_000)}`;
    expect(tornado === undefined ? "" : publicFacts(tornado, time)).toBe("A weather office. In the feed since T+0. Ends T+630. 2 changes.");
    expect(quake === undefined ? "" : publicFacts(quake, time)).toBe("A weather office. In the feed since T+10. Ends T+610.");
  });
});

describe("the topics", () => {
  it("count the incidents of each category", () => {
    expect(categoryCounts(incidents)).toEqual([["geo", 1], ["met", 1], ["other", 1]]);
    expect(ofCategory(incidents, "geo").map((incident) => incident.map.kind.label)).toEqual(["Earthquake"]);
    expect(ofCategory(incidents, undefined)).toBe(incidents);
  });
});

describe("webLink", () => {
  it("gives a link only for a web address", () => {
    expect(webLink("https://example.org/a")).toBe("https://example.org/a");
    expect(webLink("javascript:alert(1)")).toBeUndefined();
    expect(webLink("not an address")).toBeUndefined();
    expect(webLink(undefined)).toBeUndefined();
  });
});
