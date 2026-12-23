import { random, seedsFrom } from "@mark1russell7/rigor-generators";
import { describe, expect, it } from "vitest";
import { LAST_LINE_LIMIT, type ChannelId, type ChannelQuota, type CopyWatch, type Coverage, type LastEndReport, type PlaceId, type ProviderBalance, type ReportId, type SourceHealth, type SourceId } from "./contracts.ts";
import { DEFAULT_CHANNEL_DOWN, type ChannelSnapshot } from "./channel-down.ts";
import { FAILURE_MESSAGE_LIMIT, failureMessage, HEALTH_FORMAT, healthPayload, HOLD_TOKEN_LIMIT, LONG_DOWN_AFTER, longDown, sourceHealthView, type HealthPayloadInput, type LastHold, type SourceHealthView } from "./health-payload.ts";
import type { Lateness } from "./lateness.ts";
import { copyReadSchema, healthPayloadSchema, lastHoldSchema, longDownSchema, sourceHealthViewSchema } from "./schemas.ts";
import { balanceStages, copyStages, quotaStages } from "./system-reports.ts";

const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4]);
const START = 1_800_000_000_000;
const NOW = START + 120_000;
const API = "api" as SourceId;
const FEED = "feed" as SourceId;
const CALL = "call" as ChannelId;
const PUSH = "push" as ChannelId;
const TEXT = "text" as ChannelId;
// A made-up key in the message of a failure. The payload must not hold it.
const KEY = "key-5f1c9a";

const healthy: SourceHealth = { source: API, state: "healthy", since: START, lastSuccess: START + 60_000, reason: "The last fetch passed." };
const failing: SourceHealth = {
  source: FEED,
  state: "failing",
  since: START + 30_000,
  lastSuccess: START,
  lastFailure: { at: START + 90_000, failure: { kind: "server", message: `The fetch of /feed?key=${KEY} gave 503.` } },
  reason: "The last 3 fetches failed: server.",
};
const late: Lateness = { expectation: "feed after api", from: API, to: FEED, state: "late", limit: { delay: 600_000, misses: 1 }, missed: ["r1" as ReportId], since: START + 100_000 };
const covered: Coverage = { place: "place:a" as PlaceId, kind: "met", sources: [API], independent: 1, proven: true, faults: ["provider:a"], commonResources: [], required: 1 };
// One copy read 10 s ago with a clock skew past its limit, and one copy with no read past its maximum age.
const skewed: CopyWatch = { copy: "copy-b", skewLimit: 2_000, maxAge: 60_000, since: START, read: { at: NOW - 10_000, skew: 5_000, sameConfig: true } };
const unread: CopyWatch = { copy: "copy-c", skewLimit: 2_000, maxAge: 60_000, since: START };
const reserve: ChannelQuota = { channel: PUSH, limit: 100, reserve: 10, used: 95, resetAt: START + 86_400_000 };
const low: ProviderBalance = { provider: "provider:call", title: "Calls", channels: [CALL], floors: [5], maxAge: 3_600_000, since: START, read: { balance: 3, currency: "USD", at: START + 1_000 } };

// Three channels: one run that opens a line, one short run, and one channel with a good call and no run.
const channels: ChannelSnapshot[] = [
  { copy: "copy-a", channel: CALL, title: "Calls", api: ["domain:call.example.com"], run: { channel: CALL, failures: 3, first: START, last: START + 60_000, kind: "server", reached: true } },
  { copy: "copy-a", channel: PUSH, title: "Push", run: { channel: PUSH, failures: 3, first: START, last: START + 30_000, kind: "timeout", reached: true }, good: START - 1_000 },
  { copy: "copy-a", channel: TEXT, title: "Texts", good: START + 100_000 },
];

const input: HealthPayloadInput = {
  at: START + 110_000,
  now: NOW,
  sources: [healthy, failing],
  lateness: [late],
  coverage: [covered],
  copies: [skewed, unread],
  quotas: [reserve],
  balances: [low],
  reads: [{ what: "replies of the texts", at: START + 100_000, failed: true, next: NOW + 300_000 }],
  channels,
};

