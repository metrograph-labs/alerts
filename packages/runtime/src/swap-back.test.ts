import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EVENT_TYPES } from "./events.ts";
import { readLive, slotsOf, swapLink, type Slots } from "./slots.ts";
import {
  eventTypesOf,
  newEventTypes,
  parseSwapRecord,
  SWAP_BACK_SPAN,
  SWAP_BACK_STOPS,
  SWAP_FILE,
  startAfterSwapBack,
  swapBackEntry,
  swapBackStep,
  swapBackWatch,
  swapRecordText,
  type SwapRecord,
} from "./swap-back.ts";

const AT = "2026-11-28T20:00:00.000Z";
const T0 = Date.parse(AT);
const record = (over: Partial<SwapRecord> = {}): SwapRecord => ({ format: 1, from: "a", to: "b", at: AT, newTypes: [], ...over });

describe("the swap record", () => {
  it("reads its own text again", () => {
    for (const each of [record(), record({ newTypes: null }), record({ newTypes: ["new-kind"], back: "2026-11-28T20:05:00.000Z" })]) {
      expect(parseSwapRecord(swapRecordText(each))).toEqual(each);
    }
  });

  it("gives no record for a bad text", () => {
    for (const text of [undefined, "", "{", "[]", JSON.stringify({ ...record(), format: 2 }), JSON.stringify({ ...record(), to: "a" }), JSON.stringify({ ...record(), at: "no time" }), JSON.stringify({ ...record(), newTypes: [1] }), JSON.stringify({ ...record(), back: 5 })]) {
      expect(parseSwapRecord(text)).toBeUndefined();
    }
  });
});

describe("the event types of a slot", () => {
  it("reads the list EVENT_TYPES of the present events.ts", async () => {
    const text = await readFile(new URL("./events.ts", import.meta.url), "utf8");
    expect(eventTypesOf(text)).toEqual([...EVENT_TYPES]);
  });

  it("gives no list for a text with no list", () => {
    expect(eventTypesOf(undefined)).toBeUndefined();
    expect(eventTypesOf("export const OTHER = [\"a\"];")).toBeUndefined();
  });

  it("gives the new types of the target, or null when a list did not read", () => {
    expect(newEventTypes(["a", "b"], ["a", "b"])).toEqual([]);
    expect(newEventTypes(["a"], ["a", "b"])).toEqual(["b"]);
    expect(newEventTypes(["a", "b"], ["a"])).toEqual([]);
    expect(newEventTypes(undefined, ["a"])).toBeNull();
    expect(newEventTypes(["a"], undefined)).toBeNull();
  });
});

describe("the entries of the log of the group", () => {
  it("gives a stop with its code and a ready start of the runtime", () => {
    expect(swapBackEntry("warn", "runtime stopped: it exited with the code 1", { program: "runtime", pid: 1, code: 1, signal: null })).toEqual({ kind: "stop", code: 1 });
    expect(swapBackEntry("warn", "runtime stopped: it exited with the signal SIGKILL", { program: "runtime", pid: 1, code: null, signal: "SIGKILL" })).toEqual({ kind: "stop", code: null });
    expect(swapBackEntry("info", "runtime is ready", { program: "runtime" })).toEqual({ kind: "ready" });
    expect(swapBackEntry("info", "runtime starts again in 1000 ms", { program: "runtime" })).toBeUndefined();
    expect(swapBackEntry("warn", "other stopped: it exited with the code 1", { program: "other", code: 1, signal: null })).toBeUndefined();
  });
});

describe("the rule of the swap back", () => {
  const failed = { stops: SWAP_BACK_STOPS, ready: false };

  it("swaps back after the stops with no ready start", () => {
    expect(swapBackStep(record(), failed, T0 + 60_000)).toEqual({ kind: "back" });
    expect(swapBackStep(record(), { stops: SWAP_BACK_STOPS - 1, ready: false }, T0 + 60_000)).toEqual({ kind: "none" });
  });

  it("does not swap back after a ready start, after the span, after a swap back, or with no record", () => {
    expect(swapBackStep(record(), { stops: 9, ready: true }, T0 + 60_000)).toEqual({ kind: "none" });
    expect(swapBackStep(record(), failed, T0 + SWAP_BACK_SPAN + 1)).toEqual({ kind: "none" });
    // The span holds the first stop (AL-246): a third stop after the span swaps back, and a first stop after it does not.
    expect(swapBackStep(record(), { ...failed, firstStop: T0 + 60_000 }, T0 + 3 * SWAP_BACK_SPAN)).toEqual({ kind: "back" });
    expect(swapBackStep(record(), { ...failed, firstStop: T0 + SWAP_BACK_SPAN + 1 }, T0 + 3 * SWAP_BACK_SPAN)).toEqual({ kind: "none" });
    expect(swapBackStep(record({ back: AT }), failed, T0 + 60_000)).toEqual({ kind: "none" });
    expect(swapBackStep(undefined, failed, T0 + 60_000)).toEqual({ kind: "none" });
  });

  it("refuses when the new code adds an event type, or when the types did not read", () => {
    expect(swapBackStep(record({ newTypes: ["new-kind"] }), failed, T0 + 60_000)).toMatchObject({ kind: "refuse", reason: expect.stringContaining("new-kind") });
    expect(swapBackStep(record({ newTypes: null }), failed, T0 + 60_000)).toMatchObject({ kind: "refuse" });
  });
});

