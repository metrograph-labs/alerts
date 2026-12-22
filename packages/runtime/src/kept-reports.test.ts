import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeWallClock } from "@mark1russell7/algebra/clock";
import type { OpenReport, OpenReports } from "@mark1russell7/alerts-source-statuspage";
import fc from "fast-check";
import type { Transport } from "polite-crawler/api";
import { afterEach, describe, expect, it } from "vitest";
import {
  keepReports,
  KEPT_EVERY,
  KEPT_FOR,
  KEPT_GAP,
  KEPT_PAGES,
  KEPT_REPORTS_FILE,
  KEPT_REPORTS_FORMAT,
  keptReportsWatch,
  measureKept,
  openKeptReports,
  parseKeptPages,
  type KeptState,
} from "./kept-reports.ts";
import { sourcePace } from "./instance.ts";
import { DAY_MS, HISTORY_GAPS, HOUR_MS, MIN_WINDOW_DAYS } from "./placement-chances.ts";

const T0 = Date.UTC(2026, 10, 1);
const PAGE = KEPT_PAGES[0]!;
// Two invented bodies in the format of the feed.
const feedOf = (entries: string): string => `<feed xmlns="http://www.w3.org/2005/Atom"><title>Status</title>${entries}</feed>`;
const EMPTY_FEED = feedOf("");
const ONE_REPORT_FEED = feedOf('<entry><id>https://status.hetzner.com/11111111-1111-4111-8111-111111111111/1</id><title>Network outage</title><category term="Network"/></entry>');
const outage: OpenReport = { id: "a", title: "Network outage in FSN1", systems: ["Network"], start: T0 + 2 * DAY_MS };
const slow: OpenReport = { id: "b", title: "Slow orders", systems: ["General"] };
const read = (...reports: readonly OpenReport[]): OpenReports => ({ reports, skipped: 0 });

const folders: string[] = [];
const pathOf = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "alerts-kept-reports-"));
  folders.push(folder);
  return join(folder, KEPT_REPORTS_FILE);
};
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

// The state after one read in each hour. `openAt` gives the open reports at a time.
function reads(hours: number, openAt: (at: number) => readonly OpenReport[]): KeptState {
  let state: KeptState | undefined;
  for (let hour = 0; hour <= hours; hour += 1) state = keepReports(state, read(...openAt(T0 + hour * HOUR_MS)), T0 + hour * HOUR_MS);
  return state!;
}