describe("sourceHealthView", () => {
  it("keeps the time, the kind and the redacted message of the last failure", () => {
    expect(sourceHealthView(failing)).toEqual({ ...failing, lastFailure: { at: START + 90_000, kind: "server", message: "The fetch of /feed?key=[secret] gave 503." } });
    expect(JSON.stringify(sourceHealthView(failing))).not.toContain(KEY);
    expect(sourceHealthViewSchema.safeParse(sourceHealthView(failing)).success).toBe(true);
  });

  it("gives no message for a failure with an empty message", () => {
    const empty: SourceHealth = { ...failing, lastFailure: { at: START, failure: { kind: "network", message: " \n " } } };
    expect(sourceHealthView(empty).lastFailure).toEqual({ at: START, kind: "network" });
  });

  it("keeps a health with no failure as it is", () => {
    expect(sourceHealthView(healthy)).toEqual(healthy);
    expect(sourceHealthViewSchema.safeParse(sourceHealthView(healthy)).success).toBe(true);
  });
});

describe("failureMessage", () => {
  it("keeps the cause of a time-out to a host, as on 11-25 for NWWS", () => {
    expect(failureMessage("the connection failed: connect ETIMEDOUT 192.0.2.10:5222")).toBe("the connection failed: connect ETIMEDOUT 192.0.2.10:5222");
  });

  it("removes a known secret in each of its forms", () => {
    const secret = "pa ss/word";
    const message = `bad answer from https://host.example/x?k=${encodeURIComponent(secret)} with ${secret}`;
    const text = failureMessage(message, [secret]) ?? "";
    expect(text).not.toContain(secret);
    expect(text).not.toContain(encodeURIComponent(secret));
    expect(text).toBe("bad answer from https://host.example/… with [secret]");
  });

  it("removes a token of a known shape and the value after the name of a secret, with no list of secrets", () => {
    const token = `ghp_${"a".repeat(36)}`;
    expect(failureMessage(`refused: ${token}`)).toBe("refused: [secret]");
    expect(failureMessage("the reply said api_key=abc123 is not valid")).toBe("the reply said api_key=[secret] is not valid");
  });

  it("keeps the scheme and the host of a URL, and removes its path, its query and its fragment", () => {
    expect(failureMessage("no answer in 30000 ms: https://api.example.gov/points/40.7128,-74.0060?units=si#top")).toBe("no answer in 30000 ms: https://api.example.gov/…");
    expect(failureMessage("GET https://host.example gave 503")).toBe("GET https://host.example gave 503");
  });

  it("removes the user part of a URL: a user with a password, and a user only", () => {
    const withPassword = failureMessage("the fetch of https://user:p4ss@host.example/x failed");
    expect(withPassword).toBe("the fetch of https://[secret]@host.example/… failed");
    // The message of undici: the name "credentials" is a name of a secret, thus the shape secret-parameter of text takes all of the URL.
    const undici = failureMessage("Request cannot be constructed from a URL that includes credentials: https://user:p4ss@host.example/x") ?? "";
    expect(undici).not.toContain("p4ss");
    expect(undici).not.toContain("user");
    const userOnly = failureMessage("no answer: https://t0ken9f@host.example/repo.git");
    expect(userOnly).toBe("no answer: https://[secret]@host.example/…");
    // An @ in the path is not a user part.
    expect(failureMessage("GET https://host.example/@me gave 404")).toBe("GET https://host.example/… gave 404");
  });

  it("joins the white space, and cuts a long message to the limit with no split of a surrogate pair", () => {
    expect(failureMessage("a\n\n  b\tc")).toBe("a b c");
    const long = failureMessage("x".repeat(FAILURE_MESSAGE_LIMIT + 50)) ?? "";
    expect(long).toHaveLength(FAILURE_MESSAGE_LIMIT);
    expect(long.endsWith("…")).toBe(true);
    const astral = failureMessage(`${"x".repeat(FAILURE_MESSAGE_LIMIT - 2)}😀😀😀`) ?? "";
    expect(astral.length).toBeLessThanOrEqual(FAILURE_MESSAGE_LIMIT);
    expect(astral).toBe(`${"x".repeat(FAILURE_MESSAGE_LIMIT - 2)}…`);
    expect(failureMessage("x".repeat(FAILURE_MESSAGE_LIMIT))).toHaveLength(FAILURE_MESSAGE_LIMIT);
  });

  it.each(SEEDS)("gives a message that the schema of the view accepts, for each message (seed %i)", (seed) => {
    const r = random(seed);
    // The parts of a message: any code unit (a lone surrogate too), white space, a pair, a URL and a secret.
    const parts = (): string =>
      r.pick([
        () => String.fromCharCode(r.int(0, 0xffff)),
        () => r.pick([" ", "\n", "\t"]),
        () => "😀",
        () => `https://h${String(r.int(0, 9))}.example/p?q=${String(r.int(0, 99))}`,
        () => `${KEY} token=${KEY}`,
      ])();
    for (let round = 0; round < 100; round += 1) {
      const message = Array.from({ length: r.int(0, 400) }, parts).join("");
      const view = sourceHealthView({ ...failing, lastFailure: { at: START, failure: { kind: "network", message } } }, [KEY]);
      expect(sourceHealthViewSchema.safeParse(view).success).toBe(true);
      expect(view.lastFailure?.message ?? "").not.toContain(KEY);
    }
  });
});

