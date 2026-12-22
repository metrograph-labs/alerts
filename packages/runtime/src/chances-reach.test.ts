import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkInAnchor } from "@mark1russell7/alerts";
import { openDatabase } from "@mark1russell7/sqlite";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { MIN_REACH_TRIALS, REACH_LIMIT, REACH_WAIT, reachCounts, reachFactOf, readReachFacts, type ReachFact } from "./chances-reach.ts";
import { chancesFromLog } from "./chances-read.ts";
import { type TimeWindow } from "./placement-chances.ts";

const DAY = 86_400_000;
const START = Date.parse("2026-11-01T00:00:00.000Z");
const window: TimeWindow = { from: START, to: START + 30 * DAY };
const none: ReadonlySet<string> = new Set();
const send = (incident: string, at: number, person = "p1"): ReachFact => ({ kind: "send", incident, person, at });
const ack = (incident: string, at: number, via = "pushover", person = "p1"): ReachFact => ({ kind: "ack", incident, person, at, via });
const end = (incident: string, at: number, person = "p1"): ReachFact => ({ kind: "end", incident, person, at });
const count = (...facts: ReachFact[]) => reachCounts({ facts, checkIns: none }, window);

const folders: string[] = [];
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** This function writes a synthetic log with the given events, and a fetch at the start and at the end of 40 days. */
function writeLog(events: readonly { readonly type: string; readonly body: object }[]): string {
  const folder = mkdtempSync(join(tmpdir(), "alerts-reach-"));
  folders.push(folder);
  const path = join(folder, "runtime.sqlite");
  const db = openDatabase(path);
  db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL) STRICT");
  const add = db.prepare("INSERT INTO events (id, at, type, body) VALUES (?, ?, ?, ?)");
  const fetchAt = (at: number) => ({ type: "fetch", at, body: { record: { source: "nws", at: new Date(at).toISOString() } } });
  [fetchAt(START), ...events.map((event) => ({ ...event, at: START })), fetchAt(START + 40 * DAY)].forEach((event, index) => add.run(`e${String(index)}`, new Date(event.at).toISOString(), event.type, JSON.stringify(event.body)));
  db.close();
  return path;
}

describe("reachCounts", () => {
  it("counts one trial for each episode, and splits the phone from the answer in time", () => {
    const result = count(
      send("i1", START), send("i1", START + 60_000), ack("i1", START + REACH_LIMIT), // in time at the limit, from the first send
      send("i2", START + DAY), ack("i2", START + DAY + REACH_LIMIT + 1, "link"), // late
      send("i3", START + 3 * DAY), // no answer
    );
    expect(result).toEqual([{ person: "p1", phone: { successes: 2, trials: 3 }, answer: { successes: 1, trials: 2 } }]);
  });

  it("gives no trial to an episode that tells nothing of the phone", () => {
    expect(count(send("i1", START), ack("i1", START + 1000, "ui"))).toEqual([]);
    // The incident ended before the person had the full time.
    expect(count(send("i1", START), end("i1", START + REACH_LIMIT - 1))).toEqual([]);
    expect(count(send("i1", START), end("i1", START + REACH_LIMIT))).toEqual([{ person: "p1", phone: { successes: 0, trials: 1 }, answer: { successes: 0, trials: 0 } }]);
    // The acknowledgment names another incident: the merge can join the two.
    expect(count(send("i1", START), ack("i2", START + 1000))).toEqual([]);
    // The log ends in the wait of the send, or the send is before the window.
    expect(count(send("i1", window.to - REACH_WAIT + 1), ack("i1", window.to - REACH_WAIT + 2))).toEqual([]);
    expect(count(send("i1", START - 1), ack("i1", START))).toEqual([]);
    // A contact of a check-in answers no message.
    expect(count(send("i1", START, "checkin:daily:friend"))).toEqual([]);
    expect(reachCounts({ facts: [send("c1", START)], checkIns: new Set(["c1"]) }, window)).toEqual([]);
  });

  it("keeps the persons apart", () => {
    const result = count(send("i1", START), send("i1", START, "p2"), ack("i1", START + 1000, "pushover", "p2"));
    expect(result.map((one) => [one.person, one.phone.successes, one.phone.trials])).toEqual([["p1", 0, 1], ["p2", 1, 1]]);
  });

  const factArb = fc.record({ kind: fc.constantFrom("send" as const, "ack" as const, "end" as const), incident: fc.constantFrom("i1", "i2", "i3"), person: fc.constantFrom("p1", "p2"), at: fc.integer({ min: START, max: window.to }), via: fc.constantFrom("pushover", "link", "ui") });
  it("does not change with the order or with a repeat of the facts", () => {
    fc.assert(fc.property(fc.array(factArb, { maxLength: 20 }), fc.array(fc.nat(), { maxLength: 20 }), (facts, keys) => {
    const base = reachCounts({ facts, checkIns: none }, window);
    const mixed = [...facts, ...facts].map((fact, index) => ({ fact, key: keys[index % Math.max(1, keys.length)] ?? 0 })).sort((a, b) => a.key - b.key).map((one) => one.fact);
    expect(reachCounts({ facts: mixed, checkIns: none }, window)).toEqual(base);
    for (const one of base) {
      expect(one.phone.successes).toBeLessThanOrEqual(one.phone.trials);
      expect(one.answer.trials).toBe(one.phone.successes);
      expect(one.answer.successes).toBeLessThanOrEqual(one.answer.trials);
    }
    }), { seed: 1222 });
  });
});