describe("the kept reports of a page", () => {
  it("ends a report at the first read without it, and opens it again when it comes back", () => {
    const first = keepReports(undefined, read(outage, slow), T0);
    const second = keepReports(first, read(slow), T0 + KEPT_EVERY);
    expect(second.reports).toEqual([{ ...outage, seen: T0, gone: T0 + KEPT_EVERY }, { ...slow, seen: T0 }]);
    const third = keepReports(second, read(outage), T0 + 2 * KEPT_EVERY);
    expect(third).toEqual({ since: T0, last: T0 + 2 * KEPT_EVERY, reports: [{ ...slow, seen: T0, gone: T0 + 2 * KEPT_EVERY }, { ...outage, seen: T0 }] });
  });

  it("uses the end that the page told only when it is past at the first read without the report", () => {
    const told = { ...slow, end: T0 + 60_000 };
    expect(keepReports(keepReports(undefined, read(told), T0), read(), T0 + KEPT_EVERY).reports[0]!.gone).toBe(T0 + 60_000);
    const future = { ...slow, end: T0 + DAY_MS };
    expect(keepReports(keepReports(undefined, read(future), T0), read(), T0 + KEPT_EVERY).reports[0]!.gone).toBe(T0 + KEPT_EVERY);
  });

  it("ends no report at a read with a skipped entry", () => {
    const state = keepReports(keepReports(undefined, read(outage), T0), { reports: [], skipped: 1 }, T0 + KEPT_EVERY);
    expect(state.reports).toEqual([{ ...outage, seen: T0 }]);
  });

  it("starts the window again after a time with no read, and ignores a small step of the clock back", () => {
    const state = keepReports(undefined, read(outage), T0);
    expect(keepReports(state, read(), T0 + KEPT_GAP).since).toBe(T0);
    expect(keepReports(state, read(slow), T0 + KEPT_GAP + 1)).toEqual({ since: T0 + KEPT_GAP + 1, last: T0 + KEPT_GAP + 1, reports: [{ ...slow, seen: T0 + KEPT_GAP + 1 }] });
    expect(keepReports(state, read(), T0 - 1)).toBe(state);
    expect(keepReports(state, read(), T0 - KEPT_GAP - 1).since).toBe(T0 - KEPT_GAP - 1);
  });

  it("drops an ended report and the start of the window after the kept time", () => {
    const old: KeptState = { since: T0 - KEPT_FOR - DAY_MS, last: T0, reports: [{ ...outage, seen: T0 - KEPT_FOR - DAY_MS, gone: T0 - KEPT_FOR }, { ...slow, seen: T0 - KEPT_FOR }] };
    expect(keepReports(old, read(slow), T0 + 1)).toEqual({ since: T0 + 1 - KEPT_FOR, last: T0 + 1, reports: [{ ...slow, seen: T0 - KEPT_FOR }] });
  });

  it("keeps each report that is open at a read, too long by one interval at most", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.integer({ min: 0, max: 200 }), fc.integer({ min: 1, max: 100 })), { maxLength: 8 }), (spans) => {
        // Each span is in units of a third of an hour, thus some spans start and end between two reads.
        const third = HOUR_MS / 3;
        const all = spans.map(([from, size], index) => ({ id: String(index), title: "Network outage", systems: [], start: T0 + from * third, until: T0 + (from + size) * third }));
        const state = reads(120, (at) => all.filter((each) => each.start <= at && at < each.until).map(({ until: _until, ...report }) => report));
        for (const { id, start, until } of all) {
          const kept = state.reports.find((report) => report.id === id);
          const firstRead = T0 + Math.ceil((start - T0) / HOUR_MS) * HOUR_MS;
          expect(kept !== undefined).toBe(firstRead < until);
          if (kept === undefined) continue;
          expect(kept.gone).toBeDefined();
          expect(kept.gone! - until).toBeGreaterThanOrEqual(0);
          expect(kept.gone! - until).toBeLessThan(HOUR_MS);
        }
      }),
      { seed: 20261222, numRuns: 100 },
    );
  });
});

describe("the measure of the kept reports", () => {
  const withOutage = (at: number): readonly OpenReport[] => [slow, ...(at >= T0 + 2 * DAY_MS && at < T0 + 2 * DAY_MS + 5 * HOUR_MS ? [outage] : [])];

  it("gives a gap before 30 days of reads, and a measured input after them", () => {
    const early = measureKept(PAGE, reads(MIN_WINDOW_DAYS * 24 - 1, withOutage));
    expect(early.ok).toBe(false);
    const measured = measureKept(PAGE, reads(MIN_WINDOW_DAYS * 24, withOutage), 365, ["fsn1", "hel1"]);
    if (!measured.ok) throw new Error(measured.reason);
    expect(measured.measures.map((measure) => [measure.input.id.includes("fsn1"), measure.down.hours, measure.down.downHours])).toEqual([
      [false, 720, 0],
      [true, 720, 5],
      [false, 720, 0],
    ]);
    expect(measured.measures[1]!.input.source).toContain("status.hetzner.com/en.atom from 2026-11-01 to 2026-12-01 (30 days)");
  });

  it("ends the window at the last read, because the file has no evidence after it", () => {
    const state = reads(MIN_WINDOW_DAYS * 24, withOutage);
    const measured = measureKept(PAGE, state);
    if (!measured.ok) throw new Error(measured.reason);
    expect(measured.measures[0]!.window).toEqual({ from: T0, to: state.last });
  });

  it("counts an open failure with no region for the provider, up to the last read", () => {
    const wide = { id: "c", title: "Network outage", systems: [], start: T0 + DAY_MS };
    const measured = measureKept(PAGE, reads(MIN_WINDOW_DAYS * 24, () => [wide]));
    if (!measured.ok) throw new Error(measured.reason);
    expect(measured.measures[0]!.down.downHours).toBe(29 * 24);
  });

  it("tells how to start the reads when the file has no read", () => {
    expect(measureKept(PAGE, undefined)).toMatchObject({ ok: false, reason: expect.stringContaining("kept-pages.json") });
    // Each kept page has a gap that names the reason before its 30 days.
    expect(HISTORY_GAPS.map((gap) => gap.provider)).toEqual(expect.arrayContaining(KEPT_PAGES.map((page) => page.provider)));
  });
});

