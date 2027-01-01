import { random, seedsFrom } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { assess } from "./assess.ts";
import { personInterests, type PersonConfig } from "./config.ts";
import type { Incident, InterestEdge, InterestGraph, NodeKey, PersonId, PersonWatch, PlaceId, ReportId, WatchedPlace } from "./contracts.ts";
import { answeredInterests, answeredWatch, answeredWeight, answerNode, measuredEdges, type TouchAnswer } from "./interest-answers.ts";
import { UNKNOWN_WEIGHT } from "./interest-defaults.ts";
import { interestsPayload } from "./interests-payload.ts";
import { interestGraphSchema } from "./schemas.ts";

const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4, 5, 6, 7, 8]);
// A made-up person at a public point of a county.
const PERSON = "person-1" as PersonId;
const HOME = "place-1" as PlaceId;
const places: readonly WatchedPlace[] = [{ id: HOME, codes: [{ system: "ugc", code: "KSC173" }], bufferKm: 5 }];
const AT = Date.UTC(2026, 11, 20, 15);
const SAAS = "topic:infra.saas" as NodeKey;
const CLOUD = "topic:infra.cloud" as NodeKey;

const reportId = (index: number): ReportId => index.toString(16).padStart(64, "0") as ReportId;
const entry = (defaults: PersonConfig["defaults"], watch: Partial<PersonWatch> = {}): PersonConfig => ({ watch: { person: PERSON, places: [HOME], rules: [], ...watch }, ...(defaults === undefined ? {} : { defaults }) });
const watchOf = (defaults: PersonConfig["defaults"], watch: Partial<PersonWatch> = {}): PersonWatch => personInterests(entry(defaults, watch)).watch;
const software = watchOf({ works: ["software"] });
const answer = (index: number, touched: boolean, node: NodeKey = SAAS, person: PersonId = PERSON): TouchAnswer => ({ person, reports: [reportId(index)], node, touched, at: AT + index });
const answersOf = (touched: number, answers: number, node: NodeKey = SAAS): TouchAnswer[] => Array.from({ length: answers }, (_, index) => answer(index, index < touched, node));

function outage(fields: Partial<Incident> = {}, kind = "infra.saas.outage"): Incident {
  return { anchor: reportId(1), reports: [reportId(1)], status: "actual", kind: { code: kind, label: kind }, severity: "severe", urgency: "immediate", certainty: "observed", areas: [], about: [], live: true, corroboration: 1, ...fields };
}
const reachOf = (incident: Incident, watch: PersonWatch) => assess(incident, watch, places, undefined, AT).reasons.find((reason) => reason.kind === "reach")?.reach;

describe("answeredWeight", () => {
  it("is the unknown weight with no answer, and narrows with more answers", () => {
    expect(answeredWeight(0, 0)).toEqual(UNKNOWN_WEIGHT);
    const widths = [0, 10, 20, 40, 80].map((answers) => answeredWeight(answers / 2, answers)).map(({ low, high }) => high - low);
    expect(widths).toEqual([...widths].sort((a, b) => b - a));
    expect(widths.at(-1)).toBeLessThan(0.25);
  });

  it("holds its value in its interval, grows with each touched incident and never stops an alert", () => {
    for (let answers = 1; answers <= 40; answers += 1) {
      let before = -1;
      for (let touched = 0; touched <= answers; touched += 1) {
        const { value, low, high } = answeredWeight(touched, answers);
        expect(low).toBeLessThanOrEqual(value);
        expect(value).toBeLessThanOrEqual(high);
        expect(high).toBeGreaterThan(0);
        expect(value).toBeGreaterThan(before);
        before = value;
      }
    }
  });
});

describe("answerNode", () => {
  it("gives the topic of the work when it is the only way to the person, also after the end of the incident", () => {
    expect(answerNode(outage(), software, places, undefined, AT)).toEqual({ node: SAAS });
    expect(answerNode(outage({ live: false }), software, places, undefined, AT)).toEqual({ node: SAAS });
  });

  it("gives the topic again after its weight has a measure", () => {
    expect(answerNode(outage(), answeredWatch(software, answersOf(2, 5)), places, undefined, AT)).toEqual({ node: SAAS });
  });

  const named = "domain:service-a.example" as NodeKey;
  const second = "domain:service-b.example" as NodeKey;
  const own = (edges: readonly InterestEdge[]): InterestGraph => ({ format: "alerts-interest/1", person: PERSON, edges, mutes: [] });
  const edge = (from: NodeKey, to: NodeKey | "person", extra: Partial<InterestEdge> = {}): InterestEdge => ({ id: `own/${from}>${to}`, from, to, kind: to === "person" ? "interest" : "logical", weight: { value: 0.5, low: 0.5, high: 0.5 }, origin: "person", on: true, ...extra });
  const about = [{ system: "domain", id: "service-a.example" }] as const;
  it.each<[string, Incident, PersonWatch, string]>([
    ["no graph", outage(), { person: PERSON, places: [HOME], rules: [] }, "unreached"],
    ["a kind of no interest", outage({}, "met.wind"), software, "unreached"],
    ["a place and the topic", outage({ areas: [{ type: "code", system: "ugc", code: "KSC173" }] }), software, "shared"],
    ["a named service and the topic", outage({ about }), watchOf({ works: ["software"], services: [named] }), "shared"],
    ["a path through a second node", outage({ about }, "met.wind"), watchOf({}, { interests: own([edge(named, second), edge(second, "person")]) }), "shared"],
    ["a watched subject and the topic", outage({ about }), { ...software, subjects: about }, "shared"],
    ["a weight of the person", outage(), watchOf({ works: ["software"] }, { interests: own([edge(SAAS, "person")]) }), "set"],
    ["an edge of the person that is off", outage(), watchOf({ works: ["software"] }, { interests: own([edge(SAAS, "person", { on: false })]) }), "unreached"],
  ])("refuses an incident with %s", (_, incident, watch, refusal) => {
    expect(answerNode(incident, watch, places, undefined, AT)).toEqual({ refusal });
  });
});

