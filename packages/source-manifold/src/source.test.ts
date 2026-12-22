import { readFileSync } from "node:fs";

import { sourceDescriptorSchema, type Cursor, type FetchOutcome, type Observation } from "@mark1russell7/alerts";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";

import { compare, compareAll, createManifoldSource, MANIFOLD_DESCRIPTOR, mapObservation, MAX_REFERENCES, OPEN_PATH, readMarket, referencesOf, RESOLVED_PATH, type Market } from "./index.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const HOUR = 3_600_000;
const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8");
const [OPEN, RESOLVED] = [fixture("open"), fixture("resolved")];

/** This function makes a source whose transport gives a status and a body for each list, at the time of a clock that the test moves. */
function sourceWith(open: { status: number; body: string }, resolved: { status: number; body: string } = { status: 200, body: RESOLVED }) {
  const state = { now: NOW, open, urls: [] as string[] };
  const clock = { now: () => state.now, sleep: async () => {} };
  const source = createManifoldSource({
    pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
    transport: async (request) => {
      state.urls.push(request.url);
      const { status, body } = request.url.includes("filter=open") ? state.open : resolved;
      return { status, statusText: "", headers: {}, body };
    },
    userAgent: "alerts-tests",
    minIntervalMs: 0,
  });
  const fetch = (cursor?: Cursor): Promise<FetchOutcome> => source.fetch({ watch: { places: [] }, ...(cursor === undefined ? {} : { cursor }) });
  return { source, state, fetch };
}

const observations = (outcome: FetchOutcome): readonly Observation[] => (outcome.ok ? outcome.observations : []);
const reports = (outcome: FetchOutcome) => observations(outcome).flatMap((observation) => mapObservation(observation).reports);
const cursorOf = (outcome: FetchOutcome): Cursor | undefined => (outcome.ok ? outcome.cursor : undefined);
const withProbability = (probability: number): string => OPEN.replace('"probability": 0.41', `"probability": ${String(probability)}`);

describe("the source of Manifold", () => {
  it("has a valid descriptor", () => {
    expect(sourceDescriptorSchema.safeParse(MANIFOLD_DESCRIPTOR).error).toBeUndefined();
  });

  it("gives a new market with many traders and a result, and no small, old or cancelled market", async () => {
    const { fetch, state } = sourceWith({ status: 200, body: OPEN });
    const outcome = await fetch();
    expect(state.urls).toEqual([OPEN_PATH, RESOLVED_PATH].map((path) => `https://api.manifold.markets${path}`));
    expect(outcome).toMatchObject({ ok: true, complete: true });
    expect(reports(outcome).map(({ key, kind, headline, certainty }) => [key, kind.code, headline, certainty])).toEqual([
      ["open-new/new", "market.prediction.new", "New market: Will the sample port open in 2027?", "unknown"],
      ["done-yes/resolution", "market.prediction.resolution", "Did the sample probe land? Result: YES", "likely"],
    ]);
  });

  it("gives one move for a large change, and the same ids for the signals that stay", async () => {
    const { fetch, state } = sourceWith({ status: 200, body: OPEN });
    const first = await fetch();
    state.now += 6 * HOUR;
    state.open = { status: 200, body: withProbability(0.62) };
    const second = await fetch(cursorOf(first));
    expect(reports(second).at(-1)).toMatchObject({ kind: { code: "market.prediction.move" }, headline: "Will the sample comet be visible in March? 62%, from 41% in 6 h", certainty: "possible", severity: "minor", web: "https://manifold.markets/sample/open-steady" });
    expect(observations(second).slice(0, 2).map(({ id }) => id)).toEqual(observations(first).map(({ id }) => id));
    state.now += HOUR;
    const third = await fetch(cursorOf(second));
    expect(reports(third).map(({ kind }) => kind.code)).not.toContain("market.prediction.move");
  });

  it("keeps the cursor when the open markets fail, and fails when the two lists fail", async () => {
    const cursor = { "open-steady": `0.41,${String(NOW)}` };
    const partial = await sourceWith({ status: 503, body: "" }).fetch(cursor);
    expect(partial).toMatchObject({ ok: true, complete: false, cursor });
    for (const [body, kind] of [["[{", "network"], ["[]", "server"], ["{}", "server"]] as const) {
      expect(await sourceWith({ status: 200, body }, { status: 503, body: "" }).fetch()).toMatchObject({ ok: false, failure: { kind } });
    }
  });

  it("gives a fatal problem for a body that is not a signal", () => {
    const observation = { id: "a", source: "manifold", fetched: NOW, contentType: "application/json", body: "" } as unknown as Observation;
    for (const body of ["", "null", "{}", '{"signal":"move","id":"a","question":"b","url":"c","at":1}', '{"signal":"other","id":"a","question":"b","url":"c","at":1}']) expect(mapObservation({ ...observation, body }).problems[0]?.fatal).toBe(true);
  });
});

describe("the comparison", () => {
  it("finds a slow move in 24 hours, but no move in more time", () => {
    /** This function gives the hours of the moves of a probability that rises at one rate for four days. */
    const movesAt = (perHour: number): number[] => {
      let references = referencesOf(undefined) as readonly { probability: number; at: number }[];
      const moves: number[] = [];
      for (let hour = 0; hour < 96; hour += 1) {
        const compared = compare(references, { probability: 0.1 + perHour * hour, at: NOW + hour * HOUR });
        references = compared.references;
        if (compared.move !== undefined) moves.push(hour);
      }
      return moves;
    };
    expect(movesAt(0.008)[0]).toBe(19);
    expect(movesAt(0.006)).toEqual([]);
  });

  it("finds a fall as well as a rise, and ignores a reference that is not valid", () => {
    expect(compare([{ probability: 0.5, at: NOW - HOUR }], { probability: 0.35, at: NOW }).move).toBeDefined();
    expect(compare([{ probability: 0.5, at: NOW - 25 * HOUR }], { probability: 0.1, at: NOW }).move).toBeUndefined();
    expect(referencesOf(`x;0.5,${String(NOW)};1,;`)).toEqual([{ probability: 0.5, at: NOW }]);
  });

  it("keeps a market that leaves the list for 24 hours, and holds a limited count of markets", () => {
    const old = { gone: `0.5,${String(NOW - 25 * HOUR)}`, away: `0.5,${String(NOW - HOUR)}` };
    expect(Object.keys(compareAll(old, [], NOW).cursor)).toEqual(["away"]);
    const many = Object.fromEntries(Array.from({ length: MAX_REFERENCES + 50 }, (_, index) => [`m${String(index)}`, `0.5,${String(NOW)}`]));
    expect(Object.keys(compareAll(many, [], NOW).cursor)).toHaveLength(MAX_REFERENCES);
  });

  it("does not read a row that is not a market", () => {
    const [row] = JSON.parse(OPEN) as [Record<string, unknown>];
    expect((readMarket(row) as Market).traders).toBe(120);
    for (const bad of [null, {}, { ...row, probability: 1.2 }, { ...row, isResolved: true }]) expect(readMarket(bad)).toBeUndefined();
  });
});
