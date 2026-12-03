import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHANNEL_ID as PUSHOVER } from "@mark1russell7/alerts-channel-pushover";
import { openDatabase } from "@mark1russell7/sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHANCES_PERIOD,
  CHANCES_READ_FILE,
  CHANCES_RETRY,
  CHANCES_SCRIPT,
  CHANCES_WORK_FOLDER,
  chancesChildArgs,
  chancesDue,
  chancesJob,
  chancesStateText,
  parseChancesSettings,
  parseChancesState,
  runChancesChild,
  writeLiveChancesRead,
  type ChancesJobPorts,
  type ChancesRun,
  type ChancesSettings,
} from "./chances-job.ts";
import { CHANCES_READ_SCHEMA, chancesFromLog, localDate, type ChancesRead } from "./chances-read.ts";

const START = Date.parse("2026-11-01T00:00:00.000Z");
const HOURS = 48;
const END = START + (HOURS * 60 - 1) * 60_000;

/**
 * This function writes a synthetic log: two sources fetch each minute for 48 hours, with no fetch for 30 minutes in the
 * 11th hour. Each 10th fetch of `usgs` fails. Pushover has one answered call in each hour. The connection stays open.
 */
function writeLog(path: string): DatabaseSync {
  const db = openDatabase(path);
  db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL) STRICT");
  const add = db.prepare("INSERT INTO events (id, at, type, body) VALUES (?, ?, ?, ?)");
  let n = 0;
  db.exec("BEGIN");
  for (let minute = 0; minute < HOURS * 60; minute++) {
    if (minute >= 600 && minute < 630) continue;
    const time = START + minute * 60_000;
    const at = new Date(time).toISOString();
    for (const source of ["nws", "usgs"]) {
      const failed = source === "usgs" && minute % 10 === 0;
      add.run(`e${String(n++)}`, at, "fetch", JSON.stringify({ record: { source, at, ...(failed ? { failure: { kind: "network" } } : {}) } }));
    }
    if (minute % 60 === 30) add.run(`e${String(n++)}`, at, "calls", JSON.stringify({ network: time, calls: [{ channel: PUSHOVER, time }] }));
  }
  db.exec("COMMIT");
  return db;
}

function emptyLog(path: string): void {
  const db = openDatabase(path);
  db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL) STRICT");
  db.close();
}

const folders: string[] = [];
const folder = (): string => {
  const path = mkdtempSync(join(tmpdir(), "alerts-chances-"));
  folders.push(path);
  return path;
};
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("chancesFromLog", () => {
  it("measures the copy, the providers with calls and each source of a log", () => {
    const log = join(folder(), "runtime.sqlite");
    writeLog(log).close();
    const result = chancesFromLog({ log, copy: "a", days: 30 });
    expect(result).toBeDefined();
    if (result === undefined) return;
    // The log is shorter than 30 days, thus the window starts at its first event.
    expect(result.window).toEqual({ from: START, to: END });
    expect(result.read.schema).toBe(CHANCES_READ_SCHEMA);
    expect(result.read.date).toBe(localDate(END));
    expect(result.read.chances.map((chance) => chance.part)).toEqual(["program-a", "provider:pushover", "source:nws", "source:usgs"]);
    const [program, pushover, nws, usgs] = result.read.chances;
    // The gap of 30 minutes is the one down hour of the copy.
    expect(program?.unit).toBe("hour");
    expect(program?.successes).toBe((program?.trials ?? 0) - 1);
    expect(pushover?.successes).toBe(pushover?.trials);
    expect(nws?.successes).toBe(nws?.trials);
    expect(usgs?.trials).toBe(nws?.trials);
    expect(usgs?.successes).toBe((usgs?.trials ?? 0) - (usgs?.trials ?? 0) / 10);
    // Twilio has no call in the log, thus it has no record.
    expect(result.skipped.some((line) => line.startsWith("provider:twilio"))).toBe(true);
    expect(result.unknown).toEqual([]);
  });

  it("keeps only the parts of the joined stack when the input gives them", () => {
    const log = join(folder(), "runtime.sqlite");
    writeLog(log).close();
    const result = chancesFromLog({ log, copy: "a", days: 30, parts: new Set(["program-a", "source:nws"]) });
    expect(result?.read.chances.map((chance) => chance.part)).toEqual(["program-a", "source:nws"]);
    expect(result?.unknown).toEqual(["provider:pushover", "source:usgs"]);
  });

  it("gives undefined for a log with no event, and refuses a window of fewer than 2 days", () => {
    const log = join(folder(), "runtime.sqlite");
    emptyLog(log);
    expect(chancesFromLog({ log, copy: "a", days: 30 })).toBeUndefined();
    expect(() => chancesFromLog({ log, copy: "a", days: 1 })).toThrow(RangeError);
  });
});

