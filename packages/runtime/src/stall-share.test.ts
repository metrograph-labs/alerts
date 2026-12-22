import { formatWithOptions } from "node:util";
import type { ConsoleTarget } from "@mark1russell7/service";
import { superviseGroup } from "@mark1russell7/service/host";
import { fakeHost } from "@mark1russell7/service/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HOST_PORTS, hostGroup, LIVENESS_FAILURES, LIVENESS_STALL, SMALL_HOST_STALL } from "./host.ts";
import { timedLogger } from "./output.ts";
import { livenessRuns, replayRun, stallShareFit, type LivenessRun } from "./stall-share.ts";

const OPTIONS = { home: "/var/lib/alerts", root: "/srv/alerts/packages/runtime", node: "/usr/bin/node" };
const PROBES = `http://127.0.0.1:${HOST_PORTS.probePort}`;

const run = (end: LivenessRun["end"], ...shares: readonly (number | null)[]): LivenessRun => ({ at: "2026-12-01T00:00:00.000Z", pid: 7, shares, end });

/** This helper operates the real supervisor on a fake host. Each step is one probe with its answer and the stall share of its span. */
async function supervisorLog(steps: readonly { readonly up: boolean; readonly share: number }[]): Promise<readonly string[]> {
  const lines: string[] = [];
  const keep = (...data: unknown[]) => lines.push(...formatWithOptions({ colors: false }, ...data).split("\n"));
  const target: ConsoleTarget = { debug: keep, info: keep, warn: keep, error: keep };
  const host = fakeHost({ platform: "linux", logger: timedLogger({ console: target }) });
  host.polite = true;
  let stalled = 0;
  const mark = () => {
    for (const name of ["memory", "io"]) host.files.set(`/proc/pressure/${name}`, `some avg10=0.00 avg60=0.00 avg300=0.00 total=9\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=${String(Math.round(stalled))}\n`);
  };
  mark();
  host.http.set(`${PROBES}/readiness`, 200);
  host.http.set(`${PROBES}/liveness`, 200);
  const group = superviseGroup(hostGroup(OPTIONS), host.ports, { random: () => 0 });
  group.start();
  await host.settle();
  await host.clock.advance(1000);
  await host.settle();
  for (const { up, share } of steps) {
    host.http.set(`${PROBES}/liveness`, up ? 200 : 503);
    stalled += share * 10_000_000;
    mark();
    await host.clock.advance(10_000);
    await host.settle();
  }
  await group.stop();
  return lines;
}

describe("livenessRuns", () => {
  it("reads the runs from the text that the real supervisor writes", async () => {
    const up = { up: true, share: 0 };
    const down = (share: number) => ({ up: false, share });
    const runs = livenessRuns(await supervisorLog([up, down(0.35), down(0.8), up, up, down(0), down(0.1), down(0.2)]));
    expect(runs.map(({ end }) => end)).toEqual(["answered", "stopped"]);
    const shares = runs.map((entry) => entry.shares.map((share) => Math.round((share ?? Number.NaN) * 100) / 100));
    expect(shares).toEqual([
      [0.35, 0.8],
      [0, 0.1, 0.2],
    ]);
  });

  it("keeps a run open at the end of the log and at a new process, and it reads no other line", () => {
    const failed = (pid: number, rest: string) => [`2026-12-01T00:00:0${String(pid)}.000Z runtime: the liveness probe failed 1 of 3 times in sequence (no answer in 2000 ms) {`, "  program: 'runtime',", `  pid: ${String(pid)},`, "  why: 'no answer in 2000 ms'" + rest, "}"];
    const lines = ["a line with no time", ...failed(1, ""), "2026-12-01T00:00:01.500Z The runtime is alive again.", ...failed(2, ",\n  stalledShare: 4.2e-7").join("\n").split("\n")];
    expect(livenessRuns(lines)).toEqual([
      { at: "2026-12-01T00:00:01.000Z", pid: 1, shares: [null], end: "open" },
      { at: "2026-12-01T00:00:02.000Z", pid: 2, shares: [4.2e-7], end: "open" },
    ]);
  });
});

describe("replayRun", () => {
  it("counts a failure with a low or a missing share, and it excuses at most the limit", () => {
    expect(replayRun({ shares: [0.35, 0.35, 0.35] }, LIVENESS_STALL, LIVENESS_FAILURES)).toBe(true);
    expect(replayRun({ shares: [0.35, 0.35, 0.35] }, { ...LIVENESS_STALL, share: 0.35 }, LIVENESS_FAILURES)).toBe(false);
    expect(replayRun({ shares: [null, null, null] }, { ...LIVENESS_STALL, share: 0.05 }, LIVENESS_FAILURES)).toBe(true);
    expect(replayRun({ shares: Array.from({ length: 8 }, () => 1) }, LIVENESS_STALL, LIVENESS_FAILURES)).toBe(false);
    expect(replayRun({ shares: Array.from({ length: 9 }, () => 1) }, LIVENESS_STALL, LIVENESS_FAILURES)).toBe(true);
    expect(replayRun({ shares: Array.from({ length: 32 }, () => 1) }, SMALL_HOST_STALL, LIVENESS_FAILURES)).toBe(false);
  });
});

describe("stallShareFit", () => {
  const options = { stall: LIVENESS_STALL, failures: LIVENESS_FAILURES };

  it("keeps the share of now when the log gives no proof for a change", () => {
    expect(stallShareFit([], options).share).toBe(0.5);
    // A run that ended with a stop is no proof. The fit counts it apart.
    const fit = stallShareFit([run("stopped", 0.35, 0.4, 0.45), run("open", 0.1), run("answered", null, 0.9)], options);
    expect(fit.share).toBe(0.5);
    expect(fit.ends).toEqual({ answered: 1, stopped: 1, open: 1 });
    expect(fit.unmeasured).toBe(1);
    expect(fit.shares.find(({ share }) => share === 0.35)).toEqual({ share: 0.35, falseStops: 0, spared: 1 });
    expect(fit.shares.find(({ share }) => share === 0.5)).toEqual({ share: 0.5, falseStops: 0, spared: 0 });
  });

  it("picks the highest share with the fewest false stops", () => {
    // The process answered after three stalls of 35% to 45%. At 0.5, the same run is a false stop.
    const fit = stallShareFit([run("answered", 0.35, 0.4, 0.45), run("answered", 0.9, 0.9)], options);
    expect(fit.shares.find(({ share }) => share === 0.5)?.falseStops).toBe(1);
    expect(fit.share).toBe(0.45);
  });

  it("never picks a share with more false stops than the share of now", () => {
    const share = fc.integer({ min: 0, max: 100 }).map((value) => value / 100);
    const end = fc.constantFrom<LivenessRun["end"]>("answered", "stopped", "open");
    const runs = fc.array(fc.record({ shares: fc.array(share, { maxLength: 12 }), end }), { maxLength: 12 });
    fc.assert(
      fc.property(runs, (list) => {
        const fit = stallShareFit(
          list.map((entry) => run(entry.end, ...entry.shares)),
          options,
        );
        const count = (at: number) => fit.shares.find((entry) => entry.share === at)?.falseStops ?? Number.NaN;
        expect(count(fit.share)).toBeLessThanOrEqual(count(LIVENESS_STALL.share));
      }),
      { seed: 184 },
    );
  });
});
