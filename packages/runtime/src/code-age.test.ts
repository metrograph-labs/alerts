import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { CODE_AGE_CHECK, CODE_AGE_LEVELS, codeAge, codeAgeOf, codeAgeRequest } from "./code-age.ts";
import { driftOf } from "./drift.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const AGENT = "alerts-runtime (test)";
const body = (ahead: unknown): string => JSON.stringify({ status: "ahead", ahead_by: ahead, behind_by: 0 });

/** The check with a fake transport that gives one reply, or that throws. */
function checkOf(reply: { readonly status: number; readonly body: string } | Error) {
  const urls: string[] = [];
  const check = codeAge({
    commit: COMMIT,
    pace: { scheduler: new HostScheduler({ now: () => 0, sleep: async () => undefined }, 1), now: () => 0 },
    transport: async (exchange) => {
      urls.push(exchange.url);
      if (reply instanceof Error) throw reply;
      return { statusText: "", headers: {}, ...reply };
    },
    userAgent: AGENT,
  });
  return { check, urls };
}

describe("the age of the code of a copy", () => {
  it("asks the public compare of the commit with main, with no key", () => {
    const request = codeAgeRequest(COMMIT, AGENT);
    expect(request).toMatchObject({ method: "GET", body: null, headers: { "user-agent": AGENT } });
    expect(new URL(request.url).pathname).toMatch(new RegExp(`/compare/${COMMIT}\\.\\.\\.main$`));
    expect(Object.keys(request.headers).sort()).toEqual(["accept", "user-agent"]);
  });

  it("gives no change below the first level, then one change with the highest level", () => {
    const [first] = CODE_AGE_LEVELS;
    expect(codeAgeOf(body(0))).toEqual({ ok: true, changes: 0, steps: [] });
    expect(codeAgeOf(body(first! - 1))).toEqual({ ok: true, changes: 0, steps: [] });
    for (const [index, level] of CODE_AGE_LEVELS.entries()) {
      const next = CODE_AGE_LEVELS[index + 1] ?? level * 10;
      const reading = { ok: true, changes: 1, steps: [`${String(level)}-or-more`] };
      // A new commit of main in the same level gives the same reading, thus no new notice.
      expect(codeAgeOf(body(level))).toEqual(reading);
      expect(codeAgeOf(body(next - 1))).toEqual(reading);
    }
  });

  it("gives a name that the drift report keeps", () => {
    for (const name of [CODE_AGE_CHECK, ...CODE_AGE_LEVELS.map((level) => `${String(level)}-or-more`)]) {
      expect(driftOf("setup", 0, `check: ${name}: a reason`)).toEqual({ ok: true, changes: 1, steps: [name] });
    }
  });

  it("fails the read with no valid count", () => {
    for (const text of ["", "null", "[]", "{}", body("5"), body(-1), body(1.5)]) expect(codeAgeOf(text), text).toEqual({ ok: false, message: "The compare answer has no count of commits." });
  });

  it("reads the answer of GitHub, and fails at another status and at a cut", async () => {
    const signal = new AbortController().signal;
    const good = checkOf({ status: 200, body: body(146) });
    expect(await good.check.read(signal, 0)).toEqual({ ok: true, changes: 1, steps: ["100-or-more"] });
    expect(good.urls).toEqual([codeAgeRequest(COMMIT, AGENT).url]);
    // A commit that is not in the public repository gives 404. It is a failed read, not a copy with new code.
    expect(await checkOf({ status: 404, body: "{}" }).check.read(signal, 0)).toMatchObject({ ok: false, message: expect.stringContaining("404") });
    expect(await checkOf(new Error("The connection was cut.")).check.read(signal, 0)).toMatchObject({ ok: false });
  });

  it("throws at a stop, thus the stop is not a failed read", async () => {
    const stop = new AbortController();
    stop.abort(new Error("The runtime stops."));
    await expect(checkOf(new Error("The connection was cut.")).check.read(stop.signal, 0)).rejects.toThrow();
  });
});
