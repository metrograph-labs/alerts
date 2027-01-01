import { sourceDescriptorSchema, type Cursor, type FetchOutcome } from "@mark1russell7/alerts";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";

import {
  activityOf,
  createEditWindow,
  createWikimediaSource,
  historyPath,
  isBurst,
  itemsPath,
  mapObservation,
  MIN_BASE_PER_HOUR,
  normalMonths,
  rateOf,
  readEdit,
  readItems,
  WIKIMEDIA_DESCRIPTOR,
  WINDOW_MS,
  type Item,
} from "./index.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const MINUTE = 60_000;

/** This function gives one change of the stream, in the form of the schema `mediawiki/recentchange`. */
function change(at: number, wiki: string, title: string, user: string, more: Record<string, unknown> = {}): Record<string, unknown> {
  const host = `${wiki.replace("wiki", "")}.wikipedia.org`;
  return { $schema: "/mediawiki/recentchange/1.0.1", meta: { dt: new Date(at).toISOString(), domain: host, stream: "mediawiki.recentchange" }, type: "edit", namespace: 0, title, user, bot: false, minor: false, wiki, server_name: host, ...more };
}

const EVENT = { id: "Q1", label: "sample eruption", titles: { enwiki: "Sample eruption", dewiki: "Beispielausbruch", frwiki: "Éruption exemple", eswiki: "Erupción de ejemplo" } };
const STEADY = { id: "Q2", label: "sample list", titles: { enwiki: "Sample list", dewiki: "Beispielliste", frwiki: "Liste exemple" } };
const entity = ({ id, label, titles }: typeof EVENT | typeof STEADY) => ({ type: "item", id, labels: { en: { language: "en", value: label } }, sitelinks: Object.fromEntries(Object.entries(titles).map(([site, title]) => [site, { site, title, badges: [] }])) });

/** This function gives the edits of one subject: three in English and one in each other language, by different editors. */
const editsOf = ({ id, titles }: typeof EVENT | typeof STEADY, at: number) =>
  Object.entries(titles).flatMap(([wiki, title]) => Array.from({ length: wiki === "enwiki" ? 3 : 1 }, (_, index) => change(at + index, wiki, title, `${id}-${wiki}-${String(index)}`)));

const PRIVATE_NAME = "Q1-enwiki-0";

/** This function makes a source with a stream, Wikidata and the metrics API as functions of the test. */
function sourceWith(options: { bytesPerDay?: number; normal?: (url: string) => { status: number; body: string }; items?: () => { status: number; body: string } } = {}) {
  const state = { now: NOW, changes: [] as Record<string, unknown>[], urls: [] as string[], opened: [] as { url: string; headers: Record<string, string> }[], status: 200 };
  const clock = { now: () => state.now, sleep: async () => {} };
  const source = createWikimediaSource({
    pace: { scheduler: new HostScheduler(clock, 4), now: clock.now },
    userAgent: "alerts-tests",
    bytesPerDay: options.bytesPerDay ?? 5e9,
    minIntervalMs: 0,
    open: async (url, { headers }) => {
      state.opened.push({ url, headers });
      const text = state.changes.map((data, index) => `event: message\nid: [{"offset":${String(state.opened.length * 1000 + index)}}]\ndata: ${JSON.stringify(data)}\n\n`).join("");
      return new Response(state.status === 200 ? text : "busy", { status: state.status, headers: { "content-type": "text/event-stream" } });
    },
    transport: async ({ url }) => {
      state.urls.push(url);
      const reply = url.startsWith("https://www.wikidata.org/")
        ? (options.items?.() ?? { status: 200, body: JSON.stringify({ entities: { Q1: entity(EVENT), Q2: entity(STEADY), "-1": { site: "enwiki", title: "New page", missing: "" } }, success: 1 }) })
        : (options.normal?.(url) ?? { status: 404, body: "{}" });
      return { statusText: "", headers: {}, ...reply };
    },
  });
  const fetch = (cursor?: Cursor, signal?: AbortSignal): Promise<FetchOutcome> => source.fetch({ watch: { places: [] }, ...(cursor === undefined ? {} : { cursor }) }, signal);
  return { source, state, fetch };
}

const cursorOf = (outcome: FetchOutcome): Cursor | undefined => (outcome.ok ? outcome.cursor : undefined);
const bodyOf = (outcome: FetchOutcome) => JSON.parse(outcome.ok ? (outcome.observations[0]?.body ?? "null") : "null") as Record<string, unknown>;
const readingsOf = (outcome: FetchOutcome) => (outcome.ok ? outcome.observations.flatMap((observation) => mapObservation(observation).readings ?? []) : []);
/** Five minutes of the stream: an event at the start, the edits, and an event of the present. */
const fiveMinutes = (now: number, edits: Record<string, unknown>[]) => [change(now - 5 * MINUTE, "enwiki", "Other", "a"), ...edits, change(now, "enwiki", "Other", "b")];

