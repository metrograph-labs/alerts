import { fakeClock } from "@mark1russell7/algebra/clock";
import { describe, expect, it } from "vitest";
import { HOLD_FIRST, HOLD_LIMIT_MS, HOLD_POLL_MS, heldPath, heldToken, holdPath, holdStep, holdText, holdWatch, parseHold, type HoldMark, type HoldPorts } from "./hold.ts";

const T0 = Date.parse("2026-11-30T17:00:00.000Z");
const FOLDER = "/srv/alerts/host";
const mark = (token: string, until = T0 + 60_000): HoldMark => ({ token, until });

describe("the text of a hold mark (AL-259)", () => {
  it("reads the text that it writes", () => {
    expect(parseHold(holdText(mark("a1")))).toEqual(mark("a1"));
  });

  it("gives no mark for a missing file or a bad text", () => {
    for (const text of [null, "", "not json", "[]", "null", '{"token":"","until":1}', '{"token":"a","until":"1"}', `{"token":"${"x".repeat(65)}","until":1}`]) {
      expect(parseHold(text)).toBeUndefined();
    }
  });

  it("reads the token of the answer", () => {
    expect(heldToken("a1\r\n")).toBe("a1");
    expect(heldToken("  \n")).toBeUndefined();
    expect(heldToken(null)).toBeUndefined();
  });
});

describe("one read of the hold mark", () => {
  it("stops a runtime that runs for a live mark, then does nothing for the same mark", () => {
    const first = holdStep(null, mark("a"), T0);
    expect(first).toEqual({ state: "a", action: { kind: "stop", token: "a" } });
    expect(holdStep(first.state, mark("a"), T0 + 1).action).toEqual({ kind: "none" });
  });

  it("only answers a new token when no runtime runs", () => {
    expect(holdStep("a", mark("b"), T0)).toEqual({ state: "b", action: { kind: "answer", token: "b" } });
    expect(holdStep(HOLD_FIRST, mark("a"), T0)).toEqual({ state: "a", action: { kind: "answer", token: "a" } });
  });

  it("starts the runtime when the mark goes or ends", () => {
    expect(holdStep("a", undefined, T0)).toEqual({ state: null, action: { kind: "start", expired: false } });
    expect(holdStep("a", mark("a", T0), T0)).toEqual({ state: null, action: { kind: "start", expired: true } });
    expect(holdStep(HOLD_FIRST, undefined, T0).action).toEqual({ kind: "start", expired: false });
    expect(holdStep(null, undefined, T0).action).toEqual({ kind: "none" });
    expect(holdStep(null, mark("a", T0 - 1), T0).action).toEqual({ kind: "none" });
  });

  it("holds nothing for a mark that ends more than HOLD_LIMIT_MS after the read", () => {
    expect(holdStep(null, mark("a", T0 + HOLD_LIMIT_MS), T0).action).toEqual({ kind: "stop", token: "a" });
    expect(holdStep(null, mark("a", T0 + HOLD_LIMIT_MS + 1), T0).action).toEqual({ kind: "none" });
    expect(holdStep("a", mark("a", T0 + HOLD_LIMIT_MS + 1), T0)).toEqual({ state: null, action: { kind: "start", expired: true } });
  });
});

/** A host folder in memory, a fake clock and a runtime that records its starts and stops. */
function host(files: Record<string, string> = {}) {
  const clock = fakeClock(0);
  const events: string[] = [];
  const lines: string[] = [];
  let failRead = false;
  const ports: HoldPorts = {
    read: async (path) => {
      if (failRead) throw new Error("EBUSY");
      return files[path] ?? null;
    },
    write: async (path, text) => {
      files[path] = text;
    },
    remove: async (path) => {
      delete files[path];
    },
    clock,
    wall: () => T0 + clock.now(),
  };
  const watch = holdWatch(FOLDER, { stop: async () => void events.push("stop"), start: () => void events.push("start") }, ports, (text) => void lines.push(text));
  return { clock, events, lines, files, watch, failRead: (value: boolean) => (failRead = value) };
}

describe("the watch of the hold in the supervisor", () => {
  it("starts the runtime at the first read with no mark, and stops it for a deploy until the release", async () => {
    const h = host();
    await h.watch.start();
    expect(h.events).toEqual(["start"]);
    h.files[holdPath(FOLDER)] = holdText(mark("d1"));
    await h.clock.advance(HOLD_POLL_MS);
    expect(h.events).toEqual(["start", "stop"]);
    expect(heldToken(h.files[heldPath(FOLDER)] ?? null)).toBe("d1");
    await h.clock.advance(HOLD_POLL_MS * 3);
    expect(h.events).toEqual(["start", "stop"]);
    delete h.files[holdPath(FOLDER)];
    await h.clock.advance(HOLD_POLL_MS);
    expect(h.events).toEqual(["start", "stop", "start"]);
    expect(h.files[heldPath(FOLDER)]).toBeUndefined();
  });

  it("keeps the runtime stopped at a start with a live mark, and starts it at the end time of the mark", async () => {
    const h = host({ [holdPath(FOLDER)]: holdText(mark("d1", T0 + 3 * HOLD_POLL_MS)) });
    await h.watch.start();
    expect(h.events).toEqual([]);
    expect(heldToken(h.files[heldPath(FOLDER)] ?? null)).toBe("d1");
    await h.clock.advance(3 * HOLD_POLL_MS);
    expect(h.events).toEqual(["start"]);
    expect(h.lines.join("\n")).toContain("time limit");
  });

  it("starts the runtime when the first read fails, and changes nothing for a later read error", async () => {
    const h = host();
    h.failRead(true);
    await h.watch.start();
    expect(h.events).toEqual(["start"]);
    await h.clock.advance(HOLD_POLL_MS * 2);
    expect(h.events).toEqual(["start"]);
  });

  it("reads no more after the end", async () => {
    const h = host();
    await h.watch.start();
    h.watch.end();
    h.files[holdPath(FOLDER)] = holdText(mark("d1"));
    await h.clock.advance(HOLD_POLL_MS * 2);
    expect(h.events).toEqual(["start"]);
    expect(h.clock.pending).toBe(0);
  });
});
