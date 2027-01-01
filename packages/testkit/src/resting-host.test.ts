/**
 * One sick host and one well host on the pace of an instance. A fault proxy of `@mark1russell7/rigor-proxy` stops each
 * request to the sick host. The requests go over real connections. The clock moves only with a wait of the scheduler and between two
 * rounds, so the time of a round is the time that its requests waited for a host.
 */
import { SOURCE_POLICY } from "@mark1russell7/alerts-runtime";
import { createNwsSource } from "@mark1russell7/alerts-source-nws-api";
import { faultPlanOf, type WindowFault } from "@mark1russell7/rigor-chaos";
import { startFaultProxy } from "@mark1russell7/rigor-proxy";
import { fetchTransport } from "polite-crawler/api";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";
import { caseBodies, NWS_WATCH, startNwsServer } from "./nws.ts";

const USER_AGENT = "alerts-testkit/0 (fault suite)";
const ROUNDS = 10;
const INTERVAL_MS = 60_000;
/** The time limit of one request of the NWS source: the default of the requester. No request waits longer for its host. */
const REQUEST_LIMIT_MS = 15_000;
const ALWAYS = { from: 0, to: Number.MAX_SAFE_INTEGER };

const answer = (status: number): WindowFault => ({ window: ALWAYS, direction: "up", at: { frame: 0 }, kind: "answer", status });
const reset: WindowFault = { window: ALWAYS, direction: "up", at: { byte: 0 }, kind: "reset" };

/** This function asks both hosts in each round, as a pass of the runtime does. The round ends when both fetches end. */
async function roundsOf(fault: WindowFault): Promise<{ readonly waits: number[]; readonly sick: string[]; readonly well: boolean[]; readonly faults: number }> {
  const state = { time: Date.parse("2026-11-15T18:00:00Z"), slept: 0 };
  const clock = {
    now: () => state.time,
    sleep: async (ms: number) => {
      state.time += ms;
      state.slept += ms;
    },
  };
  const server = await startNwsServer(caseBodies(), "length");
  const target = { host: server.host, port: server.port };
  const proxies = [await startFaultProxy({ target, plan: faultPlanOf([], [fault]), protocol: "http" }), await startFaultProxy({ target, plan: faultPlanOf([]), protocol: "http" })] as const;
  const pace = { scheduler: new HostScheduler(clock, 2), now: clock.now, policy: SOURCE_POLICY, random: () => 0.5 };
  const [sick, well] = proxies.map((proxy) => createNwsSource({ pace, transport: fetchTransport({ userAgent: USER_AGENT }), userAgent: USER_AGENT, baseUrl: `http://${proxy.host}:${String(proxy.port)}` })) as [ReturnType<typeof createNwsSource>, ReturnType<typeof createNwsSource>];
  const result = { waits: [] as number[], sick: [] as string[], well: [] as boolean[] };
  try {
    for (let round = 0; round < ROUNDS; round += 1) {
      const before = state.slept;
      const [first, second] = await Promise.all([sick.fetch({ watch: NWS_WATCH }), well.fetch({ watch: NWS_WATCH })]);
      result.waits.push(state.slept - before);
      result.sick.push(first.ok ? "ok" : first.failure.kind);
      result.well.push(second.ok);
      state.time += INTERVAL_MS;
    }
    return { ...result, faults: proxies[0].records.length };
  } finally {
    for (const proxy of proxies) await proxy.close();
    await server.close();
  }
}

describe("a host that rests", () => {
  it.each([
    ["HTTP 503", answer(503), "server"],
    ["HTTP 500", answer(500), "server"],
    ["a reset of each connection", reset, "network"],
    ["HTTP 401", answer(401), "auth"],
    ["HTTP 403", answer(403), "refused"],
  ])("does not delay the source of a different host, and keeps its cause, for %s", async (_name, fault, kind) => {
    const { waits, sick, well, faults } = await roundsOf(fault);
    expect(faults).toBeGreaterThan(0);
    // Each round has at most one wait for the sick host and the pace of the requests of the well host.
    expect(Math.max(...waits)).toBeLessThanOrEqual(REQUEST_LIMIT_MS + 5000);
    expect(sick).toEqual(Array.from({ length: ROUNDS }, () => kind));
    expect(well).toEqual(Array.from({ length: ROUNDS }, () => true));
  });
});