describe("writeLiveChancesRead", () => {
  it("reads a copy of a live log, writes the file and deletes the copy", async () => {
    const home = folder();
    const live = join(home, "runtime.sqlite");
    // The writer keeps the live log open in WAL mode, as the runtime does.
    const writer = writeLog(live);
    try {
      // A copy that a stopped read left.
      mkdirSync(join(home, CHANCES_WORK_FOLDER));
      writeFileSync(join(home, CHANCES_WORK_FOLDER, "runtime.sqlite"), "old");
      const written = await writeLiveChancesRead({ live, home, copy: "a", days: 30 });
      expect(written.path).toBe(join(home, CHANCES_READ_FILE));
      const read = JSON.parse(readFileSync(written.path, "utf8")) as ChancesRead;
      expect(read.schema).toBe(CHANCES_READ_SCHEMA);
      expect(read.chances.map((chance) => chance.part)).toEqual(["program-a", "provider:pushover", "source:nws", "source:usgs"]);
      expect(existsSync(join(home, CHANCES_WORK_FOLDER))).toBe(false);
      if (process.platform !== "win32") expect(statSync(written.path).mode & 0o777).toBe(0o600);
    } finally {
      writer.close();
    }
  });

  it("keeps only the parts of the joined file", async () => {
    const home = folder();
    const live = join(home, "runtime.sqlite");
    writeLog(live).close();
    const joined = join(home, "joined.json");
    writeFileSync(joined, JSON.stringify({ parts: [{ id: "program-a" }, { id: "provider:twilio" }] }));
    const written = await writeLiveChancesRead({ live, home, copy: "a", days: 30, joined });
    expect(written.result.read.chances.map((chance) => chance.part)).toEqual(["program-a"]);
  });

  it("fails on a bad joined file or an empty log, and deletes the copy", async () => {
    const home = folder();
    const live = join(home, "runtime.sqlite");
    emptyLog(live);
    await expect(writeLiveChancesRead({ live, home, copy: "a", days: 30 })).rejects.toThrow(/no event/);
    expect(existsSync(join(home, CHANCES_WORK_FOLDER))).toBe(false);
    const joined = join(home, "joined.json");
    writeFileSync(joined, "[]");
    await expect(writeLiveChancesRead({ live, home, copy: "a", days: 30, joined })).rejects.toThrow(/not a joined stack/);
    expect(existsSync(join(home, CHANCES_WORK_FOLDER))).toBe(false);
    expect(existsSync(join(home, CHANCES_READ_FILE))).toBe(false);
  });
});

describe("parseChancesSettings", () => {
  it("gives the defaults for an empty object, and reads the fields", () => {
    expect(parseChancesSettings("{}")).toEqual({ ok: true, settings: { days: 30 } });
    expect(parseChancesSettings(JSON.stringify({ joined: "/data/joined.json", days: 14 }))).toEqual({ ok: true, settings: { joined: "/data/joined.json", days: 14 } });
  });

  it("refuses a text that is not an object of the known fields", () => {
    for (const text of ["not json", "[]", JSON.stringify({ days: 1 }), JSON.stringify({ days: 2.5 }), JSON.stringify({ joined: "" }), JSON.stringify({ joined: "/data/joined.json", path: "x" })]) {
      expect(parseChancesSettings(text).ok, text).toBe(false);
    }
  });
});

