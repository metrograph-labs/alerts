import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@mark1russell7/sqlite";
import { HostScheduler } from "polite-crawler/politeness";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import { SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { captureTelemetry } from "@mark1russell7/rigor-testkit/otel";
import type { Transport } from "polite-crawler/api";
import { afterEach, describe, expect, it } from "vitest";
import { parseChancesSettings, writeLiveChancesRead } from "./chances-job.ts";
import { fetchTransmitterState, MIN_NWR_READS, nwrCount, nwrDue, NWR_HOST, nwrJob, NWR_KEEP, NWR_PATH, NWR_PERIOD, NWR_SPAN, NWR_READS_FILE, nwrReadsText, NWR_RETRY, parseNwrReads, transmitterState, type NwrJobPorts, type NwrReads, type TransmitterRead } from "./nwr-outages.ts";
import { startTelemetry } from "./telemetry.ts";

const START = Date.parse("2026-11-01T00:00:00.000Z");
const DAY = 86_400_000;
const SIGN = "KZZ99"; // a made-up call sign
/** This function gives a made-up list with one row for each pair of a call sign and a state. */
const list = (...rows: readonly (readonly [string, string])[]): string =>
  rows.map(([sign, state], index) => `ST[${String(index)}] = "ZZ";\nCALLSIGN[${String(index)}] = "${sign}";\nSTATUS[${String(index)}] = "${state}";\n`).join("");

const folders: string[] = [];
afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe("transmitterState", () => {
  it("gives the state of the transmitter, and the worst state of its rows", () => {
    expect(transmitterState(list(["KZZ11", "OUT OF SERVICE"], [SIGN, "NORMAL"]), SIGN)).toEqual({ ok: true, state: "NORMAL" });
    expect(transmitterState(list([SIGN, "NORMAL"], [SIGN, "OUT OF SERVICE"], [SIGN, "DEGRADED"]), SIGN)).toEqual({ ok: true, state: "OUT OF SERVICE" });
    expect(transmitterState(list([SIGN, "NORMAL"], [SIGN, "DEGRADED"]), SIGN)).toEqual({ ok: true, state: "DEGRADED" });
    expect(transmitterState(`CALLSIGN[0]='${SIGN}';STATUS[0]='normal '`, SIGN)).toEqual({ ok: true, state: "NORMAL" });
  });

  it("gives a problem, not a good state, for a list that it does not know", () => {
    for (const text of ["", "<html>Not found</html>", list(["KZZ11", "NORMAL"]), list([SIGN, "MAYBE"]), `CALLSIGN[0] = "${SIGN}";`, `CALLSIGN[0] = "${SIGN}"; CALLSIGN[1] = "${SIGN}"; STATUS[0] = "NORMAL";`]) {
      expect(transmitterState(text, SIGN).ok).toBe(false);
    }
  });
});

describe("the reads in the private file", () => {
  const kept: NwrReads = { callSign: SIGN, tried: START, reads: [{ at: START, out: false }] };

  it("reads back its text, and refuses a text that is not good", () => {
    expect(parseNwrReads(nwrReadsText(kept))).toEqual(kept);
    for (const text of ["", "[]", "{}", JSON.stringify({ ...kept, reads: [{ at: START }] })]) expect(parseNwrReads(text)).toBeUndefined();
  });

  it("is due one day after a good read, and 6 hours after a failed try", () => {
    expect(nwrDue(undefined, SIGN, START)).toBe(true);
    expect(nwrDue(kept, "KZZ11", START + 1)).toBe(true);
    expect(nwrDue(kept, SIGN, START - 1)).toBe(true);
    expect(nwrDue(kept, SIGN, START + NWR_PERIOD - 1)).toBe(false);
    expect(nwrDue(kept, SIGN, START + NWR_PERIOD)).toBe(true);
    const failed = { ...kept, tried: START + 1 };
    expect(nwrDue(failed, SIGN, START + NWR_RETRY)).toBe(false);
    expect(nwrDue(failed, SIGN, START + 1 + NWR_RETRY)).toBe(true);
  });

  it("counts the reads in the window", () => {
    const reads = Array.from({ length: MIN_NWR_READS + 1 }, (_, index) => ({ at: START + index * DAY, out: index === 1 }));
    expect(nwrCount({ ...kept, reads }, { from: START, to: START + 30 * DAY })).toEqual({ successes: MIN_NWR_READS, trials: MIN_NWR_READS + 1 });
    expect(nwrCount({ ...kept, reads }, { from: START + 2 * DAY, to: START + 30 * DAY })).toBeUndefined();
  });
});

describe("the setting nwr", () => {
  it("takes a call sign only", () => {
    expect(parseChancesSettings(JSON.stringify({ nwr: SIGN }))).toEqual({ ok: true, settings: { days: 30, nwr: SIGN } });
    for (const nwr of ["", "kzz99", 5, "KZZ99/../x"]) expect(parseChancesSettings(JSON.stringify({ nwr })).ok).toBe(false);
  });
});

describe("fetchTransmitterState", () => {
  const clock = { now: () => START, sleep: async () => {} };
  const pace = () => ({ scheduler: new HostScheduler(clock, 1), now: clock.now });
  const answer = (status: number, body: string): Transport => async (exchange) => {
    expect(exchange).toMatchObject({ method: "GET", url: `https://${NWR_HOST}${NWR_PATH}` });
    // The request tells no call sign.
    expect(JSON.stringify(exchange)).not.toContain(SIGN);
    return { status, statusText: status === 200 ? "OK" : "Error", headers: {}, body };
  };

  it("gives the state of a good answer, and a problem of each other answer", async () => {
    expect(await fetchTransmitterState(SIGN, pace(), answer(200, list([SIGN, "NORMAL"])))).toEqual({ ok: true, state: "NORMAL" });
    expect((await fetchTransmitterState(SIGN, pace(), answer(404, "no"))).ok).toBe(false);
    expect((await fetchTransmitterState(SIGN, pace(), () => Promise.reject(new Error("The network is down.")))).ok).toBe(false);
  });

  it("gives each read a span with its outcome and one client span of the request, and no call sign", async () => {
    const capture = captureTelemetry({ sdk: "external" });
    const context = startTelemetry({ version: "0.0.0-test", copy: "copy-a", spanProcessors: [new SimpleSpanProcessor({ exporter: capture.spanExporter })], env: {} });
    const fetched = (transport: Transport) => fetchTransmitterState(SIGN, pace(), transport);
    await fetched(answer(200, list([SIGN, "NORMAL"])));
    await fetched(answer(200, list(["KZZ11", "NORMAL"])));
    await fetched(answer(404, "no"));
    await fetched(() => Promise.reject(new Error("The network is down.")));
    const spans = await capture.spans();
    await context.shutdown();
    // The request ends before its read, so its span comes first.
    expect(spans.map((span) => [span.name, span.kind, span.attributes["http.response.status_code"], span.attributes["error.type"], span.status.code])).toEqual([
      ["GET", SpanKind.CLIENT, 200, undefined, SpanStatusCode.UNSET],
      [NWR_SPAN, SpanKind.INTERNAL, undefined, undefined, SpanStatusCode.UNSET],
      ["GET", SpanKind.CLIENT, 200, undefined, SpanStatusCode.UNSET],
      [NWR_SPAN, SpanKind.INTERNAL, undefined, "bad-list", SpanStatusCode.ERROR],
      ["GET", SpanKind.CLIENT, 404, "404", SpanStatusCode.ERROR],
      [NWR_SPAN, SpanKind.INTERNAL, undefined, "404", SpanStatusCode.ERROR],
      ["GET", SpanKind.CLIENT, undefined, "Error", SpanStatusCode.ERROR],
      [NWR_SPAN, SpanKind.INTERNAL, undefined, "ApiError", SpanStatusCode.ERROR],
    ]);
    const reads = spans.filter((span) => span.name === NWR_SPAN);
    expect(spans.filter((span) => span.kind === SpanKind.CLIENT).map((span) => span.parentSpanContext?.spanId)).toEqual(reads.map((span) => span.spanContext().spanId));
    expect(JSON.stringify(spans.map((span) => [span.attributes, span.status]))).not.toContain(SIGN);
  });
});

function fakes(input: { sign?: string; file?: string; fetch?: () => Promise<TransmitterRead>; write?: () => Promise<void> }) {
  let now = START;
  const files: string[] = [];
  const errors: string[] = [];
  let fetches = 0;
  const ports: NwrJobPorts = {
    now: () => now,
    callSign: async () => input.sign,
    read: async () => input.file,
    write: async (text) => {
      await input.write?.();
      files.push(text);
    },
    fetch: () => {
      fetches += 1;
      return input.fetch?.() ?? Promise.resolve({ ok: true, state: "NORMAL" });
    },
    onError: (message) => errors.push(message),
  };
  return { ports, files, errors, move: (ms: number) => (now += ms), fetches: () => fetches, last: () => parseNwrReads(files.at(-1) ?? "") };
}

describe("nwrJob", () => {
  const signal = new AbortController().signal;

  it("does nothing with no call sign", async () => {
    const fake = fakes({});
    const job = nwrJob(fake.ports, { signal });
    expect([await job.step(), await job.step()]).toEqual(["off", "off"]);
    expect(fake.fetches()).toBe(0);
  });

  it("reads one time each day, and drops the old reads", async () => {
    const file = nwrReadsText({ callSign: SIGN, tried: START - 2 * DAY, reads: [{ at: START - NWR_KEEP - 1, out: true }, { at: START - 2 * DAY, out: true }] });
    const fake = fakes({ sign: SIGN, file });
    const job = nwrJob(fake.ports, { signal });
    expect([await job.step(), await job.step()]).toEqual(["passed", "not-due"]);
    expect(fake.last()).toEqual({ callSign: SIGN, tried: START, reads: [{ at: START - 2 * DAY, out: true }, { at: START, out: false }] });
    fake.move(NWR_PERIOD);
    expect(await job.step()).toBe("passed");
    expect(fake.last()?.reads).toHaveLength(3);
  });

  it("keeps no read of a failed try, and tells it with no call sign", async () => {
    const fake = fakes({ sign: SIGN, fetch: () => Promise.resolve({ ok: false, problem: "The outage list has no row." }) });
    const job = nwrJob(fake.ports, { signal });
    expect([await job.step(), await job.step()]).toEqual(["failed", "not-due"]);
    expect(fake.last()).toEqual({ callSign: SIGN, tried: START, reads: [] });
    expect(fake.errors).toEqual(["The outage list has no row."]);
  });

  it("does not fetch at each pass after a write that failed, and does not replace a bad file", async () => {
    const full = fakes({ sign: SIGN, write: () => Promise.reject(new Error("The disk is full.")) });
    const job = nwrJob(full.ports, { signal });
    expect([await job.step(), await job.step()]).toEqual(["failed", "not-due"]);
    expect(full.fetches()).toBe(1);
    const bad = fakes({ sign: SIGN, file: "not json" });
    const other = nwrJob(bad.ports, { signal });
    expect([await other.step(), await other.step()]).toEqual(["failed", "off"]);
    expect(bad.files).toEqual([]);
    expect(bad.errors).toHaveLength(1);
  });

  it("does one read at a time, and writes nothing after a stop", async () => {
    const stop = new AbortController();
    let finish: (read: TransmitterRead) => void = () => undefined;
    const fake = fakes({ sign: SIGN, fetch: () => new Promise((resolve) => (finish = resolve)) });
    const job = nwrJob(fake.ports, { signal: stop.signal });
    const first = job.step();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await job.step()).toBe("busy");
    stop.abort();
    finish({ ok: true, state: "NORMAL" });
    expect(await first).toBe("aborted");
    expect(fake.files).toEqual([]);
  });
});