describe("healthPayload", () => {
  const payload = healthPayload(input);

  it("removes the secrets of its input from each message", () => {
    const withSecret = healthPayload({ ...input, secrets: ["503"] });
    expect(withSecret.sources[1]?.lastFailure?.message).toBe("The fetch of /feed?key=[secret] gave [secret].");
  });

  it("gives the format, the two times and each list in the order of its input", () => {
    expect(payload.format).toBe(HEALTH_FORMAT);
    expect(payload.at).toBe(START + 110_000);
    expect(payload.now).toBe(NOW);
    expect(payload.sources.map((entry) => entry.source)).toEqual([API, FEED]);
    expect(payload.lateness).toEqual([late]);
    expect(payload.coverage).toEqual([covered]);
    expect(payload.copies.map((entry) => entry.copy)).toEqual(["copy-b", "copy-c"]);
  });

  it("gives the stages of the core at the time of the read, thus the page and the system reports agree", () => {
    expect(payload.copies).toEqual([
      { copy: "copy-b", stages: copyStages(skewed, NOW), read: skewed.read },
      { copy: "copy-c", stages: copyStages(unread, NOW) },
    ]);
    expect(payload.copies.map((entry) => entry.stages)).toEqual([["skew"], ["unread"]]);
    expect(payload.quotas).toEqual([{ quota: reserve, stages: quotaStages(reserve) }]);
    expect(payload.quotas[0]?.stages).toEqual(["low", "reserve"]);
    expect(payload.balances).toEqual([{ balance: low, stages: balanceStages(low, NOW) }]);
    expect(payload.balances[0]?.stages).toEqual(["low"]);
  });

  it("gives the address of the trace view only when its input has one", () => {
    const traceView = "https://traces.example/trace/{traceId}";
    expect("traceView" in payload).toBe(false);
    expect(healthPayloadSchema.parse(healthPayload({ ...input, traceView })).traceView).toBe(traceView);
  });

  it("gives each channel with the down flag of its run under the policy", () => {
    // The default policy opens a line after 3 failed calls over 60 s or more: the run of the push channel is too short.
    expect(DEFAULT_CHANNEL_DOWN).toEqual({ failures: 3, span: 60_000 });
    expect(payload.channels).toEqual(channels.map((channel, index) => ({ ...channel, down: index === 0, reach: "person" })));
    expect(healthPayload({ ...input, channelDown: { failures: 3, span: 30_000 } }).channels.map((entry) => entry.down)).toEqual([true, true, false]);
    expect(healthPayload({ ...input, channelDown: { failures: 4, span: 0 } }).channels.map((entry) => entry.down)).toEqual([false, false, false]);
  });

  it("tells the overdue sends of a channel with the age of the oldest, also when its down flag is false", () => {
    const hook = { copy: "copy-a", channel: "webhook" as ChannelId, title: "Webhook" };
    const told = (age: number, sends = 1) =>
      healthPayload({ ...input, channels: [hook], channelReach: { webhook: "machine" }, overdue: [{ channel: hook.channel, sends, since: NOW - age }] }).channels[0];
    const HOUR = 3_600_000;
    expect(told(39 * HOUR + 20 * 60_000, 2)).toEqual({ ...hook, down: false, reach: "machine", overdue: { sends: 2, since: NOW - 39 * HOUR - 20 * 60_000, text: "2 sends are overdue. The oldest is 39 hours after its due time." } });
    expect(told(3 * 60_000)?.overdue?.text).toBe("1 send is overdue. The oldest is 3 minutes after its due time.");
    // A step of the clock can put the due time after the read.
    expect(told(-HOUR)?.overdue?.text).toBe("1 send is overdue. The oldest is 0 hours after its due time.");
    // The overdue sends of one channel are not on another channel.
    const other = healthPayload({ ...input, channels: [hook], overdue: [{ channel: "push" as ChannelId, sends: 1, since: NOW }] });
    expect(other.channels).toEqual([{ ...hook, down: false, reach: "person" }]);
    const full = healthPayload({ ...input, channels: [hook], overdue: [{ channel: hook.channel, sends: 1, since: NOW - HOUR }] });
    expect(healthPayloadSchema.safeParse(JSON.parse(JSON.stringify(full))).success).toBe(true);
  });

  it("passes its schema after a JSON round trip, and holds no secret of a failure", () => {
    const text = JSON.stringify(payload);
    expect(text).not.toContain(KEY);
    expect(healthPayloadSchema.safeParse(JSON.parse(text))).toMatchObject({ success: true });
  });

  it("shows the end of the last run of a copy under its read, and passes its schema with and without it (AL-222)", () => {
    const lastEnd: LastEndReport = { startedAt: NOW - 5_000, lastLineAt: NOW - 40_000, block: { at: NOW - 60_000, size: 20_000, phase: "run after the good start" }, lastLine: "A line." };
    const told: CopyWatch = { ...skewed, read: { at: NOW - 10_000, skew: 5_000, sameConfig: true, lastEnd } };
    const withEnd = healthPayload({ ...input, copies: [told, unread] });
    expect(withEnd.copies[0]?.read?.lastEnd).toEqual(lastEnd);
    expect(healthPayloadSchema.safeParse(JSON.parse(JSON.stringify(withEnd)))).toMatchObject({ success: true });
    // A copy of an older build tells no end. Its read keeps the old fields, and it passes too.
    expect(payload.copies[0]?.read).toEqual({ at: NOW - 10_000, skew: 5_000, sameConfig: true });
    expect(healthPayloadSchema.safeParse(JSON.parse(JSON.stringify(payload))).success).toBe(true);
    // A run with no log gives null facts, and they pass.
    const empty: LastEndReport = { startedAt: NOW, lastLineAt: null, block: null, lastLine: null };
    expect(copyReadSchema.safeParse({ at: NOW, skew: 0, sameConfig: true, lastEnd: empty }).success).toBe(true);
  });

  it("refuses an end of the last run with a long last line, a bad block or an unknown field (AL-222)", () => {
    const read = { at: NOW, skew: 0, sameConfig: true };
    const end = { startedAt: NOW, lastLineAt: NOW - 1_000, block: null, lastLine: "A line." };
    expect(copyReadSchema.safeParse({ ...read, lastEnd: { ...end, lastLine: "x".repeat(LAST_LINE_LIMIT) } }).success).toBe(true);
    expect(copyReadSchema.safeParse({ ...read, lastEnd: { ...end, lastLine: "x".repeat(LAST_LINE_LIMIT + 1) } }).success).toBe(false);
    expect(copyReadSchema.safeParse({ ...read, lastEnd: { ...end, block: { at: NOW, size: -1, phase: "none" } } }).success).toBe(false);
    expect(copyReadSchema.safeParse({ ...read, lastEnd: { ...end, block: { at: NOW, size: 1_000, phase: "" } } }).success).toBe(false);
    expect(copyReadSchema.safeParse({ ...read, lastEnd: { ...end, extra: 1 } }).success).toBe(false);
    expect(copyReadSchema.safeParse({ ...read, lastEnd: { lastLineAt: null, block: null, lastLine: null } }).success).toBe(false);
  });

  it("tells the last hold of the runtime, and passes its schema with and without it", () => {
    const lastHold: LastHold = { token: "d1", from: NOW - 90_000, to: NOW - 30_000, expired: false };
    const held = healthPayload({ ...input, lastHold });
    expect(held.lastHold).toEqual(lastHold);
    expect(healthPayloadSchema.safeParse(JSON.parse(JSON.stringify(held)))).toMatchObject({ success: true });
    expect("lastHold" in payload).toBe(false);
    for (const bad of [{ ...lastHold, token: "" }, { ...lastHold, token: "x".repeat(HOLD_TOKEN_LIMIT + 1) }, { ...lastHold, to: null }, { ...lastHold, extra: 1 }]) {
      expect(lastHoldSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("gives a payload before the first pass, with empty lists", () => {
    // A runtime with no delivery gives no channel.
    const empty = healthPayload({ at: null, now: START, sources: [], lateness: [], coverage: [], copies: [], quotas: [], balances: [], reads: [] });
    expect(empty).toEqual({ format: HEALTH_FORMAT, at: null, now: START, sources: [], longDown: [], lateness: [], coverage: [], copies: [], quotas: [], balances: [], reads: [], channels: [] });
    expect(healthPayloadSchema.safeParse(empty).success).toBe(true);
  });

  it("refuses a payload with the raw failure of a source, of another format or with an unknown field", () => {
    const withMessage = { ...payload, sources: [failing] };
    expect(healthPayloadSchema.safeParse(withMessage).success).toBe(false);
    expect(healthPayloadSchema.safeParse({ ...payload, format: "alerts-health/0" }).success).toBe(false);
    expect(healthPayloadSchema.safeParse({ ...payload, extra: 1 }).success).toBe(false);
    // A channel with a message of a failure, or with no down flag, does not pass.
    const [call] = payload.channels;
    expect(healthPayloadSchema.safeParse({ ...payload, channels: [{ ...call, run: { ...call?.run, message: KEY } }] }).success).toBe(false);
    expect(healthPayloadSchema.safeParse({ ...payload, channels: [{ ...call, down: undefined }] }).success).toBe(false);
  });
});

describe("longDown (AL-287)", () => {
  const DAY = 86_400_000;
  const at = START + 30 * DAY;
  // A source that the server refuses with 406 since 13 days, as the feed of AL-284: its last good fetch is 13 days old.
  const refused: SourceHealthView = { source: "refused" as SourceId, state: "failing", since: at - 13 * DAY + 600_000, lastSuccess: at - 13 * DAY, lastFailure: { at: at - 60_000, kind: "server" }, reason: "The last 2 fetches failed: server." };
  // A source that failed for 2 days only: a short fault ends by itself.
  const short: SourceHealthView = { source: "short" as SourceId, state: "failing", since: at - 2 * DAY, lastSuccess: at - 2 * DAY, lastFailure: { at: at - 60_000, kind: "timeout" }, reason: "The last 2 fetches failed: timeout." };
  // A source that went silent 3 days ago after a run of failures: its age counts from its last good fetch, 20 days ago.
  const silent: SourceHealthView = { source: "silent" as SourceId, state: "silent", since: at - 3 * DAY, lastSuccess: at - 20 * DAY, reason: "No report for 3 days." };
  // A source with no good fetch at all, down since 9 days.
  const never: SourceHealthView = { source: "never" as SourceId, state: "changed", since: at - 9 * DAY, lastFailure: { at: at - DAY, kind: "refused" }, reason: "The format changed." };
  // A healthy source and a slow source with an old good fetch are not down.
  const up: SourceHealthView = { source: "up" as SourceId, state: "healthy", since: at - 40 * DAY, lastSuccess: at - 60_000, reason: "The last fetch passed." };
  const slow: SourceHealthView = { source: "slow" as SourceId, state: "slow", since: at - 10 * DAY, lastSuccess: at - 10 * DAY, reason: "The fetches are slow." };

  it("gives each down source with no good fetch for 7 days or more, from the oldest last good fetch", () => {
    expect(LONG_DOWN_AFTER).toBe(7 * DAY);
    expect(longDown([up, short, refused, slow, never, silent], at)).toEqual([
      { source: "silent", state: "silent", since: at - 20 * DAY, age: 20 * DAY },
      { source: "refused", state: "failing", since: at - 13 * DAY, age: 13 * DAY, failure: "server" },
      { source: "never", state: "changed", since: at - 9 * DAY, age: 9 * DAY, failure: "refused" },
    ]);
  });

  it("keeps a source at exactly the limit, drops one just below it, and takes a limit of its caller", () => {
    expect(longDown([refused], at - 13 * DAY + LONG_DOWN_AFTER).map((one) => one.source)).toEqual(["refused"]);
    expect(longDown([refused], at - 13 * DAY + LONG_DOWN_AFTER - 1)).toEqual([]);
    expect(longDown([short, refused], at, DAY).map((one) => one.source)).toEqual(["refused", "short"]);
  });

  it("orders two sources with the same last good fetch by their ids", () => {
    const twin = { ...refused, source: "a-twin" as SourceId };
    expect(longDown([refused, twin], at).map((one) => one.source)).toEqual(["a-twin", "refused"]);
  });

  it("goes into the health payload at the time of the read, and passes its schema", () => {
    const old: SourceHealth = { ...failing, since: NOW - 10 * DAY, lastSuccess: NOW - 12 * DAY };
    const payload = healthPayload({ ...input, sources: [healthy, old] });
    expect(payload.longDown).toEqual([{ source: FEED, state: "failing", since: NOW - 12 * DAY, age: 12 * DAY, failure: "server" }]);
    expect(healthPayload({ ...input, sources: [healthy, old], longDownAfter: 13 * DAY }).longDown).toEqual([]);
    expect(healthPayload(input).longDown).toEqual([]);
    expect(healthPayloadSchema.safeParse(JSON.parse(JSON.stringify(payload))).success).toBe(true);
    expect(longDownSchema.safeParse({ ...payload.longDown[0], failure: "other" }).success).toBe(false);
    expect(longDownSchema.safeParse({ ...payload.longDown[0], extra: 1 }).success).toBe(false);
  });
});