describe("the state of the weekly read", () => {
  it("reads its own text, and refuses a bad text", () => {
    for (const state of [{ state: "running", at: 5 }, { state: "passed", at: 6 }, { state: "failed", at: 7, message: "m" }] as const) {
      expect(parseChancesState(chancesStateText(state))).toEqual(state);
    }
    expect(parseChancesState("{")).toBeUndefined();
    expect(parseChancesState(JSON.stringify({ state: "done", at: 1 }))).toBeUndefined();
  });

  it("makes a read due one week after a pass, one day after a failure, and at once after running", () => {
    const at = START;
    expect(chancesDue(undefined, at)).toBe(true);
    expect(chancesDue({ state: "running", at }, at)).toBe(true);
    expect(chancesDue({ state: "passed", at }, at + CHANCES_PERIOD - 1)).toBe(false);
    expect(chancesDue({ state: "passed", at }, at + CHANCES_PERIOD)).toBe(true);
    expect(chancesDue({ state: "failed", at, message: "m" }, at + CHANCES_RETRY - 1)).toBe(false);
    expect(chancesDue({ state: "failed", at, message: "m" }, at + CHANCES_RETRY)).toBe(true);
    // A step of the clock back before the last read.
    expect(chancesDue({ state: "passed", at }, at - 1)).toBe(true);
  });
});

/** The fakes of the ports of the weekly read. */
function fakes(input: { settings?: string; state?: string; run?: (settings: ChancesSettings, signal: AbortSignal) => Promise<ChancesRun> }) {
  let now = START;
  const states: string[] = [];
  const errors: string[] = [];
  const runs: ChancesSettings[] = [];
  const ports: ChancesJobPorts = {
    now: () => now,
    readSettings: () => Promise.resolve(input.settings),
    readState: () => Promise.resolve(input.state),
    writeState: (text) => {
      states.push(text);
      return Promise.resolve();
    },
    run: (settings, signal) => {
      runs.push(settings);
      return input.run === undefined ? Promise.resolve({ ok: true }) : input.run(settings, signal);
    },
    onError: (message) => errors.push(message),
  };
  return { ports, states, errors, runs, move: (ms: number) => (now += ms), last: () => parseChancesState(states.at(-1) ?? "") };
}