describe("readEdit", () => {
  it("keeps the edit and the new article of a human", () => {
    expect(readEdit(change(NOW, "enwiki", "Sample", "a"))).toEqual({ wiki: "enwiki", project: "en.wikipedia", title: "Sample", user: "a", at: NOW });
    expect(readEdit(change(NOW, "zh-min-nanwiki", "Sample", "a", { type: "new" }))?.project).toBe("zh-min-nan.wikipedia");
  });

  it.each([
    ["a bot", { bot: true }],
    ["a talk page", { namespace: 1 }],
    ["a category line", { type: "categorize" }],
    ["a log line", { type: "log" }],
    ["Wikidata", { server_name: "www.wikidata.org" }],
    ["a test wiki", { server_name: "test.wikipedia.org" }],
    ["a canary event", { meta: { dt: new Date(NOW).toISOString(), domain: "canary" } }],
    ["a change with no time", { meta: {} }],
    ["a change with no bot field", { bot: undefined }],
  ])("drops %s", (_, more) => {
    expect(readEdit(change(NOW, "enwiki", "Sample", "a", more))).toBeUndefined();
  });

  it("drops a value that is not a record", () => {
    for (const value of [undefined, null, "text", [1]]) expect(readEdit(value)).toBeUndefined();
  });
});

describe("createEditWindow", () => {
  const edit = (title: string, user: string, at: number) => ({ wiki: "enwiki", project: "en.wikipedia", title, user, at });

  it("counts the edits and the different editors of the past hour", () => {
    const window = createEditWindow();
    window.add(edit("A", "x", NOW - WINDOW_MS));
    window.add(edit("A", "x", NOW - 2));
    window.add(edit("A", "y", NOW - 1));
    window.add(edit("B", "x", NOW - WINDOW_MS));
    window.prune(NOW);
    expect(window.get("enwiki", "A")).toMatchObject({ edits: 2, editors: new Set(["x", "y"]) });
    expect(window.get("enwiki", "B")).toBeUndefined();
    expect([window.size, window.busy(2).length, window.busy(3).length]).toEqual([1, 1, 0]);
  });

  it("counts only the covered time of the past hour", () => {
    const window = createEditWindow();
    window.cover(NOW - 90 * MINUTE, NOW - 45 * MINUTE);
    window.cover(NOW - 15 * MINUTE, NOW);
    window.prune(NOW);
    expect(window.hours()).toBeCloseTo(0.5, 9);
  });

  it("removes the oldest article at the limit", () => {
    const window = createEditWindow(2);
    for (const title of ["A", "B", "C"]) window.add(edit(title, "x", NOW));
    expect([window.size, window.get("enwiki", "A")]).toEqual([2, undefined]);
  });
});

describe("the burst rule", () => {
  it("compares the rate of the item with the normal rate for each language", () => {
    const window = createEditWindow();
    for (const [wiki, count] of [["enwiki", 4], ["dewiki", 1]] as const) for (let index = 0; index < count; index += 1) window.add({ wiki, project: wiki, title: "A", user: String(index), at: NOW });
    const item: Item = { id: "Q1", label: "A", titles: new Map([["enwiki", "A"], ["dewiki", "A"], ["frwiki", "A"]]) };
    const activity = activityOf(item, window);
    expect(activity).toMatchObject({ edits: 5, editors: 4, languages: 2, main: { wiki: "enwiki" } });
    if (activity === undefined) return;
    expect(rateOf(activity, 0.5, 0.25)).toEqual({ perHour: 10, normal: 0.5 });
    expect(rateOf(activity, 1, 0).normal).toBe(2 * MIN_BASE_PER_HOUR);
    expect(isBurst({ perHour: 10, normal: 1 })).toBe(true);
    expect(isBurst({ perHour: 9.9, normal: 1 })).toBe(false);
  });
});

describe("the lookups", () => {
  it("names two full months, also across the start of a year", () => {
    expect(normalMonths(NOW)).toEqual({ from: "20261001", to: "20261130", hours: 61 * 24 });
    expect(normalMonths(Date.parse("2027-01-01T00:00:00Z"))).toMatchObject({ from: "20261101", to: "20261231" });
  });

  it("encodes each title", () => {
    expect(historyPath({ wiki: "enwiki", project: "en.wikipedia", title: "AC/DC live?" }, NOW)).toBe("/api/rest_v1/metrics/edits/per-page/en.wikipedia/AC%2FDC_live%3F/user/daily/20261001/20261130");
    expect(new URL(itemsPath("dewiki", ["A & B", "C"]), "https://example.org").searchParams.get("titles")).toBe("A & B|C");
  });

  it("reads each item, and no item of an answer with a new format", () => {
    expect(readItems({ entities: { Q1: entity(EVENT), "-1": { site: "enwiki", title: "X", missing: "" } } })?.map(({ id, label, titles }) => [id, label, titles.size])).toEqual([["Q1", "sample eruption", 4]]);
    expect(readItems({ error: { code: "x" } })).toBeUndefined();
  });
});

