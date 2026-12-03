/**
 * The shared parts of the tests: the synthetic list, a fake model port, a fake ladder and a fetch on a fake transport.
 * No part names a real person or a real place.
 */

import { readFileSync } from "node:fs";

import type { Cursor, FetchOutcome, FetchSignal, Watch } from "@mark1russell7/alerts";
import { createLadder, DEFAULT_RULES, memorySpendStore, type Ask, type AskRequest, type Ladder, type SpendStore } from "@mark1russell7/alerts-news-reader";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";

import { createNewsFetch } from "./fetch.ts";
import type { Geocoded, PlaceGeocoder } from "./geocode.ts";
import { NEWS_KINDS } from "./map.ts";

/** The synthetic answer of the DOC API (`fixtures/README.md`). */
export const ARTLIST: string = readFileSync(new URL("../fixtures/artlist.json", import.meta.url), "utf8");

/** The time of the fetch of the tests: 15 minutes after the newest article of the list. */
export const NOW: number = Date.UTC(2026, 11, 2, 12, 0, 0);

/** The base URL of the tests. */
export const BASE = "https://doc.test";

/** A watch with no place. The query of the source names no place. */
export const WATCH: Watch = { places: [] };

/** A fake model port. It records each request and answers with the function of the test. */
export function fakeAsk(answer: (request: AskRequest) => unknown): Ask & { readonly calls: AskRequest[] } {
  const calls: AskRequest[] = [];
  const ask: Ask = async (request) => {
    calls.push(request);
    return { answer: answer(request), usage: { inputTokens: 100, outputTokens: 20 } };
  };
  return Object.assign(ask, { calls });
}

/** The prices of the fake model rung. */
export const PRICES = { "model-small": { inputPerMillion: 1, outputPerMillion: 5 } };

/** This function gives a ladder with one fake model rung, a keep limit of 0.5 and a cap of 10 by default. */
export function fakeLadder(ask: Ask, cap = 10): Ladder {
  const rungs = [{ name: "small", model: "model-small", maxTokens: 200, enter: {} }];
  return createLadder({ rules: DEFAULT_RULES, rungs, kinds: NEWS_KINDS, keepAt: 0.5, cap, prices: PRICES }, ask);
}

/** The answers of the fake model by the title. A flood has a point, a fire has no point, and a quake is unsure. */
export const ANSWERS = (request: AskRequest): unknown => {
  if (request.user.includes("Flash flooding")) return { kind: "met.flood.flash", place: "a river valley town", point: { lat: 10.5, lon: 20.25 }, probability: 0.9, reason: "roads closed by water" };
  if (request.user.includes("Wildfire")) return { kind: "fire.wildfire", place: "a mountain town", probability: 0.7, reason: "homes evacuated" };
  return { kind: "geo.earthquake", probability: 0.2, reason: "an old event" };
};

/** This function gives a reply with a JSON content type and the body of the test. */
export const json = (body: string, status = 200): Reply => ({ status, statusText: status === 200 ? "OK" : "Error", headers: { "content-type": "application/json" }, body });

/** The fetch of the tests, the exchanges that it sent and the kept cursor. */
export interface Harness {
  readonly fetch: (signal?: FetchSignal) => Promise<FetchOutcome>;
  readonly sent: readonly Exchange[];
  readonly cursor: () => Cursor | undefined;
  /** The spend store of the fetch. A harness with a ladder and no store of the test gets a store in memory. */
  readonly spend: SpendStore | undefined;
  /** This function moves the clock of the harness forward. */
  readonly advance: (ms: number) => void;
}

/** A fake geocoder. It records each place text and answers with the function of the test. */
export function fakeGeocoder(answer: (place: string) => Geocoded | undefined): PlaceGeocoder & { readonly calls: string[] } {
  const calls: string[] = [];
  const geocoder: PlaceGeocoder = async (place) => {
    calls.push(place);
    return answer(place);
  };
  return Object.assign(geocoder, { calls });
}

/**
 * This function makes a fetch whose transport gives the reply of the test. As the runtime, the harness keeps the cursor
 * of each fetch that succeeds and gives it to the next fetch.
 */
export function fetchWith(reply: () => Reply, ladder?: Ladder, geocoder?: PlaceGeocoder, store?: SpendStore): Harness {
  const spend = store ?? (ladder === undefined ? undefined : memorySpendStore());
  const sent: Exchange[] = [];
  const transport: Transport = async (exchange) => {
    sent.push(exchange);
    return reply();
  };
  let time = NOW;
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  const fetch = createNewsFetch({
    pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
    transport,
    userAgent: "alerts-tests",
    baseUrl: BASE,
    timeoutMs: 1000,
    ...(ladder === undefined ? {} : { ladder }),
    ...(geocoder === undefined ? {} : { geocoder }),
    ...(spend === undefined ? {} : { spend }),
  });
  let cursor: Cursor | undefined;
  const fetchOnce = async (signal?: FetchSignal): Promise<FetchOutcome> => {
    const outcome = await fetch({ watch: WATCH, ...(cursor === undefined ? {} : { cursor }) }, signal);
    if (outcome.ok && outcome.cursor !== undefined) cursor = outcome.cursor;
    return outcome;
  };
  return { fetch: fetchOnce, sent, cursor: () => cursor, spend, advance: (ms) => void (time += ms) };
}