describe("chancesJob", () => {
  it("does nothing with no settings file", async () => {
    const fake = fakes({});
    const job = chancesJob(fake.ports, { signal: new AbortController().signal });
    expect(await job.step()).toEqual({ kind: "off" });
    expect(await job.step()).toEqual({ kind: "off" });
    expect(fake.runs).toEqual([]);
    expect(fake.states).toEqual([]);
  });

  it("tells bad settings one time, and then does nothing", async () => {
    const fake = fakes({ settings: JSON.stringify({ days: 1 }) });
    const job = chancesJob(fake.ports, { signal: new AbortController().signal });
    expect((await job.step()).kind).toBe("bad-settings");
    expect(await job.step()).toEqual({ kind: "off" });
    expect(fake.errors).toHaveLength(1);
    expect(fake.runs).toEqual([]);
  });

  it("reads at once with no state, and again one week after the pass", async () => {
    const fake = fakes({ settings: JSON.stringify({ joined: "/data/joined.json" }) });
    const job = chancesJob(fake.ports, { signal: new AbortController().signal });
    expect(await job.step()).toEqual({ kind: "passed" });
    expect(fake.runs).toEqual([{ joined: "/data/joined.json", days: 30 }]);
    expect(fake.states.map((text) => parseChancesState(text)?.state)).toEqual(["running", "passed"]);
    fake.move(CHANCES_PERIOD - 1);
    expect(await job.step()).toEqual({ kind: "not-due" });
    fake.move(1);
    expect(await job.step()).toEqual({ kind: "passed" });
    expect(fake.runs).toHaveLength(2);
  });

  it("keeps the time of a recent pass from the state file", async () => {
    const fake = fakes({ settings: "{}", state: chancesStateText({ state: "passed", at: START - 1000 }) });
    const job = chancesJob(fake.ports, { signal: new AbortController().signal });
    expect(await job.step()).toEqual({ kind: "not-due" });
    expect(fake.runs).toEqual([]);
  });

  it("writes a failure, tells it, and tries again one day later", async () => {
    const fake = fakes({ settings: "{}", run: () => Promise.resolve({ ok: false, message: "The log has no event." }) });
    const job = chancesJob(fake.ports, { signal: new AbortController().signal });
    expect(await job.step()).toEqual({ kind: "failed", message: "The log has no event." });
    expect(fake.last()).toEqual({ state: "failed", at: START, message: "The log has no event." });
    expect(fake.errors).toHaveLength(1);
    fake.move(CHANCES_RETRY - 1);
    expect(await job.step()).toEqual({ kind: "not-due" });
    fake.move(1);
    expect((await job.step()).kind).toBe("failed");
  });

  it("starts one read at a time, and keeps running after an abort", async () => {
    const stop = new AbortController();
    let finish: (run: ChancesRun) => void = () => undefined;
    const fake = fakes({ settings: "{}", run: () => new Promise<ChancesRun>((resolve) => (finish = resolve)) });
    const job = chancesJob(fake.ports, { signal: stop.signal });
    const first = job.step();
    // The first step reads its files before the read starts.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await job.step()).toEqual({ kind: "busy" });
    stop.abort();
    finish({ ok: false, message: "stopped" });
    expect(await first).toEqual({ kind: "aborted" });
    expect(fake.last()?.state).toBe("running");
    expect(await job.step()).toEqual({ kind: "aborted" });
  });
});

describe("the child of the weekly read", () => {
  it("gives the arguments of the mode --live, with --joined only when the settings have it", () => {
    const base = { home: "/data/home", live: "/data/home/runtime.sqlite", copy: "a" };
    expect(chancesChildArgs({ ...base, settings: { days: 30 } })).toEqual([CHANCES_SCRIPT, "--live", base.live, "--home", base.home, "--copy", "a", "--days", "30"]);
    expect(chancesChildArgs({ ...base, settings: { joined: "/data/joined.json", days: 14 } }).slice(-2)).toEqual(["--joined", "/data/joined.json"]);
    expect(CHANCES_SCRIPT.endsWith("chances-read.ts")).toBe(true);
  });

  it("writes the file from a live log in a child process", async () => {
    const home = folder();
    const live = join(home, "runtime.sqlite");
    const writer = writeLog(live);
    try {
      const run = await runChancesChild({ home, live, copy: "a", settings: { days: 30 }, signal: new AbortController().signal });
      expect(run).toEqual({ ok: true });
      const read = JSON.parse(readFileSync(join(home, CHANCES_READ_FILE), "utf8")) as ChancesRead;
      expect(read.chances).toHaveLength(4);
      expect(existsSync(join(home, CHANCES_WORK_FOLDER))).toBe(false);
    } finally {
      writer.close();
    }
  }, 60_000);

  it("gives the first line of the error of a failed child", async () => {
    const home = folder();
    const live = join(home, "runtime.sqlite");
    emptyLog(live);
    const run = await runChancesChild({ home, live, copy: "a", settings: { days: 30 }, signal: new AbortController().signal });
    expect(run.ok).toBe(false);
    if (!run.ok) expect(run.message).toMatch(/no event/);
  }, 60_000);
});
