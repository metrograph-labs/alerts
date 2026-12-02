import { matchPlaces, type Near, type PlaceId, type WatchedPlace } from "@mark1russell7/alerts";
import { writeZipEntries } from "@mark1russell7/files/archive";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { createStaticFetch, zipLines } from "./static-fetch.ts";
import { staticPlaces } from "./static.ts";

const place: WatchedPlace = { id: "p" as PlaceId, codes: [], at: [10, 50], bufferKm: 1 };
const near: Near = (areas) => matchPlaces({ areas }, [place]).length > 0;
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const ZIP = writeZipEntries([
  { name: "agency.txt", bytes: encode("agency_id,agency_name\nx,Transit\n") },
  { name: "stops.txt", bytes: encode("﻿stop_id,stop_name,stop_lat,stop_lon\r\ns1,Near,50.001,10.001\r\ns2,Far,50.5,10.5\r\n") },
  { name: "trips.txt", bytes: encode("route_id,service_id,trip_id\nA,wk,t1\n") },
  { name: "stop_times.txt", bytes: encode(["trip_id,arrival_time,departure_time,stop_id,stop_sequence", ...Array.from({ length: 2000 }, (_, index) => `t1,08:00:00,08:00:00,s${String((index % 2) + 1)},${String(index)}`)].join("\n")) },
]);

const zip = (bytes: Uint8Array, headers: Record<string, string> = { etag: '"z1"' }): Reply => ({ status: 200, statusText: "OK", headers: { "content-type": "application/zip", ...headers }, body: "", bytes });
const notModified: Reply = { status: 304, statusText: "Not Modified", headers: {}, body: "" };

/** This function makes a static fetch whose transport gives the replies in turn, and then the last reply again. */
const fetchWith = (replies: readonly Reply[]) => {
  const sent: Exchange[] = [];
  let index = 0;
  const transport: Transport = async (exchange) => {
    sent.push(exchange);
    const reply = replies[Math.min(index++, replies.length - 1)];
    if (reply === undefined) throw new Error("no reply");
    return reply;
  };
  let time = Date.parse("2026-11-29T12:00:00Z");
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  return { fetch: createStaticFetch({ pace: { scheduler: new HostScheduler(clock, 1), now: clock.now }, transport, userAgent: "alerts-tests", timeoutMs: 1000 }), sent };
};

describe("zipLines", () => {
  it("gives the lines of each file of a ZIP archive to staticPlaces", async () => {
    const result = await staticPlaces(zipLines(ZIP), near);
    expect(result).toEqual({
      ok: true,
      places: { stops: { s1: [10.001, 50.001] }, routes: { A: { west: 10.001, south: 50.001, east: 10.5, north: 50.5 } }, near: true },
      counts: { stops: 2, routes: 1, nearStops: 1, nearRoutes: 1, unknownRows: 0 },
    });
  });

  it("gives a problem for a missing file and for bytes that are not an archive", async () => {
    const partial = writeZipEntries([{ name: "stops.txt", bytes: encode("stop_id,stop_lat,stop_lon\n") }]);
    const missing = await staticPlaces(zipLines(partial), near);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.problem).toContain("trips.txt");
    const bad = await staticPlaces(zipLines(encode("not a zip")), near);
    expect(bad.ok).toBe(false);
  });

  it("gives the event loop a turn after each chunk of a stored file, so a large read does not block the timers", async () => {
    const times = ["trip_id,stop_id", ...Array.from({ length: 40_000 }, (_, index) => `t1,s${String((index % 2) + 1)}`)].join("\n");
    const stored = writeZipEntries([
      { name: "stops.txt", bytes: encode("stop_id,stop_lat,stop_lon\ns1,50.001,10.001\ns2,50.5,10.5\n"), method: 0 },
      { name: "trips.txt", bytes: encode("route_id,trip_id\nA,t1\n"), method: 0 },
      { name: "stop_times.txt", bytes: encode(times), method: 0 },
    ]);
    let ticks = 0;
    let done = false;
    const tick = (): void => {
      ticks += 1;
      if (!done) setImmediate(tick);
    };
    setImmediate(tick);
    const result = await staticPlaces(zipLines(stored), near);
    done = true;
    expect(result.ok).toBe(true);
    // The file stop_times.txt has approximately 240 KB, so it comes in four chunks of 64 KiB.
    expect(ticks).toBeGreaterThanOrEqual(3);
  });
});

describe("createStaticFetch", () => {
  it("asks for the bytes of the URL, and sends the validators of the last fetch", async () => {
    const { fetch, sent } = fetchWith([zip(ZIP), notModified]);
    const first = await fetch("https://files.example.test/feeds/42/latest.zip?v=1", undefined);
    expect(first).toMatchObject({ ok: true, bytes: ZIP, condition: { etag: '"z1"' } });
    expect(sent[0]?.url).toBe("https://files.example.test/feeds/42/latest.zip?v=1");
    expect(sent[0]?.headers).toMatchObject({ "user-agent": "alerts-tests" });
    // A server that gives its own type refuses an Accept with no range of all types by a 406 (AL-284).
    expect(sent[0]?.headers["accept"]?.split(",").map((part) => part.trim())).toContain("*/*;q=0.1");
    if (!first.ok) return;
    const second = await fetch("https://files.example.test/feeds/42/latest.zip?v=1", first.condition);
    expect(sent[1]?.headers).toMatchObject({ "if-none-match": '"z1"' });
    expect(second).toMatchObject({ ok: true, bytes: undefined });
  });

  it("gives a failure for a 304 answer with no last fetch, and for a URL that is not https or http", async () => {
    const { fetch, sent } = fetchWith([notModified]);
    expect((await fetch("https://files.example.test/a.zip", undefined)).ok).toBe(false);
    expect((await fetch("ftp://files.example.test/a.zip", undefined)).ok).toBe(false);
    expect((await fetch("not a url", undefined)).ok).toBe(false);
    expect(sent).toHaveLength(1);
  });
});
