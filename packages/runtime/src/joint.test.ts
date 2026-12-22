import { fakeWallClock } from "@mark1russell7/algebra/clock";
import type { Exchange, Reply, Transport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { downSpanList, flipsOf, flipsRequest, JOINT_EVERY, JOINT_LIMIT, JOINT_MAX_AGE, JOINT_RETRY, JOINT_WINDOW, jointDownTime, jointReader, jointWatch, upAtWindowStart, uptimeEvents, uptimeWindows, type Flip, type JointReading } from "./joint.ts";

const T0 = Date.UTC(2026, 10, 22, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FROM = T0 - JOINT_WINDOW;
// Made-up values. No real key, ping URL or id of a check.
const KEY = "key-test-0000";
const ID = "00000000-0000-4000-8000-000000000001";
const LOUD = `https://hc-ping.com/${ID}`;
const AGENT = "alerts-runtime (test)";

const flip = (at: number, up: boolean): Flip => ({ at, up });
const sum = (flips: readonly Flip[], status = "up", lag = 0) => jointDownTime({ flips, status, lag, at: T0, window: JOINT_WINDOW });

describe("the request and the answer of the flips", () => {
  it("asks for all the flips of the check, with the key and the User-Agent", () => {
    expect(flipsRequest(KEY, ID, AGENT)).toEqual({
      method: "GET",
      url: `https://healthchecks.io/api/v3/checks/${ID}/flips/`,
      headers: { accept: "application/json", "user-agent": AGENT, "x-api-key": KEY },
      body: null,
    });
    expect(flipsRequest(KEY, "a/b", AGENT, "https://checks.example/api/v3/").url).toBe("https://checks.example/api/v3/checks/a%2Fb/flips/");
  });

  it("reads a list or an object with a list, with 1 and 0 or true and false, from the earliest flip", () => {
    const list = [
      { timestamp: "2026-11-20T10:05:00+00:00", up: 1 },
      { timestamp: "2026-11-20T10:00:00+00:00", up: 0 },
      { timestamp: "2026-11-21T08:00:00+00:00", up: false },
      { timestamp: "2026-11-21T08:30:00Z", up: true },
    ];
    const expected = [flip(Date.UTC(2026, 10, 20, 10), false), flip(Date.UTC(2026, 10, 20, 10, 5), true), flip(Date.UTC(2026, 10, 21, 8), false), flip(Date.UTC(2026, 10, 21, 8, 30), true)];
    expect(flipsOf(JSON.stringify(list))).toEqual({ ok: true, flips: expected });
    expect(flipsOf(JSON.stringify({ flips: list }))).toEqual({ ok: true, flips: expected });
    expect(flipsOf("[]")).toEqual({ ok: true, flips: [] });
  });

  it("gives a problem with no value of the answer for a bad answer and for each bad flip", () => {
    const problems = ["{", "{}", "null", JSON.stringify([{ timestamp: "never", up: 1 }]), JSON.stringify([{ timestamp: "2026-11-20T10:00:00Z", up: 2 }]), JSON.stringify([7])].map((body) => {
      const result = flipsOf(body);
      return result.ok ? "ok" : result.problem;
    });
    expect(problems).toEqual([
      "The answer of the flips is not valid JSON.",
      "The answer of the flips has no list of flips.",
      "The answer of the flips has no list of flips.",
      "A flip of the answer has no valid time or no valid state.",
      "A flip of the answer has no valid time or no valid state.",
      "A flip of the answer has no valid time or no valid state.",
    ]);
  });
});

describe("the sum of the joint down time", () => {
  it("counts the whole window for a check that is down with no flip, and nothing for a check that is up", () => {
    expect(sum([], "up")).toEqual({ down: 0, spans: 0 });
    expect(sum([], "new")).toEqual({ down: 0, spans: 0 });
    expect(sum([], "paused")).toEqual({ down: 0, spans: 0 });
    expect(sum([], "down")).toEqual({ down: JOINT_WINDOW, spans: 1 });
  });

  it("starts a span at the down flip less the lag, and ends it at the next up flip or at the read", () => {
    const at = T0 - DAY;
    expect(sum([flip(at, false), flip(at + 5 * MINUTE, true)], "up", 2 * MINUTE)).toEqual({ down: 7 * MINUTE, spans: 1 });
    expect(sum([flip(T0 - 10 * MINUTE, false)], "down", MINUTE)).toEqual({ down: 11 * MINUTE, spans: 1 });
    // The order of the flips does not matter, and a second flip with the same state changes nothing.
    const twice = [flip(at + 5 * MINUTE, true), flip(at + 6 * MINUTE, true), flip(at, false), flip(at + MINUTE, false)];
    expect(sum(twice, "up", 2 * MINUTE)).toEqual({ down: 7 * MINUTE, spans: 1 });
    expect(sum([flip(at, false), flip(at + 5 * MINUTE, true), flip(at + HOUR, false), flip(at + HOUR + 3 * MINUTE, true)], "up", MINUTE)).toEqual({ down: 10 * MINUTE, spans: 2 });
  });

  it("does not start a span before the flip before it, or before the window", () => {
    const at = T0 - DAY;
    // The first span ends at the up flip. The check went down again one minute later. The lag of 5 minutes stops at the up flip.
    expect(sum([flip(at - HOUR, false), flip(at, true), flip(at + MINUTE, false), flip(at + 2 * MINUTE, true)], "up", 5 * MINUTE)).toEqual({ down: HOUR + 5 * MINUTE + 2 * MINUTE, spans: 2 });
    expect(sum([flip(FROM + MINUTE, false), flip(FROM + 2 * MINUTE, true)], "up", 5 * MINUTE)).toEqual({ down: 2 * MINUTE, spans: 1 });
  });

  it("takes the state at the start of the window from the flips before it, and counts a new check as not down", () => {
    // With no flip before the window, the check is new: its first up flip ends no down span.
    expect(sum([flip(FROM + HOUR, true)])).toEqual({ down: 0, spans: 0 });
    expect(sum([flip(FROM + HOUR, true), flip(FROM + 2 * HOUR, false), flip(FROM + 3 * HOUR, true)])).toEqual({ down: HOUR, spans: 1 });
    // A flip before the window tells the state. A down flip before the window counts from the start of the window.
    expect(sum([flip(FROM - DAY, false), flip(FROM + HOUR, true)], "up", 5 * MINUTE)).toEqual({ down: HOUR, spans: 1 });
    expect(sum([flip(FROM - DAY, true), flip(FROM - HOUR, false)], "down")).toEqual({ down: JOINT_WINDOW, spans: 1 });
    expect(sum([flip(FROM - DAY, false), flip(FROM - HOUR, true)], "up")).toEqual({ down: 0, spans: 0 });
  });

  it("ignores a flip after the read, and holds a sum in the window for any flips", () => {
    expect(sum([flip(T0 + MINUTE, false)], "up")).toEqual({ down: 0, spans: 0 });
    expect(sum([flip(T0 - HOUR, false), flip(T0 + MINUTE, true)], "down")).toEqual({ down: HOUR, spans: 1 });
    let seed = 7;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    for (let run = 0; run < 200; run += 1) {
      const flips = Array.from({ length: Math.floor(next() * 12) }, () => flip(FROM - DAY + Math.floor(next() * 9 * DAY), next() < 0.5));
      const result = jointDownTime({ flips, status: next() < 0.5 ? "up" : "down", lag: Math.floor(next() * HOUR), at: T0, window: JOINT_WINDOW });
      expect(result.down).toBeGreaterThanOrEqual(0);
      expect(result.down).toBeLessThanOrEqual(JOINT_WINDOW);
      if (result.spans === 0) expect(result.down).toBe(0);
    }
  });
});

// A pace on a test clock: each wait moves the clock, and no wait takes real time.
function testPace() {
  let now = T0;
  const scheduler = new HostScheduler(
    {
      now: () => now,
      sleep: async (ms: number) => {
        now += ms;
      },
    },
    1,
  );
  return { scheduler, now: () => now };
}

// A transport that answers each URL from a table, and keeps each exchange. The first path in the URL chooses the answer.
function server(routes: Readonly<Record<string, { readonly status: number; readonly body: string } | Error>>) {
  const exchanges: Exchange[] = [];
  const transport: Transport = async (exchange) => {
    exchanges.push(exchange);
    const route = Object.entries(routes).find(([path]) => exchange.url.includes(path))?.[1];
    if (route === undefined) return { status: 404, statusText: "Not Found", headers: {}, body: "" } satisfies Reply;
    if (route instanceof Error) throw route;
    return { status: route.status, statusText: route.status === 200 ? "OK" : "Unauthorized", headers: { "content-type": "application/json" }, body: route.body };
  };
  return { transport, exchanges };
}

const CHECKS = JSON.stringify({ checks: [{ name: "loud", ping_url: LOUD, status: "up", timeout: 300, grace: 60 }] });

describe("the reader of the joint down time", () => {
  const read = (routes: Parameters<typeof server>[0]) => {
    const net = server(routes);
    const reader = jointReader({ key: KEY, url: LOUD, pace: testPace(), transport: net.transport, userAgent: AGENT });
    return { net, run: () => reader(new AbortController().signal, T0) };
  };
  const secretsIn = (reading: JointReading): boolean => !reading.ok && [KEY, LOUD, ID].some((secret) => reading.message.includes(secret));

  it("lists the checks, reads the flips of the loud check by its id, and sums its down time with its lag", async () => {
    const flips = JSON.stringify([
      { timestamp: new Date(T0 - DAY).toISOString(), up: 0 },
      { timestamp: new Date(T0 - DAY + 4 * MINUTE).toISOString(), up: 1 },
    ]);
    const { net, run } = read({ [`/checks/${ID}/flips/`]: { status: 200, body: flips }, "checks/": { status: 200, body: CHECKS } });
    // The period of 300 s and the grace of 60 s come before the down flip.
    const reading = await run();
    expect(reading).toMatchObject({ ok: true, down: 10 * MINUTE, spans: 1 });
    // The window of 24 hours starts at the down flip, thus the lag before it is outside the window (AL-261).
    expect(reading.ok ? reading.windows?.map(({ name, down, spans }) => [name, down, spans]) : undefined).toEqual([
      ["24h", 4 * MINUTE, 1],
      ["3d", 10 * MINUTE, 1],
      ["7d", 10 * MINUTE, 1],
    ]);
    // The down flip starts a span. Its span starts at the last ping: the flip less the period and the grace.
    expect(reading.ok ? reading.flips : undefined).toEqual([{ ...flip(T0 - DAY, false), spanStart: T0 - DAY - 6 * MINUTE }, flip(T0 - DAY + 4 * MINUTE, true)]);
    expect(net.exchanges.map((exchange) => exchange.url)).toEqual(["https://healthchecks.io/api/v3/checks/", `https://healthchecks.io/api/v3/checks/${ID}/flips/`]);
    expect(net.exchanges.every((exchange) => exchange.headers?.["x-api-key"] === KEY)).toBe(true);
    // The first flip in the window is a down flip, thus the check was up at the start of the window (AL-297).
    expect(reading.ok ? reading.windowStart : undefined).toEqual({ at: FROM, up: true });
    // The last flip before the read is an up flip, thus the check is up. That is certain up to the read less the lag (AL-319).
    expect(reading.ok ? reading.readState : undefined).toEqual({ at: T0 - 6 * MINUTE, up: true });
  });

  it("takes the id from the field uuid when the answer has it", async () => {
    const other = "00000000-0000-4000-8000-000000000002";
    const checks = JSON.stringify({ checks: [{ ping_url: LOUD, uuid: other, status: "down", timeout: 300, grace: 60 }] });
    const { net, run } = read({ [`/checks/${other}/flips/`]: { status: 200, body: "[]" }, "checks/": { status: 200, body: checks } });
    const reading = await run();
    expect(reading).toMatchObject({ ok: true, down: JOINT_WINDOW, spans: 1, flips: [] });
    expect(reading.ok ? reading.windows?.map(({ share }) => share) : undefined).toEqual([0, 0, 0]);
    expect(reading.ok ? reading.windowStart : undefined).toEqual({ at: FROM, up: false });
    // With no flip, the state at the read is the state of the check (AL-319).
    expect(reading.ok ? reading.readState : undefined).toEqual({ at: T0, up: false });
    expect(net.exchanges[1]?.url).toContain(other);
  });

  it("gives a failure with no key, no URL and no id for each bad answer", async () => {
    const readings = [
      await read({ "checks/": { status: 401, body: "" } }).run(),
      await read({ "checks/": { status: 200, body: JSON.stringify({ checks: [] }) } }).run(),
      await read({ [`/checks/${ID}/flips/`]: { status: 401, body: "" }, "checks/": { status: 200, body: CHECKS } }).run(),
      await read({ [`/checks/${ID}/flips/`]: { status: 200, body: "{" }, "checks/": { status: 200, body: CHECKS } }).run(),
      await read({ "checks/": new Error(`connect failed for ${LOUD} with ${KEY}`) }).run(),
    ];
    expect(readings.map((reading) => reading.ok)).toEqual([false, false, false, false, false]);
    expect(readings.some(secretsIn)).toBe(false);
    expect(readings.map((reading) => (reading.ok ? "" : reading.message)).slice(0, 4)).toEqual([
      expect.stringMatching(/^The management API gave .*401.* for the checks of the project\.$/),
      expect.stringMatching(/^No check of the key has the ping URL/),
      expect.stringMatching(/^The management API gave .*401.* for the flips of the loud check\.$/),
      "The answer of the flips is not valid JSON.",
    ]);
  });
});

describe("the state of a check at the start of the window (AL-297)", () => {
  const upAt = (flips: readonly Flip[], status = "up") => upAtWindowStart({ flips, status, lag: 0, at: T0, window: JOINT_WINDOW });

  it("takes the state of the last flip at or before the start, in any order", () => {
    expect(upAt([flip(FROM - DAY, true), flip(FROM - HOUR, false)], "up")).toBe(false);
    expect(upAt([flip(FROM - HOUR, false), flip(FROM - DAY, true)], "up")).toBe(false);
    expect(upAt([flip(FROM - HOUR, false), flip(FROM, true)], "down")).toBe(true);
    // A flip in the window does not change the state at the start.
    expect(upAt([flip(FROM - HOUR, false), flip(FROM + HOUR, true)], "up")).toBe(false);
  });

  it("counts a check with a flip in the window and none before it as up at the start", () => {
    expect(upAt([flip(FROM + HOUR, false)], "down")).toBe(true);
    expect(upAt([flip(FROM + HOUR, true)], "up")).toBe(true);
  });

  it("gives the current state of a check with no flip in the window or before it", () => {
    expect(upAt([], "down")).toBe(false);
    expect(upAt([], "up")).toBe(true);
    expect(upAt([], "new")).toBe(true);
    expect(upAt([], "paused")).toBe(true);
    // A flip after the read is not in the window.
    expect(upAt([flip(T0 + HOUR, true)], "down")).toBe(false);
  });

  it("agrees with the sum of the down time: a check down at the start has a span from the start", () => {
    const cases: readonly [readonly Flip[], string][] = [
      [[], "down"],
      [[], "up"],
      [[flip(FROM - HOUR, false), flip(FROM + HOUR, true)], "up"],
      [[flip(FROM - HOUR, true), flip(FROM + HOUR, false)], "down"],
      [[flip(FROM + HOUR, true)], "up"],
    ];
    const expected = [false, true, false, true, true];
    cases.forEach(([flips, status], index) => {
      const spans = downSpanList({ flips, status, lag: 0, at: T0, window: JOINT_WINDOW });
      expect(spans[0]?.start === FROM, String(index)).toBe(!expected[index]);
      expect(upAt(flips, status), String(index)).toBe(expected[index]);
    });
  });
});

describe("the up time of the shared check (AL-261)", () => {
  it("gives the share of each window from the down time of the window", () => {
    const windows = uptimeWindows({ flips: [flip(T0 - 2 * HOUR, false), flip(T0 - HOUR, true)], status: "up", lag: 0, at: T0 });
    expect(windows.map(({ name, size, down, share }) => [name, size, down, share])).toEqual([
      ["24h", DAY, HOUR, 1 - HOUR / DAY],
      ["3d", 3 * DAY, HOUR, 1 - HOUR / (3 * DAY)],
      ["7d", 7 * DAY, HOUR, 1 - HOUR / (7 * DAY)],
    ]);
  });

  it("gives one event for each flip with the time and the state of the flip in its id, then one event of the shares", () => {
    const windows = uptimeWindows({ flips: [], status: "up", lag: 0, at: T0 });
    const events = uptimeEvents({ flips: [flip(T0 - HOUR, false), flip(T0 - MINUTE, true)], windows, at: T0, limit: JOINT_LIMIT }, T0 + 5, "~1");
    expect(events.map((event) => [event.type, event.id, event.time])).toEqual([
      ["flip", `flip:joint:${String(T0 - HOUR)}:down`, T0 + 5],
      ["flip", `flip:joint:${String(T0 - MINUTE)}:up`, T0 + 5],
      ["uptime", `uptime:joint:${String(T0)}~1`, T0 + 5],
    ]);
    expect(events[0]).toMatchObject({ check: "joint", up: false, flipAt: T0 - HOUR });
    expect(events[0]).not.toHaveProperty("spanStart");
    // A down flip with the start of its span gives that start to its event.
    const started = uptimeEvents({ flips: [{ ...flip(T0 - HOUR, false), spanStart: T0 - 2 * HOUR }], windows, at: T0, limit: JOINT_LIMIT }, T0 + 5, "");
    expect(started[0]).toMatchObject({ flipAt: T0 - HOUR, spanStart: T0 - 2 * HOUR });
    expect(events[2]).toMatchObject({ check: "joint", limit: JOINT_LIMIT, windows });
    expect(events[2]).not.toHaveProperty("windowStart");
    // The event of the shares carries the state at the window start of the read (AL-297).
    const marked = uptimeEvents({ flips: [], windows, at: T0, limit: JOINT_LIMIT, windowStart: { at: FROM, up: false } }, T0 + 5, "");
    expect(marked).toEqual([expect.objectContaining({ type: "uptime", windowStart: { at: FROM, up: false } })]);
    expect(events[2]).not.toHaveProperty("readState");
    // The event of the shares carries the state at the time of the read (AL-319).
    const read = uptimeEvents({ flips: [], windows, at: T0, limit: JOINT_LIMIT, readState: { at: T0, up: true } }, T0 + 5, "");
    expect(read).toEqual([expect.objectContaining({ type: "uptime", readState: { at: T0, up: true } })]);
  });

  it("names the check of the events with the id of a copy for the first check of that copy (AL-303)", () => {
    const windows = uptimeWindows({ flips: [], status: "up", lag: 0, at: T0 });
    const events = uptimeEvents({ flips: [flip(T0 - HOUR, false)], windows, at: T0, limit: JOINT_LIMIT, windowStart: { at: FROM, up: true } }, T0 + 5, "", "home");
    expect(events.map((event) => [event.type, event.id])).toEqual([
      ["flip", `flip:home:${String(T0 - HOUR)}:down`],
      ["uptime", `uptime:home:${String(T0)}`],
    ]);
    expect(events.every((event) => event.check === "home")).toBe(true);
    // The windows and the window start are those of the read: the same rules as for the shared check (AL-297).
    expect(events[1]).toMatchObject({ windows, windowStart: { at: FROM, up: true } });
  });
});

describe("the watch of the joint down time", () => {
  const ok = (down: number, spans = 1): JointReading => ({ ok: true, down, spans });
  // A reader that gives the next answer of a list, and counts its reads.
  function scripted(answers: readonly (JointReading | Error)[]) {
    let reads = 0;
    const read = async (): Promise<JointReading> => {
      const answer = answers[Math.min(reads, answers.length - 1)]!;
      reads += 1;
      if (answer instanceof Error) throw answer;
      return answer;
    };
    return { read, reads: () => reads };
  }

  it("reads at the first check, then once in each hour, and gives the watch as data of the core", async () => {
    const clock = fakeWallClock(T0);
    const reader = scripted([ok(20 * MINUTE, 2), ok(5 * MINUTE)]);
    const watch = jointWatch({ read: reader.read });
    expect(watch.joint()).toBeUndefined();
    await watch.check(clock);
    expect(reader.reads()).toBe(1);
    expect(watch.joint()).toEqual({ window: JOINT_WINDOW, limit: JOINT_LIMIT, maxAge: JOINT_MAX_AGE, since: T0, read: { down: 20 * MINUTE, spans: 2, at: T0 } });
    expect(watch.nextReadAt()).toBe(T0 + JOINT_EVERY);
    clock.set(T0 + JOINT_EVERY - 1);
    await watch.check(clock);
    expect(reader.reads()).toBe(1);
    clock.set(T0 + JOINT_EVERY);
    await watch.check(clock);
    expect(watch.joint()?.read).toEqual({ down: 5 * MINUTE, spans: 1, at: T0 + JOINT_EVERY });
    expect(watch.health()).toEqual({ what: "joint down time", at: T0 + JOINT_EVERY, failed: false, next: T0 + 2 * JOINT_EVERY });
  });

  it("keeps the last read after a failure, tells the failure, and reads again after the retry", async () => {
    const clock = fakeWallClock(T0);
    const reader = scripted([ok(HOUR), { ok: false, message: "The management API gave 503." }, new Error("socket closed"), ok(0, 0)]);
    const watch = jointWatch({ read: reader.read });
    await watch.check(clock);
    clock.set(T0 + JOINT_EVERY);
    await watch.check(clock);
    expect(watch.failure()).toBe("The management API gave 503.");
    expect(watch.joint()?.read).toEqual({ down: HOUR, spans: 1, at: T0 });
    expect(watch.health()).toMatchObject({ at: T0, failed: true, next: T0 + JOINT_EVERY + JOINT_RETRY });
    clock.set(T0 + JOINT_EVERY + JOINT_RETRY);
    await watch.check(clock);
    expect(watch.failure()).toMatch(/socket closed/);
    clock.set(T0 + JOINT_EVERY + 2 * JOINT_RETRY);
    await watch.check(clock);
    expect(watch.failure()).toBeUndefined();
    expect(watch.joint()?.read).toEqual({ down: 0, spans: 0, at: T0 + JOINT_EVERY + 2 * JOINT_RETRY });
  });

  it("refuses a sum that is not valid, and moves its times at a step of the clock", async () => {
    const clock = fakeWallClock(T0);
    const watch = jointWatch({ read: scripted([ok(-1)]).read });
    await watch.check(clock);
    expect(watch.failure()).toBe("The read of the joint down time gave no valid sum.");
    expect(watch.joint()).toEqual({ window: JOINT_WINDOW, limit: JOINT_LIMIT, maxAge: JOINT_MAX_AGE, since: T0 });
    const moved = jointWatch({ read: scripted([ok(MINUTE)]).read });
    await moved.check(clock);
    moved.shift(HOUR);
    expect(moved.joint()).toMatchObject({ since: T0 + HOUR, read: { at: T0 + HOUR } });
    // A read with no up time gives none (AL-261). A read with it gives the up time at the time of the read, and a step moves only the times.
    expect(moved.uptime()).toBeUndefined();
    const flips = [flip(T0 - HOUR, false), flip(T0 - MINUTE, true)];
    const windows = uptimeWindows({ flips, status: "up", lag: 0, at: T0 });
    const timed = jointWatch({ read: scripted([{ ok: true, down: HOUR, spans: 1, flips, windows }]).read, downLimit: 2 * HOUR });
    await timed.check(clock);
    expect(timed.uptime()).toEqual({ flips, windows, at: T0, limit: 2 * HOUR });
    timed.shift(HOUR);
    expect(timed.uptime()).toEqual({ flips, windows, at: T0 + HOUR, limit: 2 * HOUR });
    // The state at the window start moves with the time of the read (AL-297).
    const started = jointWatch({ read: scripted([{ ok: true, down: HOUR, spans: 1, flips, windows, windowStart: { at: FROM, up: true } }]).read });
    await started.check(clock);
    expect(started.uptime()?.windowStart).toEqual({ at: FROM, up: true });
    started.shift(HOUR);
    expect(started.uptime()).toMatchObject({ at: T0 + HOUR, windowStart: { at: FROM + HOUR, up: true } });
    expect(moved.nextReadAt()).toBe(T0 + HOUR + JOINT_EVERY);
  });

  it("refuses a time that is not a whole count of milliseconds above 0", () => {
    const read = scripted([ok(0)]).read;
    expect(() => jointWatch({ read, every: 0 })).toThrow(/every/);
    expect(() => jointWatch({ read, maxAge: 1.5 })).toThrow(/maxAge/);
    expect(() => jointWatch({ read, downLimit: -1 })).toThrow(/downLimit/);
  });
});
