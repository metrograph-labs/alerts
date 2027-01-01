import type { FetchOutcome, PlaceId, Watch } from "@mark1russell7/alerts";
import { createBomSwsFetch } from "@mark1russell7/alerts-source-bom-sws";
import { createEia930Fetch } from "@mark1russell7/alerts-source-eia-930";
import { createFirmsFetch } from "@mark1russell7/alerts-source-firms";
import { createGtfsFetch, createStaticFetch } from "@mark1russell7/alerts-source-gtfs-alerts";
import { createPriceFetch, FUEL_PROVIDER } from "@mark1russell7/alerts-source-market-prices";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTelemetry } from "./telemetry.ts";

/** A key with a character that a URL encodes. */
const KEY = "K9xw+Q2vbZ7mjR4tn";
/** Each part of four characters of each form of the key. No trace, message or field holds one. */
const PARTS = [KEY, encodeURIComponent(KEY)].flatMap((form) => Array.from({ length: form.length - 3 }, (_, at) => form.slice(at, at + 4)));
const leaks = (value: unknown): readonly string[] => PARTS.filter((part) => JSON.stringify(value).includes(part));

const START = Date.parse("2026-11-18T04:00:00Z");
const WATCH: Watch = { places: [{ id: "a" as PlaceId, codes: [], at: [14.55, 53.43], bufferKm: 0 }] };
const FEED_URL = `https://transit.test/alerts.pb?key=${encodeURIComponent(KEY)}`;

/** The options that each fetch function takes. */
const optionsOf = (transport: Transport) => {
  let time = START;
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  return { pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport, userAgent: "alerts-tests", minIntervalMs: 0 };
};
/** One fetch of each source that has its key in the path, in the query or in the body of a request. */
const FETCHES: Record<string, (transport: Transport) => Promise<unknown>> = {
  "firms, in the path": (transport) => createFirmsFetch({ ...optionsOf(transport), mapKey: KEY })({ watch: WATCH }),
  "eia-930, in the query": (transport) => createEia930Fetch({ ...optionsOf(transport), apiKey: KEY })({ watch: WATCH }),
  "the fuel prices, in the query": (transport) => createPriceFetch(FUEL_PROVIDER, { ...optionsOf(transport), apiKey: KEY })(),
  "bom-sws, in the body": (transport) => createBomSwsFetch({ ...optionsOf(transport), apiKey: KEY })({ watch: WATCH }),
  "a transit feed, in the query": (transport) =>
    createGtfsFetch({ ...optionsOf(transport), feed: { id: "mdb-1", title: "Transit", url: FEED_URL, origin: "transit", box: { west: 14, south: 53, east: 15, north: 54 } } })({ watch: WATCH }),
  "a static transit feed, in the query": (transport) => createStaticFetch(optionsOf(transport))(FEED_URL, undefined),
};

/** A server that sends the request back in each text of its answer. */
const echo = (status: number, wrap: (text: string) => string) => (exchange: Exchange): Reply => {
  const text = `${exchange.url} ${exchange.body ?? ""}`;
  return { status, statusText: text, headers: { "content-type": "application/json", location: text }, body: wrap(text) };
};
/** The bodies: a text whose cut at 120 characters divides the key, a problem document and an answer in a new format. */
const WRAPS: readonly ((text: string) => string)[] = [
  (text) => text,
  () => `${".".repeat(110)}${KEY}`,
  (text) => JSON.stringify({ detail: text, errors: [{ message: text, code: 1 }], error: { code: "NEW", message: text } }),
  (text) => JSON.stringify({ response: { note: text }, data: [{ note: text }] }),
];
const ANSWERS: readonly ((exchange: Exchange) => Reply)[] = [200, 304, 400, 401, 403, 429, 503].flatMap((status) => WRAPS.map((wrap) => echo(status, wrap)));

describe("no key of a source gets into a trace, a message or a field", () => {
  const capture = captureTelemetry({ sdk: "external" });
  let telemetry: ReturnType<typeof startTelemetry>;
  beforeAll(() => {
    telemetry = startTelemetry({ version: "0.0.0-test", copy: "copy-a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
  });
  afterAll(() => telemetry.shutdown());

  it.each(Object.keys(FETCHES))("%s", async (name) => {
    const before = (await capture.spans()).length;
    const sent: string[] = [];
    const outcomes: unknown[] = [];
    const fetch = FETCHES[name]!;
    for (const answer of ANSWERS) {
      outcomes.push(
        await fetch(async (exchange) => {
          sent.push(`${exchange.url} ${exchange.body ?? ""}`);
          return answer(exchange);
        }),
      );
    }
    outcomes.push(
      await fetch(async (exchange) => {
        throw new Error(`no route to ${exchange.url} ${exchange.body ?? ""}`);
      }),
    );
    // The server gets the key, so an empty result is not a proof.
    expect(sent.every((text) => leaks(text).length > 0)).toBe(true);
    expect(outcomes.filter((outcome) => !(outcome as FetchOutcome).ok).length).toBeGreaterThan(20);
    expect(outcomes.flatMap(leaks)).toEqual([]);

    const spans = (await capture.spans()).slice(before);
    expect(spans.length).toBeGreaterThan(ANSWERS.length);
    expect(spans.every((span) => String(span.attributes["url.full"]).startsWith("https://"))).toBe(true);
    expect(spans.flatMap((span) => leaks([span.name, span.attributes, span.status, span.events, span.links]))).toEqual([]);
  });
});
