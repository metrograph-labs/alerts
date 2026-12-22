import { addFeed, CERTAINTY_CHANCE, INTERESTS_FORMAT, NO_FEEDS, type Certainty, type InterestsPayload, type MapIncident, type MapPayload, type PersonId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { feedOf, FEED_AT } from "./atlas.fixture.ts";
import { atlasFacts, HELD_TEXT, prioritySteps, publicMap, riskPanel, riskText, setupGraph, setupText } from "./atlas-view.ts";
import { HEALTH_FIXTURE, HEALTHY_FIXTURE } from "./health-view.fixture.ts";
import { ANCHORS, MAP_FIXTURE } from "./map-view.fixture.ts";

const { incidents, places } = MAP_FIXTURE.view;
const feeds = (list: readonly MapIncident[] = incidents, certainty?: Certainty) => addFeed(NO_FEEDS, feedOf(list, certainty));
const withIncidents = (list: readonly MapIncident[]): MapPayload => ({ ...MAP_FIXTURE, view: { ...MAP_FIXTURE.view, incidents: list } });
const tornado = incidents.find((incident) => incident.anchor === ANCHORS.tornado)!;
const INTERESTS: InterestsPayload = {
  format: INTERESTS_FORMAT,
  people: [{ person: "person:secret-name" as PersonId, label: "Secret Name", routing: "graph", rows: [], mutes: [], labels: { "place:farm": "Secret Farm" } }],
};

describe("the public map of the atlas", () => {
  it("has no place, no label and no region of a watched state", () => {
    const shown = publicMap(MAP_FIXTURE, feeds());
    expect(shown.view.incidents).toHaveLength(incidents.length);
    const text = JSON.stringify(shown);
    for (const place of places) {
      expect(text).not.toContain(place.id);
      expect(text).not.toContain(`"${place.label}"`);
    }
    expect(shown.basemap).toEqual([]);
  });

  it("drops an incident that is not in the feed: a private report or a report of the system", () => {
    const shown = publicMap(MAP_FIXTURE, feeds(incidents.filter((incident) => incident !== tornado)));
    expect(shown.view.incidents.map((incident) => incident.anchor)).toEqual(incidents.filter((incident) => incident !== tornado).map((incident) => incident.anchor));
    expect(publicMap(MAP_FIXTURE, NO_FEEDS).view.incidents).toEqual([]);
  });

  it("tells the severity and the end of an incident", () => {
    expect(atlasFacts({ severity: "severe", expires: 5 }, (at) => `T${String(at)}`)).toBe("Severity severe. Ends T5.");
    expect(atlasFacts({ severity: "minor" }, String)).toBe("Severity minor. No end time.");
  });
});

describe("the calculation of one priority", () => {
  it("goes from the reports to the level, with the newest message of each source", () => {
    const steps = prioritySteps(tornado, feeds(), FEED_AT);
    expect(steps.map((step) => step.title).slice(0, 5)).toEqual(["The reports", "The merge", "The facts", "The standard table", "The level of this copy"]);
    expect(steps[0]!.text).toBe("2 reports from 2 sources: weather-feed, weather-relay.");
    expect(steps[2]!.text).toBe("Severity extreme, urgency immediate, certainty likely.");
    expect(steps[3]).toMatchObject({ level: "life-safety" });
    expect(steps[4]).toEqual({ title: "The level of this copy", text: "The rules of the copy keep the level of the table.", level: "life-safety" });
  });

  it("does not use an old message of a source for the urgency", () => {
    const feed = feedOf([tornado]);
    // The two reports now come from one source, so only the newest one tells the urgency.
    const one = { ...feed, reports: feed.reports.map((report) => ({ ...report, source: feed.reports[0]!.source, urgency: report.id.endsWith("-1") ? ("immediate" as const) : ("past" as const) })) };
    expect(prioritySteps(tornado, addFeed(NO_FEEDS, one), FEED_AT)[2]!.text).toContain("urgency past");
  });

  it("tells when a rule changes the level, and when the incident reaches no person", () => {
    const level = (value: MapIncident["level"]): string => prioritySteps({ ...tornado, level: value }, feeds(), FEED_AT)[4]!.text;
    expect(level("notice")).toBe("The table of the copy, or a rule of a person, gives a different level.");
    expect(level("none")).toBe("The incident reaches no person of this copy, so it sends no message.");
  });

  it("gives no step for an incident that is not in the feed", () => {
    expect(prioritySteps(tornado, NO_FEEDS, FEED_AT)).toEqual([]);
  });
});

describe("the graph of the setup", () => {
  it("has counts and kinds only: no id and no label", () => {
    const graph = setupGraph(MAP_FIXTURE, HEALTH_FIXTURE, INTERESTS);
    const counts = Object.fromEntries(graph.nodes.map((node) => [node.part, node.count]));
    expect(counts).toEqual({ sources: HEALTH_FIXTURE.sources.length, kinds: new Set(HEALTH_FIXTURE.coverage.map((entry) => entry.kind)).size, copies: HEALTH_FIXTURE.copies.length + 1, places: places.length, channels: new Set(HEALTH_FIXTURE.channels.map((channel) => channel.channel)).size, people: 1 });
    const text = JSON.stringify(graph).toLowerCase();
    for (const word of ["secret", ...places.flatMap((place) => [place.id, place.label.toLowerCase()]), ...HEALTH_FIXTURE.copies.map((copy) => copy.copy)]) expect(text).not.toContain(word);
  });

  it("tells the sources that are down, and tells no down source for a good health", () => {
    const note = (health: typeof HEALTH_FIXTURE): string => setupGraph(MAP_FIXTURE, health, INTERESTS).nodes[0]!.note;
    expect(note(HEALTH_FIXTURE)).toMatch(/^\d+ down$/);
    expect(note(HEALTHY_FIXTURE)).toBe("");
  });

  it("shows a part with no read as no read, not as zero", () => {
    const graph = setupGraph(undefined, undefined, undefined);
    expect(graph.nodes.map(setupText)).toEqual(["Sources: no read", "Watched kinds: no read", "Copies: no read", "Places: no read", "Channels: no read", "People: no read"]);
  });
});

describe("the risk now", () => {
  const at = places[0]!.id;
  const make = (anchor: string, code: string, over: Partial<MapIncident> = {}): MapIncident => ({ ...tornado, anchor: anchor as MapIncident["anchor"], kind: { code, label: code }, places: [at], ...over });

  it("gives the band of the certainty for each kind with a live incident at a watched place", () => {
    const list = [make("a", "met.tornado"), make("b", "met.tornado"), make("c", "met.wind", { places: [] })];
    const panel = riskPanel(withIncidents(list), feeds(list));
    expect(panel.rows).toEqual([{ kind: "met.tornado", label: expect.any(String) as string, state: "band", certainty: "likely", incidents: 2, band: CERTAINTY_CHANCE.likely }]);
    expect(riskText(panel.rows[0]!)).toBe("Certainty likely: 50 % to 100 % in the area of the alert.");
    expect(panel.verdict).toEqual({ tone: "warn", text: "1 kind of event has a live incident at a watched place. 1 has a chance." });
    expect(JSON.stringify(panel)).not.toContain(at);
  });

  it("holds each security chance, because its area is much larger than the reach of one event", () => {
    const list = [make("a", "security.armed-conflict")];
    const [row] = riskPanel(withIncidents(list), feeds(list, "possible")).rows;
    expect(row).toMatchObject({ state: "held" });
    expect(row).not.toHaveProperty("band");
    expect(riskText(row!)).toBe(HELD_TEXT);
  });

  it("gives no chance for the certainty unknown, and takes the higher band of two incidents", () => {
    const list = [make("a", "met.wind"), make("b", "met.wind")];
    const feed = feedOf(list, "unknown");
    const unread = riskPanel(withIncidents(list), addFeed(NO_FEEDS, feed));
    expect(unread.rows).toMatchObject([{ state: "unread", incidents: 2 }]);
    const mixed = { ...feed, incidents: feed.incidents.map((incident, index) => ({ ...incident, changes: incident.changes.map((change) => ({ ...change, certainty: index === 0 ? ("possible" as const) : ("observed" as const) })) })) };
    expect(riskPanel(withIncidents(list), addFeed(NO_FEEDS, mixed)).rows).toMatchObject([{ state: "band", band: [1, 1], certainty: "observed", incidents: 2 }]);
  });

  it("does not count a test, a private incident or an incident away from each place", () => {
    const list = [make("a", "met.wind", { status: "test" }), make("b", "met.flood")];
    expect(riskPanel(withIncidents(list), feeds([list[0]!]))).toEqual({ verdict: { tone: "good", text: "No live incident is at a watched place." }, rows: [] });
  });
});