describe("the watch of the swap back", () => {
  let root: string;
  let slots: Slots;
  let host: string;
  let lines: string[];
  let now: number;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "swap-back-"));
    slots = slotsOf(join(root, "live"));
    host = join(root, "host");
    await Promise.all([mkdir(slots.a), mkdir(slots.b), mkdir(host)]);
    await swapLink(slots.live, slots.b);
    lines = [];
    now = T0 + 1_000;
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const writeRecord = (value: SwapRecord): Promise<void> => writeFile(join(host, SWAP_FILE), swapRecordText(value));
  const readSwapFile = async (): Promise<SwapRecord | undefined> => parseSwapRecord(await readFile(join(host, SWAP_FILE), "utf8"));
  const watchOf = (locked?: (work: () => Promise<void>) => Promise<void>) =>
    swapBackWatch({ hostFolder: host, slots, wall: () => now, line: (text) => lines.push(text), ...(locked === undefined ? {} : { locked }) });
  const stops = (watch: ReturnType<typeof watchOf>, count: number, code: number | null = 1): void => {
    for (let index = 0; index < count; index += 1) watch.entry({ kind: "stop", code });
  };

  it("points the live path back at the old slot after the failed starts, one time", async () => {
    await writeRecord(record());
    const watch = watchOf();
    stops(watch, SWAP_BACK_STOPS);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
    expect((await readSwapFile())?.back).toBe(new Date(now).toISOString());
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("swapped the live path back to slot a");
    // More stops after the swap back change nothing.
    stops(watch, SWAP_BACK_STOPS);
    await watch.settled();
    expect(lines).toHaveLength(1);
  });

  it("does not count a stop with the code 0, a planned end", async () => {
    await writeRecord(record());
    const watch = watchOf();
    stops(watch, SWAP_BACK_STOPS, 0);
    stops(watch, SWAP_BACK_STOPS - 1);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
    stops(watch, 1, null);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
  });

  it("does not swap back after a ready start of the new code", async () => {
    await writeRecord(record());
    const watch = watchOf();
    watch.entry({ kind: "ready" });
    stops(watch, SWAP_BACK_STOPS * 2);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
    expect(lines).toEqual([]);
  });

  it("does not count the entries before the time of the swap", async () => {
    await writeRecord(record());
    const watch = watchOf();
    now = T0 - 1_000;
    stops(watch, SWAP_BACK_STOPS);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
  });

  it("writes one line and keeps the link when the new code adds an event type", async () => {
    await writeRecord(record({ newTypes: ["new-kind"] }));
    const watch = watchOf();
    stops(watch, SWAP_BACK_STOPS + 2);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("does not swap back");
    expect((await readSwapFile())?.back).toBeUndefined();
  });

  // On 2026-11-29 a stop of the unit made a new supervisor, and its count in memory started again (AL-246).
  it("keeps the count across a new supervisor, and counts each stop after a long span", async () => {
    await writeRecord(record());
    const first = watchOf();
    stops(first, 1);
    await first.settled();
    now = T0 + SWAP_BACK_SPAN / 2;
    const second = watchOf();
    stops(second, SWAP_BACK_STOPS - 2);
    await second.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
    // The ready window grows at each failed start, thus the last stop comes after the span.
    now = T0 + 2 * SWAP_BACK_SPAN;
    const third = watchOf();
    stops(third, 1);
    await third.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
    expect(lines.at(-1)).toContain(`stopped ${String(SWAP_BACK_STOPS)} times`);
  });

  // On 2026-11-29 the next start came 2.5 s after the third stop, before the swap back (AL-252).
  it("gives a hook before the start that ends after the swap back", async () => {
    await writeRecord(record());
    const watch = watchOf();
    await startAfterSwapBack(() => undefined)();
    stops(watch, SWAP_BACK_STOPS);
    await startAfterSwapBack(() => watch)();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
  });

  it("starts the count again at a new swap record", async () => {
    await writeRecord(record());
    const watch = watchOf();
    stops(watch, SWAP_BACK_STOPS - 1);
    await watch.settled();
    now = T0 + 120_000;
    await writeRecord(record({ at: new Date(T0 + 60_000).toISOString() }));
    stops(watch, SWAP_BACK_STOPS - 1);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
    stops(watch, 1);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
  });

  it("waits for the next stop when a deploy holds the lock", async () => {
    await writeRecord(record());
    let held = true;
    const watch = watchOf(async (work) => {
      if (held) throw new Error("The process 7 holds the deploy lock: another deploy runs.");
      await work();
    });
    stops(watch, SWAP_BACK_STOPS);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
    expect(lines.at(-1)).toContain("holds the deploy lock");
    held = false;
    stops(watch, 1);
    await watch.settled();
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "a" });
  });

  it("does not swap back when the live path names another slot, or the old slot has a foreign link", async () => {
    await writeRecord(record());
    await swapLink(slots.live, slots.a);
    const moved = watchOf();
    stops(moved, SWAP_BACK_STOPS);
    await moved.settled();
    expect(lines.at(-1)).toContain("does not name slot b");
    expect((await readSwapFile())?.back).toBeUndefined();

    await swapLink(slots.live, slots.b);
    await mkdir(join(slots.a, "node_modules"), { recursive: true });
    await mkdir(join(root, "elsewhere"));
    await symlink(join(root, "elsewhere"), join(slots.a, "node_modules", "pkg"), "junction");
    const foreign = watchOf();
    stops(foreign, SWAP_BACK_STOPS);
    await foreign.settled();
    expect(lines.at(-1)).toContain("outside its folder");
    expect(await readLive(slots)).toMatchObject({ kind: "link", slot: "b" });
  });
});