describe("the file of the kept reports", () => {
  it("keeps the reports across a start", () => {
    const path = pathOf();
    openKeptReports(path).add("hetzner", read(outage), T0);
    const again = openKeptReports(path);
    again.add("hetzner", read(), T0 + KEPT_EVERY);
    expect(openKeptReports(path).state("hetzner")).toEqual({ since: T0, last: T0 + KEPT_EVERY, reports: [{ ...outage, seen: T0, gone: T0 + KEPT_EVERY }] });
    expect(JSON.parse(readFileSync(path, "utf8")).format).toBe(KEPT_REPORTS_FORMAT);
  });

  it.each([
    ["not JSON", "{"],
    ["not a file of kept reports", '{"format":"other","pages":{}}'],
  ])("tells the problem of a file that is %s, and starts empty", (text, body) => {
    const path = pathOf();
    writeFileSync(path, body);
    const problems: string[] = [];
    expect(openKeptReports(path, (problem) => problems.push(problem)).state("hetzner")).toBeUndefined();
    expect(problems).toEqual([expect.stringContaining(text)]);
  });

  it("keeps the reports in memory when the write fails", () => {
    const problems: string[] = [];
    const reports = openKeptReports(join(pathOf(), "no", "folder.json"), (problem) => problems.push(problem));
    reports.add("hetzner", read(slow), T0);
    expect(reports.state("hetzner")!.reports).toHaveLength(1);
    expect(problems.at(-1)).toContain("cannot be written");
  });

  it("reads the settings, and refuses a page that is not known", () => {
    expect(parseKeptPages('{"pages":["hetzner"]}')).toEqual({ ok: true, pages: [PAGE] });
    for (const text of ["{", "[]", "{}", '{"pages":["vultr"]}', '{"pages":["hetzner"],"every":1}']) expect(parseKeptPages(text).ok).toBe(false);
  });
});

describe("the watch of a page", () => {
  type Answer = { readonly status: number; readonly body: string } | Error;
  function setup(answers: readonly Answer[]) {
    const clock = fakeWallClock(T0);
    const urls: string[] = [];
    const transport: Transport = async (request) => {
      urls.push(request.url);
      const answer = answers[urls.length - 1] ?? new Error("no answer");
      if (answer instanceof Error) throw answer;
      return { status: answer.status, headers: {}, body: answer.body } as Awaited<ReturnType<Transport>>;
    };
    const reports = openKeptReports(pathOf());
    const pace = sourcePace(clock as never, clock, 1);
    return { clock, urls, reports, watch: keptReportsWatch({ page: PAGE, reports, pace, transport }) };
  }

  it("reads one time in each interval, keeps the reports, and gives its health", async () => {
    const { clock, urls, reports, watch } = setup([{ status: 200, body: ONE_REPORT_FEED }, { status: 200, body: EMPTY_FEED }]);
    expect(watch.health()).toEqual({ what: "kept reports of status.hetzner.com", at: null, failed: false, next: null });
    await watch.check(clock);
    await watch.check(clock);
    await watch.settled();
    expect(urls).toEqual(["https://status.hetzner.com/en.atom"]);
    expect(watch.failure()).toBeUndefined();
    expect(reports.state("hetzner")!.reports).toHaveLength(1);
    clock.set(T0 + KEPT_EVERY - 1);
    await watch.check(clock);
    await watch.settled();
    expect(urls).toHaveLength(1);
    clock.set(T0 + KEPT_EVERY);
    await watch.check(clock);
    await watch.settled();
    expect(reports.state("hetzner")!.reports[0]!.gone).toBe(T0 + KEPT_EVERY);
    expect(watch.health()).toEqual({ what: "kept reports of status.hetzner.com", at: T0 + KEPT_EVERY, failed: false, next: T0 + 2 * KEPT_EVERY });
  });

  it.each([
    ["a refusal", { status: 403, body: "" }],
    ["a body that is not the feed", { status: 200, body: "<html></html>" }],
    ["a fault of the network", new Error("reset")],
  ] as const)("keeps the reports as they are after %s", async (_name, fault) => {
    const { clock, reports, watch } = setup([{ status: 200, body: ONE_REPORT_FEED }, fault]);
    await watch.check(clock);
    await watch.settled();
    const before = reports.state("hetzner");
    clock.set(T0 + KEPT_EVERY);
    await watch.check(clock);
    await watch.settled();
    expect(reports.state("hetzner")).toBe(before);
    expect(watch.health()).toMatchObject({ at: T0, failed: true });
  });
});