describe("the source of Wikimedia", () => {
  it("has a valid descriptor", () => {
    expect(sourceDescriptorSchema.safeParse(WIKIMEDIA_DESCRIPTOR).error).toBeUndefined();
  });

  it("gives a burst of a quiet subject, and no burst of a subject with many edits on each day", async () => {
    const { fetch, state } = sourceWith({
      normal: (url) => (url.includes("Sample_list") ? { status: 200, body: JSON.stringify({ items: [{ results: [{ timestamp: "2026-10-01T00:00:00.000Z", edits: 8000 }, { timestamp: "2026-10-02T00:00:00.000Z", edits: 784 }] }] }) } : { status: 404, body: "{}" }),
    });
    state.changes = fiveMinutes(NOW, [...editsOf(EVENT, NOW - 2 * MINUTE), ...editsOf(STEADY, NOW - 2 * MINUTE)]);
    const outcome = await fetch();
    expect(outcome).toMatchObject({ ok: true, complete: true });
    expect(bodyOf(outcome)).toMatchObject({ at: NOW, minutes: 5, edits: 13, events: 13, end: "taken", bursts: [{ item: "Q1", label: "sample eruption", edits: 6, editors: 6, languages: 4, perHour: 72 }] });
    expect(readingsOf(outcome).map(({ measure, series, at, value, expected }) => ({ measure, series, at, value, expected }))).toEqual([
      { measure: "human-edits", series: "wikipedia", at: NOW, value: 2.6, expected: undefined },
      { measure: "edit-burst", series: "Q1", at: NOW, value: 72, expected: 0.0056 },
    ]);
    // One request finds the two items, because each item names the articles of the other languages.
    expect(state.urls.map((url) => new URL(url).hostname)).toEqual(["www.wikidata.org", "wikimedia.org", "wikimedia.org"]);
    expect(state.opened[0]?.url).toBe("https://stream.wikimedia.org/v2/stream/recentchange?since=2026-12-22T11%3A55%3A00.000Z");
  });

  it("puts no name of an editor in the observation, the cursor or a lookup", async () => {
    const { fetch, state } = sourceWith();
    state.changes = fiveMinutes(NOW, editsOf(EVENT, NOW - MINUTE));
    const outcome = await fetch();
    expect(JSON.stringify(state.changes)).toContain(PRIVATE_NAME);
    expect(JSON.stringify([outcome, state.urls])).not.toContain(PRIVATE_NAME);
  });

  it("continues at the last event, joins the covered times, and asks for no item two times", async () => {
    const { fetch, state } = sourceWith();
    state.changes = fiveMinutes(NOW, editsOf(EVENT, NOW - MINUTE));
    const first = await fetch();
    const asked = state.urls.length;
    state.now += 5 * MINUTE;
    state.changes = [change(state.now, "enwiki", "Third", "c")];
    const second = await fetch(cursorOf(first));
    expect(state.opened[1]).toMatchObject({ url: "https://stream.wikimedia.org/v2/stream/recentchange", headers: { "last-event-id": '[{"offset":1007}]' } });
    expect(bodyOf(second)).toMatchObject({ minutes: 5, bursts: [{ item: "Q1", edits: 6, perHour: 36 }] });
    expect(state.urls.length).toBe(asked);
  });

  it("starts at a new time after a long stop", async () => {
    const { fetch, state } = sourceWith();
    state.changes = fiveMinutes(NOW, []);
    await fetch({ id: "old", at: String(NOW - 11 * MINUTE) });
    expect(state.opened[0]?.url).toContain("?since=");
    expect(state.opened[0]?.headers).not.toHaveProperty("last-event-id");
  });

  it("stops at the volume of the copy, and then reads a new sample", async () => {
    const { fetch, state } = sourceWith({ bytesPerDay: 288 * 1500 });
    state.changes = Array.from({ length: 1000 }, (_, index) => change(NOW - 5 * MINUTE + index * 100, "enwiki", `Page ${String(index)}`, "a"));
    // The transport of the test gives the text as one chunk or more, so the read takes one chunk past the limit.
    const outcome = await fetch();
    expect(bodyOf(outcome)["end"]).toBe("bytes");
    // The cursor replaces the one that the runtime has, and the next read does not resume.
    expect(cursorOf(outcome)).toEqual({ at: expect.stringMatching(/^\d+$/) });
    await fetch(cursorOf(outcome));
    expect(state.opened.at(-1)?.headers).not.toHaveProperty("last-event-id");
  });

  it("tells the error of an event that is too large, and does not resume before it", async () => {
    const { fetch, state } = sourceWith();
    const large = change(NOW - MINUTE, "enwiki", "Other", "c", { comment: "x".repeat(1_100_000) });
    state.changes = [...fiveMinutes(NOW, editsOf(EVENT, NOW - 2 * MINUTE)).slice(0, -1), large];
    const outcome = await fetch();
    expect(bodyOf(outcome)).toMatchObject({ edits: 7, events: 7, end: "too-large", cause: expect.stringContaining("more than 1000000 bytes") });
    expect(cursorOf(outcome)).toEqual({ at: expect.stringMatching(/^\d+$/) });
    state.changes = [large];
    expect(await fetch(cursorOf(outcome))).toMatchObject({ ok: false, failure: { kind: "server", message: expect.stringMatching(/ended with "too-large": .*more than 1000000 bytes/) } });
    expect(state.opened.at(-1)?.headers).not.toHaveProperty("last-event-id");
  });

  it("resumes one time only at a position whose next event is too large", async () => {
    const { fetch, state } = sourceWith();
    state.changes = [change(NOW - MINUTE, "enwiki", "Other", "c", { comment: "x".repeat(1_100_000) })];
    const held = { id: "held", at: String(NOW - 5 * MINUTE) };
    expect(await fetch(held)).toMatchObject({ ok: false });
    expect(state.opened.at(-1)?.headers).toMatchObject({ "last-event-id": "held" });
    // The fetch failed, so the runtime gives the same cursor again.
    await fetch(held);
    expect(state.opened.at(-1)?.headers).not.toHaveProperty("last-event-id");
    // A new position resumes again.
    await fetch({ id: "next", at: String(NOW - MINUTE) });
    expect(state.opened.at(-1)?.headers).toMatchObject({ "last-event-id": "next" });
  });

  it("keeps the read when a lookup fails, and tries again", async () => {
    let broken = true;
    const { fetch, state } = sourceWith({ items: () => (broken ? { status: 200, body: "<html>" } : { status: 200, body: JSON.stringify({ entities: { Q1: entity(EVENT) } }) }) });
    state.changes = fiveMinutes(NOW, editsOf(EVENT, NOW - MINUTE));
    const first = await fetch();
    expect(first).toMatchObject({ ok: true, complete: false });
    expect(readingsOf(first).map(({ measure }) => measure)).toEqual(["human-edits"]);
    broken = false;
    state.now += 5 * MINUTE;
    state.changes = [change(state.now, "enwiki", "Other", "c")];
    const second = await fetch(cursorOf(first));
    expect(second).toMatchObject({ ok: true, complete: true });
    expect(readingsOf(second).map(({ series }) => series)).toEqual(["wikipedia", "Q1"]);
  });

  it("gives no burst without its normal rate", async () => {
    const { fetch, state } = sourceWith({ normal: () => ({ status: 503, body: "" }) });
    state.changes = fiveMinutes(NOW, editsOf(EVENT, NOW - MINUTE));
    const outcome = await fetch();
    expect(outcome).toMatchObject({ ok: true, complete: false });
    expect(bodyOf(outcome)["bursts"]).toEqual([]);
  });

  it("gives a failure for a busy server and for a stream with no change", async () => {
    const { fetch, state } = sourceWith();
    expect(await fetch()).toMatchObject({ ok: false, failure: { kind: "server", message: expect.stringContaining("no change with a time") } });
    state.status = 503;
    expect(await fetch()).toMatchObject({ ok: false, failure: { kind: "server" } });
  });
});

describe("mapObservation", () => {
  const observation = (body: string) => ({ id: "o" as never, source: WIKIMEDIA_DESCRIPTOR.id, fetched: NOW, contentType: "application/json", body, transport: { latency: 0 } });

  it("gives a fatal problem for a body with a new format, and a small problem for one bad burst", () => {
    for (const body of ["<html>", "{}", JSON.stringify({ at: NOW, minutes: 0, edits: 1, bursts: [] })]) expect(mapObservation(observation(body)).problems).toEqual([expect.objectContaining({ fatal: true })]);
    const partial = mapObservation(observation(JSON.stringify({ at: NOW, minutes: 5, edits: 10, bursts: [{ item: "Q1" }] })));
    expect(partial.readings).toHaveLength(1);
    expect(partial.problems).toEqual([{ path: "bursts/0", message: "the entry is not one burst", fatal: false }]);
  });
});