describe("the measured weights", () => {
  it("replaces the unknown weight of the topic, and keeps each other edge", () => {
    const watch = answeredWatch(software, answersOf(3, 10));
    const { low, high } = answeredWeight(3, 10);
    expect(watch.interests!.edges.find(({ from }) => from === SAAS)).toEqual({ id: "measured/topic:infra.saas>person", from: SAAS, to: "person", kind: "interest", weight: { value: 4 / 12, low, high }, origin: "measured", source: "answers:3/10", date: "2026-12-20", on: true });
    expect(watch.interests!.edges.filter(({ from }) => from !== SAAS)).toEqual(software.interests!.edges.filter(({ from }) => from !== SAAS));
    expect(interestGraphSchema.safeParse(watch.interests).success).toBe(true);
    expect(reachOf(outage(), software)).toEqual(UNKNOWN_WEIGHT);
    expect(reachOf(outage(), watch)!.value).toBeCloseTo(4 / 12, 12);
  });

  it("keeps the level of each alert, also when no outage touched the person", () => {
    const watch = answeredWatch(software, answersOf(0, 200));
    expect(assess(outage(), watch, places, undefined, AT).level).toBe(assess(outage(), software, places, undefined, AT).level);
    expect(assess(outage(), watch, places, undefined, AT).level).not.toBe("none");
  });

  it("keeps the size test of a base edge", () => {
    const base = watchOf({ base: true });
    const sized = base.interests!.edges.find(({ atLeast, to }) => atLeast !== undefined && to === "person")!;
    expect(measuredEdges(base.interests!, answersOf(1, 1, sized.from)).get(sized.id)).toMatchObject({ origin: "measured", atLeast: sized.atLeast });
  });

  it("changes nothing for the answers of another person, for a weight of the person and with no answer", () => {
    expect(answeredWatch(software, [])).toBe(software);
    expect(answeredWatch(software, [answer(1, true, SAAS, "person-2" as PersonId)])).toBe(software);
    const chosen = watchOf({ works: ["software"] }, { interests: { format: "alerts-interest/1", person: PERSON, edges: [{ id: "own", from: SAAS, to: "person", kind: "interest", weight: UNKNOWN_WEIGHT, origin: "person", on: true }], mutes: [] } });
    expect(answeredWatch(chosen, answersOf(3, 10))).toBe(chosen);
  });

  it("counts the last answer on an incident, and gives one result for each order of the incidents", () => {
    const edges = (answers: readonly TouchAnswer[]) => [...measuredEdges(software.interests!, answers).values()];
    expect(edges([answer(1, true), answer(1, false), answer(2, false)]).map(({ source }) => source)).toEqual(["answers:0/2"]);
    // A new report with a smaller id changes the anchor. The common reports still tell that the answers are on one incident.
    const grown = (reports: readonly number[], touched: boolean): TouchAnswer => ({ ...answer(0, touched), reports: reports.map(reportId) });
    expect(edges([grown([5], true), grown([3, 5], true), grown([3], false)]).map(({ source }) => source)).toEqual(["answers:0/1"]);
    for (const seed of SEEDS) {
      const r = random(`interest-answers:${String(seed)}`);
      const answers = Array.from({ length: 30 }, (_, index) => answer(index, r.chance(0.4), r.chance(0.5) ? SAAS : CLOUD));
      expect(edges(r.shuffle(answers))).toEqual(edges(answers));
    }
  });

  it("shows the measured row in use and the default row as replaced in the payload of the interests", () => {
    const config = { format: "alerts-config/1", places: [{ id: HOME, label: "Home", codes: [{ system: "ugc", code: "KSC173" }] }], people: [entry({ works: ["software"] })], contacts: [], policies: [] } as never;
    const rows = interestsPayload(config, [], undefined, [], answersOf(3, 10)).people[0]!.rows.filter((row) => row.edge.from === SAAS);
    expect(rows.map((row) => [row.edge.origin, row.edge.source, row.replacedBy])).toEqual([
      ["measured", "answers:3/10", undefined],
      ["work", "work:software", "measured/topic:infra.saas>person"],
    ]);
  });

  it("moves the replacement of a weaker default to the measured edge", () => {
    const joined = personInterests(entry({ works: ["finance"], base: true }));
    const weak = joined.rows.find(({ edge, replacedBy }) => edge.origin === "base" && replacedBy !== undefined)!.edge;
    const id = `measured/${weak.from}>person`;
    const rows = answeredInterests(joined, answersOf(1, 2, weak.from)).rows.filter(({ edge }) => edge.from === weak.from);
    expect(new Map(rows.map(({ edge, replacedBy }) => [edge.origin, replacedBy]))).toEqual(new Map([["measured", undefined], ["work", id], ["base", id]]));
  });
});
