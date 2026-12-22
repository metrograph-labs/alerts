import { join } from "node:path";
import { superviseGroup } from "@mark1russell7/service/host";
import { fakeHost } from "@mark1russell7/service/testing";
import { describe, expect, it } from "vitest";
import { hostGroup, LIVENESS_INTERVAL, livenessProbe, readinessProbe } from "./host.ts";
import { STANDBY_ABOVE_MS, standbyBetween, standbyNet, standbyPorts, WAKE_GRACE_MS } from "./standby.ts";

const OPTIONS = { home: join("/var/lib", "alerts"), root: join("/srv/alerts", "packages", "runtime"), node: "/usr/bin/node" };
const LIVENESS = livenessProbe().url;
const READINESS = readinessProbe().url;
const PLAN = 12_000;

/** This function starts the group on a fake host through the ports of the supervisor. The runtime answers each probe. */
async function started(platform: string) {
  const host = fakeHost({ platform });
  host.polite = true;
  host.http.set(READINESS, 200);
  host.http.set(LIVENESS, 200);
  let step = 0;
  const lines: string[] = [];
  const ports = standbyPorts({ ...host.ports, wall: () => host.ports.wall() + step }, { url: LIVENESS, interval: LIVENESS_INTERVAL }, (text) => {
    lines.push(text);
  });
  const group = superviseGroup(hostGroup(OPTIONS), ports, { random: () => 0 });
  group.start();
  await host.settle();
  await host.clock.advance(1000);
  await host.settle();
  return {
    host,
    lines,
    /** This method stops the processor for a time. The monotonic clock runs, and each timer is late. */
    freeze: (size: number) => {
      host.clock.block(size);
    },
    /** This method moves the wall clock only, as a wake of a Linux host does. */
    stepWall: (size: number) => {
      step += size;
    },
  };
}

/** This function moves the fake clock in steps of one second. */
async function pass(host: Awaited<ReturnType<typeof started>>["host"], seconds: number): Promise<void> {
  for (let step = 0; step < seconds; step++) {
    await host.clock.advance(1000);
    await host.settle();
  }
}

describe("the liveness probe across a standby of the host", () => {
  it("does not restart a runtime that gets no processor time in a Windows standby", async () => {
    const t = await started("win32");
    await pass(t.host, 25);
    t.host.http.delete(LIVENESS);
    // The host gives the supervisor one short time in each 30 s, as a Modern Standby does. No probe gets an answer.
    for (let wake = 0; wake < 40; wake++) {
      t.freeze(30_000);
      await pass(t.host, 1);
    }
    expect(t.host.children).toHaveLength(1);
    // The host is awake, and the runtime answers again.
    t.host.http.set(LIVENESS, 200);
    await pass(t.host, 120);
    expect(t.host.children).toHaveLength(1);
    expect(t.lines).toHaveLength(2);
    expect(t.lines[0]).toMatch(/^The runtime did not answer its liveness probe across a standby of the host of \d+ s\. The failure does not count\.$/);
    expect(t.lines[1]).toMatch(/^The standby of the host ended\. \d+ failed liveness probes of the runtime did not count\.$/);
  });

  it("does not restart a runtime that is slow after the wake of a Linux host", async () => {
    const t = await started("linux");
    await pass(t.host, 25);
    t.stepWall(6 * 60 * 60_000);
    t.host.http.delete(LIVENESS);
    await pass(t.host, 45);
    t.host.http.set(LIVENESS, 200);
    await pass(t.host, 60);
    expect(t.host.children).toHaveLength(1);
  });

  it("restarts a runtime that still hangs after the wake", async () => {
    const t = await started("win32");
    await pass(t.host, 25);
    t.host.http.delete(LIVENESS);
    t.freeze(10 * 60_000);
    await pass(t.host, WAKE_GRACE_MS / 1000);
    expect(t.host.children).toHaveLength(1);
    await pass(t.host, 45);
    expect(t.host.children.length).toBeGreaterThan(1);
  });

  it("restarts a runtime that hangs on a host that is awake, with no line of a standby", async () => {
    const t = await started("win32");
    await pass(t.host, 25);
    t.host.http.set(LIVENESS, 503);
    await pass(t.host, 45);
    expect(t.host.children.length).toBeGreaterThan(1);
    expect(t.lines).toEqual([]);
  });
});

describe("the measure of a standby", () => {
  const at = { mono: 0, wall: 0 };

  it("reads a late probe as a standby on Windows only", () => {
    const late = { mono: PLAN + STANDBY_ABOVE_MS + 1, wall: PLAN + STANDBY_ABOVE_MS + 1 };
    expect(standbyBetween(at, late, PLAN, "win32")).toBe(STANDBY_ABOVE_MS + 1);
    expect(standbyBetween(at, late, PLAN, "linux")).toBe(0);
  });

  it("reads a forward step of the wall clock as a standby on each platform, and a backward step as none", () => {
    for (const platform of ["win32", "linux", "darwin"]) {
      expect(standbyBetween(at, { mono: PLAN, wall: PLAN + 60_000 }, PLAN, platform)).toBe(60_000);
      expect(standbyBetween(at, { mono: PLAN, wall: PLAN - 60_000 }, PLAN, platform)).toBe(0);
      expect(standbyBetween(at, { mono: PLAN, wall: PLAN + STANDBY_ABOVE_MS }, PLAN, platform)).toBe(0);
    }
  });

  it("does not measure the time before a readiness probe, because a restart or a hold is no standby", async () => {
    let now = 0;
    const lines: string[] = [];
    const statuses = new Map([[READINESS, 200], [LIVENESS, 503]]);
    const net = standbyNet(
      { httpStatus: async (url) => statuses.get(url) ?? null, tcpConnect: async () => false },
      { platform: "win32", mono: () => now, wall: () => now, liveness: LIVENESS, interval: 10_000, line: (text) => lines.push(text) },
    );
    expect(await net.httpStatus(LIVENESS, 2000)).toBe(503);
    now += 60 * 60_000;
    expect(await net.httpStatus(READINESS, 2000)).toBe(200);
    now += 10_000;
    expect(await net.httpStatus(LIVENESS, 2000)).toBe(503);
    expect(lines).toEqual([]);
  });
});