describe("reachFactOf", () => {
  it("takes only the life-safety level, and refuses a body that is not good", () => {
    const delivery = { incident: "i1", person: "p1", level: "life-safety", at: START, channel: "pushover" };
    expect(reachFactOf({ type: "delivery", delivery })).toEqual(send("i1", START));
    expect(reachFactOf({ type: "delivery", delivery: { ...delivery, level: "urgent" } })).toBeUndefined();
    expect(reachFactOf({ type: "escalation-end", end: { incident: "i1", person: "p1", at: START } })).toEqual(end("i1", START));
    for (const bad of [null, 5, { type: "fetch" }, { type: "delivery" }, { type: "delivery", delivery: { ...delivery, at: "now" } }]) expect(reachFactOf(bad)).toBeUndefined();
  });
});

describe("the reach parts of the file", () => {
  const level = "life-safety";
  const events = Array.from({ length: MIN_REACH_TRIALS + 1 }, (_, index) => {
    const at = START + (12 + index) * DAY;
    const delivery = { type: "delivery", delivery: { incident: `i${String(index)}`, person: "p1", level, at, channel: "pushover" } };
    const acknowledgment = { type: "acknowledgment", acknowledgment: { incident: `i${String(index)}`, person: "p1", level, at: at + 60_000, via: "pushover" } };
    // Another copy did the odd sends, and its events are in the log as imports. The first message has no answer.
    const wrap = (event: { readonly type: string }) => (index % 2 === 1 ? { type: "import", body: { from: "b", event } } : { type: event.type, body: event });
    return index === 0 ? [wrap(delivery)] : [wrap(delivery), wrap(acknowledgment)];
  }).flat();
  const reminder = [
    { type: "checkin", body: { type: "checkin", checkIn: "daily", kind: "tap", time: START + 15 * DAY } },
    { type: "delivery", body: { type: "delivery", delivery: { incident: checkInAnchor({ checkIn: "daily", at: START + 15 * DAY, kind: "cycle" }), person: "p1", level, at: START + 15.5 * DAY, channel: "pushover" } } },
  ];

  it("gives the phone and the person of the joined stack from the own and the imported events", () => {
    const log = writeLog([...events, ...reminder]);
    expect(readReachFacts(log).checkIns.size).toBe(1);
    const result = chancesFromLog({ log, copy: "a", days: 30, parts: new Set(["phone:p1", "person:p1", "person:p2"]) });
    expect(result?.read.chances.map(({ part, successes, trials, unit, method }) => ({ part, successes, trials, unit, method }))).toEqual([
      { part: "phone:p1", successes: MIN_REACH_TRIALS, trials: MIN_REACH_TRIALS + 1, unit: "call", method: "channel-calls" },
      { part: "person:p1", successes: MIN_REACH_TRIALS, trials: MIN_REACH_TRIALS, unit: "call", method: "channel-calls" },
    ]);
    expect(result?.skipped).toContain(`person:p2: 0 trials, fewer than ${String(MIN_REACH_TRIALS)}`);
  });

  it("tells no person when no joined stack names one", () => {
    const result = chancesFromLog({ log: writeLog(events), copy: "a", days: 30 });
    expect(JSON.stringify(result)).not.toContain("p1");
    expect(result?.skipped).toContain("phone and person: no joined stack names a person");
  });
});