describe("the weather radio in the file of the chances", () => {
  it("comes from the reads in the private folder", async () => {
    const home = mkdtempSync(join(tmpdir(), "alerts-nwr-"));
    folders.push(home);
    const live = join(home, "runtime.sqlite");
    const db = openDatabase(live);
    db.exec("CREATE TABLE events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL) STRICT");
    for (const [index, time] of [START, START + 10 * DAY].entries()) db.prepare("INSERT INTO events (id, at, type, body) VALUES (?, ?, 'fetch', ?)").run(`e${String(index)}`, new Date(time).toISOString(), JSON.stringify({ record: { source: "nws", at: time } }));
    db.close();
    const reads = Array.from({ length: 8 }, (_, index) => ({ at: START + (index + 1) * DAY, out: index === 0 }));
    writeFileSync(join(home, NWR_READS_FILE), nwrReadsText({ callSign: SIGN, tried: START + 8 * DAY, reads }));
    const { result } = await writeLiveChancesRead({ live, home, copy: "a", days: 30 });
    expect(result.read.chances.find((chance) => chance.part === "source:nwr")).toMatchObject({ successes: 7, trials: 8, unit: "fetch", method: "outage-list" });
    expect(JSON.stringify(result)).not.toContain(SIGN);
    writeFileSync(join(home, NWR_READS_FILE), "not json");
    await expect(writeLiveChancesRead({ live, home, copy: "a", days: 30 })).rejects.toThrow(NWR_READS_FILE);
  });
});
