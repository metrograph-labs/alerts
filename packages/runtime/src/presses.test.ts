import { fakeWallClock } from "@mark1russell7/algebra/clock";
import { describe, expect, it } from "vitest";
import {
  PRESS_CALL_SPAN,
  PRESS_READ_EVERY,
  PRESS_READ_FAILED,
  PRESS_READ_WHAT,
  PRESS_SKEW,
  pressNotes,
  pressTap,
  pressWatch,
  type PressEntry,
  type PressReading,
  type PressTap,
  type PressWatchOptions,
} from "./presses.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const T0 = Date.UTC(2026, 10, 18, 12);
const HOUR_STEP = 60 * MINUTE;
// A fake call SID: no value is real.
const key = (checkIn: string, n: number): string => `slot-b.${checkIn}.CA${String(n).padStart(32, "0")}`;
const press = (checkIn: string, n: number, at: number): PressEntry => ({ key: key(checkIn, n), checkIn, at, expiresAt: at + 60 * MINUTE });
const presses = (...list: PressEntry[]): PressReading => ({ ok: true, presses: list });

// A reader that gives the next answer of a list, and records the time `since` of each read.
function scripted(answers: readonly (PressReading | Error)[]) {
  const since: number[] = [];
  const read = async (from: number): Promise<PressReading> => {
    const answer = answers[Math.min(since.length, answers.length - 1)]!;
    since.push(from);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { read, since };
}

function watchOf(read: PressWatchOptions["read"], tap: (checkIn: string) => PressTap = () => ({ ok: true })) {
  const taps: string[] = [];
  const lines: string[] = [];
  const watch = pressWatch({
    read,
    tap: (checkIn) => {
      taps.push(checkIn);
      return tap(checkIn);
    },
    log: (line) => void lines.push(line),
  });
  return { watch, taps, lines };
}

describe("the watch of the presses", () => {
  it("reads nothing while no reminder call is open (AL-278)", async () => {
    const clock = fakeWallClock(T0);
    const reader = scripted([presses()]);
    const { watch } = watchOf(reader.read);
    expect(watch.nextReadAt()).toBeUndefined();
    await watch.check(clock);
    await clock.advance(60 * MINUTE);
    await watch.check(clock);
    expect(reader.since).toEqual([]);
    expect(watch.open(clock.now())).toBe(0);
    expect(watch.health()).toEqual({ what: PRESS_READ_WHAT, at: null, failed: false, next: null });
  });

  it("reads each 20 seconds from 20 seconds after the call, until the end of the window", async () => {
    const clock = fakeWallClock(T0);
    const reader = scripted([presses()]);
    const { watch } = watchOf(reader.read);
    watch.opened("daily", T0);
    expect(watch.open(T0)).toBe(1);
    expect(watch.nextReadAt()).toBe(T0 + PRESS_READ_EVERY);
    await watch.check(clock);
    expect(reader.since).toEqual([]);
    await clock.advance(PRESS_READ_EVERY);
    await watch.check(clock);
    // The read starts a skew before the window.
    expect(reader.since).toEqual([T0 - PRESS_SKEW]);
    expect(watch.read()).toEqual({ at: T0 + PRESS_READ_EVERY, taken: 0 });
    expect(watch.nextReadAt()).toBe(T0 + 2 * PRESS_READ_EVERY);
    // A check before the next read does not read.
    await clock.advance(PRESS_READ_EVERY - 1);
    await watch.check(clock);
    expect(reader.since).toHaveLength(1);
    // The reads of the whole window: the span of the call, each 20 seconds.
    while (clock.now() < T0 + PRESS_CALL_SPAN + MINUTE) {
      await clock.advance(SECOND);
      await watch.check(clock);
    }
    expect(reader.since).toHaveLength(PRESS_CALL_SPAN / PRESS_READ_EVERY - 1);
    expect(watch.open(clock.now())).toBe(0);
    expect(watch.nextReadAt()).toBeUndefined();
  });

  it("takes each new press of an open window one time, and closes the window", async () => {
    const clock = fakeWallClock(T0);
    const first = press("daily", 1, T0 + 5 * SECOND);
    const reader = scripted([presses(first), presses(first)]);
    const { watch, taps, lines } = watchOf(reader.read);
    watch.opened("daily", T0);
    await clock.advance(PRESS_READ_EVERY);
    await watch.check(clock);
    expect(taps).toEqual(["daily"]);
    expect(watch.read()).toEqual({ at: T0 + PRESS_READ_EVERY, taken: 1 });
    expect(watch.open(clock.now())).toBe(0);
    expect(lines).toEqual(["The press of the key 1 checked in the check-in daily."]);
    // A second call of the same check-in reads the same item again. The key counts one time.
    watch.opened("daily", clock.now());
    await clock.advance(PRESS_READ_EVERY);
    await watch.check(clock);
    expect(taps).toEqual(["daily"]);
    expect(JSON.stringify(lines)).not.toContain("CA");
  });

  it("does not take a press of a check-in with no window, or a press from before its window", async () => {
    const clock = fakeWallClock(T0);
    const reader = scripted([presses(press("evening", 2, T0 + SECOND), press("daily", 3, T0 - 30 * MINUTE))]);
    const { watch, taps } = watchOf(reader.read);
    watch.opened("daily", T0);
    await clock.advance(PRESS_READ_EVERY);
    await watch.check(clock);
    expect(taps).toEqual([]);
    expect(watch.open(clock.now())).toBe(1);
  });

  it("logs a press that the tap refuses, and keeps the window open", async () => {
    const clock = fakeWallClock(T0);
    const reader = scripted([presses(press("daily", 4, T0 + SECOND))]);
    const { watch, taps, lines } = watchOf(reader.read, () => ({ ok: false, reason: "The check-in has a code. A press does not check it in." }));
    watch.opened("daily", T0);
    await clock.advance(PRESS_READ_EVERY);
    await watch.check(clock);
    expect(taps).toEqual(["daily"]);
    expect(lines).toEqual(["The press of the check-in daily did not count: The check-in has a code. A press does not check it in."]);
    expect(watch.open(clock.now())).toBe(1);
  });

  it("moves the end of a window to the end of the cancel window, and closes it for a plan with no open cycle", () => {
    const { watch } = watchOf(scripted([presses()]).read);
    watch.opened("daily", T0);
    watch.opened("evening", T0);
    watch.opened("weekly", T0);
    watch.plans(
      [
        { checkIn: "daily", plan: { state: "grace", tellAt: T0 + 40 * MINUTE } },
        { checkIn: "evening", plan: { state: "waiting" } },
        { checkIn: "weekly", plan: { state: "reminding", tellAt: T0 + MINUTE } },
        { checkIn: "other", plan: { state: "grace", tellAt: T0 + 90 * MINUTE } },
      ],
      T0,
    );
    expect(watch.open(T0)).toBe(2);
    expect(watch.open(T0 + PRESS_CALL_SPAN)).toBe(1);
    expect(watch.open(T0 + 40 * MINUTE)).toBe(0);
    for (const state of ["told", "closed"] as const) {
      watch.plans([{ checkIn: "daily", plan: { state } }], T0);
    }
    expect(watch.open(T0)).toBe(1);
  });

  it("reads again after a failed read, and gives the note of the failure with no message of Twilio", async () => {
    const clock = fakeWallClock(T0);
    const reader = scripted([{ ok: false, message: "Twilio Sync did not give page 1 of the presses (auth): Authenticate" }, new Error("socket hang up"), presses()]);
    const { watch } = watchOf(reader.read);
    watch.opened("daily", T0);
    await clock.advance(PRESS_READ_EVERY);
    await watch.check(clock);
    expect(watch.failure()).toContain("Authenticate");
    expect(pressNotes(watch)).toEqual([PRESS_READ_FAILED]);
    expect(PRESS_READ_FAILED).not.toContain("Authenticate");
    expect(watch.health()).toMatchObject({ what: PRESS_READ_WHAT, failed: true });
    await clock.advance(PRESS_READ_EVERY);
    await watch.check(clock);
    expect(watch.failure()).toContain("socket hang up");
    await clock.advance(PRESS_READ_EVERY);
    await watch.check(clock);
    expect(watch.failure()).toBeUndefined();
    expect(pressNotes(watch)).toEqual([]);
    expect(pressNotes(undefined)).toEqual([]);
  });

  it("moves its times at a step of the wall clock", async () => {
    const clock = fakeWallClock(T0);
    const reader = scripted([presses()]);
    const { watch } = watchOf(reader.read);
    watch.opened("daily", T0);
    await clock.advance(PRESS_READ_EVERY);
    await watch.check(clock);
    watch.shift(HOUR_STEP);
    expect(watch.nextReadAt()).toBe(T0 + 2 * PRESS_READ_EVERY + HOUR_STEP);
    expect(watch.open(T0 + HOUR_STEP + MINUTE)).toBe(1);
    expect(watch.read()?.at).toBe(T0 + PRESS_READ_EVERY + HOUR_STEP);
  });

  it("refuses a time that is not above 0", () => {
    expect(() => pressWatch({ read: scripted([presses()]).read, tap: () => ({ ok: true }), every: 0 })).toThrow(/every/u);
    expect(() => pressWatch({ read: scripted([presses()]).read, tap: () => ({ ok: true }), span: -1 })).toThrow(/span/u);
  });
});

describe("pressTap", () => {
  const SECRETS: Readonly<Record<string, string>> = { CODE: "4711", DURESS: "9999" };
  const secret = (name: string): string | undefined => SECRETS[name];
  const code = { secret: "CODE" };
  const duress = { code: { secret: "DURESS" } };
  const CHECK_INS = [{ id: "daily" }, { id: "coded", code }, { id: "duress", code, duress }, { id: "keypad", code, duress, keypad: true }];

  it("takes a press of a check-in with no code as a tap with no duress", () => {
    const tapped: unknown[] = [];
    expect(pressTap(CHECK_INS, { checkIn: "daily" }, secret, (...tap) => (tapped.push(tap), true))).toEqual({ ok: true });
    expect(tapped).toEqual([["daily", false]]);
  });

  it("refuses a check-in with a code and no keypad, an unknown check-in, and a tap that the runtime refuses", () => {
    const tapped: string[] = [];
    const tap = (id: string): boolean => (tapped.push(id), false);
    for (const checkIn of ["coded", "duress", "missing"]) for (const press of [{ checkIn }, { checkIn, code: "4711" }]) expect(pressTap(CHECK_INS, press, secret, tap)).toMatchObject({ ok: false });
    expect(tapped).toEqual([]);
    expect(pressTap(CHECK_INS, { checkIn: "daily" }, secret, tap)).toEqual({ ok: false, reason: "The runtime has no such check-in." });
  });

  it("takes the usual code and the duress code of a keypad with the same answer, and refuses each other press", () => {
    const tapped: unknown[] = [];
    const tap = (...entry: [string, boolean]): boolean => (tapped.push(entry), true);
    expect(pressTap(CHECK_INS, { checkIn: "keypad", code: "4711" }, secret, tap)).toEqual({ ok: true });
    expect(pressTap(CHECK_INS, { checkIn: "keypad", code: "9999" }, secret, tap)).toEqual({ ok: true });
    expect(tapped).toEqual([["keypad", false], ["keypad", true]]);
    const refused = [{ checkIn: "keypad" }, { checkIn: "keypad", code: "" }, { checkIn: "keypad", code: "1" }, { checkIn: "keypad", code: "47110" }].map((press) => pressTap(CHECK_INS, press, secret, tap));
    for (const answer of refused) expect(answer.ok).toBe(false);
    expect(tapped).toHaveLength(2);
    // No reason holds a code.
    expect(JSON.stringify(refused)).not.toMatch(/4711|9999/u);
    // A secret with no value matches no code.
    expect(pressTap(CHECK_INS, { checkIn: "keypad", code: "4711" }, () => undefined, tap)).toMatchObject({ ok: false });
  });

  it("gives the code of a press to the tap, and logs the same line for each code with no digit", async () => {
    const said: string[][] = [];
    for (const digits of ["4711", "9999"]) {
      const lines: string[] = [];
      const taps: unknown[] = [];
      const clock = fakeWallClock(T0);
      const watch = pressWatch({
        read: async () => presses({ ...press("keypad", 1, T0 + SECOND), code: digits }),
        tap: (checkIn, sent) => pressTap(CHECK_INS, { checkIn, ...(sent === undefined ? {} : { code: sent }) }, secret, (...entry) => (taps.push(entry), true)),
        log: (line) => void lines.push(line),
      });
      watch.opened("keypad", T0);
      await clock.advance(PRESS_READ_EVERY);
      await watch.check(clock);
      expect(taps).toEqual([["keypad", digits === "9999"]]);
      expect(watch.open(clock.now())).toBe(0);
      expect(lines.join(" ") + JSON.stringify(watch.health())).not.toContain(digits);
      said.push(lines);
    }
    expect(said[0]).toHaveLength(1);
    expect(said[1]).toEqual(said[0]);
  });
});
