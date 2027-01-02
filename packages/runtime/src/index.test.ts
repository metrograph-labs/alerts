import { tracingChannel } from "node:diagnostics_channel";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:net";
import { embeddedProcess, lint, localDev, service } from "@mark1russell7/service";
import type { Rule, Scenario } from "@mark1russell7/service";
import { fakeWallClock, realClock, wallClock } from "@mark1russell7/algebra/clock";
import { FEED_FORMAT, HEALTH_FORMAT, HISTORY_FORMAT, INTERESTS_FORMAT, MAP_FORMAT, packMap, type FeedPayload, type HealthPayload, type HistoryPayload, type Instant, type InterestsPayload, type MapPayload, type SourceId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import { EXCHANGE_FORMAT } from "./exchange.ts";
import { EXCHANGE_TOKEN_LENGTH } from "./exchange-http.ts";
import { PROCEDURES_HOST, type RuntimeHostOptions } from "./procedures-host.ts";
import { TELL_TOKEN_LENGTH } from "./tell-intake.ts";
import { EXCHANGE_WORKER, MEMORY_STATUS_WORKER, MESH_WORKER, PAGE_INDEX, PROFILES, apiProcedures, isApiRequest, STOP_MESSAGE, createLoop, declare, outageDeployWorker, statusOf, type Pass, type Status } from "./index.ts";

const s = (value: number) => ({ value, unit: "s" });

// The caller of lint() gives the rules of the ordering law, as data. These are the drain rules O10 and O16, as @mark1russell7/kind gives them.
const O10: Rule = {
  id: "O10",
  rule: "the preStop sleep plus the shutdown of the process fits in the grace period",
  expr: {
    lhs: {
      terms: [
        { knob: "prestop_sleep", coef: 1, at: "pod" },
        { knob: "process_drain_time", coef: 1, at: "process" },
      ],
    },
    op: "<=",
    rhs: { terms: [{ knob: "termination_grace", coef: 1, at: "pod" }] },
  },
};
const O16: Rule = {
  id: "O16",
  rule: "the cooperative window is shorter than the drain, which is shorter than the grace less the preStop sleep",
  expr: {
    lhs: { terms: [{ knob: "cooperative_window", coef: 1, at: "process" }] },
    op: "<",
    rhs: { terms: [{ knob: "process_drain_time", coef: 1, at: "process" }] },
  },
  expr_more: [
    {
      lhs: { terms: [{ knob: "process_drain_time", coef: 1, at: "process" }] },
      op: "<",
      rhs: {
        terms: [
          { knob: "termination_grace", coef: 1, at: "pod" },
          { knob: "prestop_sleep", coef: -1, at: "pod" },
        ],
      },
    },
  ],
};

// A pod with the default grace of Kubernetes (30 s) and no preStop hook
const POD: Scenario = {
  platform: { "termination_grace@pod": s(30), "prestop_sleep@pod": s(0) },
  probes: { readiness: s(30), liveness: s(30) },
};

/** This function gives a loop whose passes fetch one source and wake one minute later. */
const loopOf = () => {
  const wall = wallClock();
  return createLoop({
    clock: realClock,
    wall,
    times: { passLimit: 1000, retryBase: 1000, retryCap: 1000 },
    pass: async (): Promise<Pass> => ({ at: wall.now(), fetched: ["nws-api" as SourceId], view: {} as Pass["view"], conflicts: [], wakeAt: wall.now() + 60_000 }),
  });
};

/** This function gives the parts of the host of a copy with a listener of the exchange and the intake of the operator. */
const hostPartsOf = (): Pick<RuntimeHostOptions, "exchange" | "tell"> => ({
  exchange: {
    source: {
      runtime: { share: (after) => ({ format: EXCHANGE_FORMAT, copy: "copy-b", log: "started:run-b", after, next: after, head: after, items: [] }) },
      clock: fakeWallClock(0),
      configHash: "0".repeat(64),
    },
    token: "t".repeat(EXCHANGE_TOKEN_LENGTH),
    listen: { host: "127.0.0.1", port: 0 },
  },
  tell: { intake: { take: () => ({ persons: 1, link: "none" }), drain: () => [] }, token: "u".repeat(TELL_TOKEN_LENGTH), port: 0 },
});

// A map before the first pass: no incident, no place and no region.
const EMPTY_MAP: MapPayload = { format: MAP_FORMAT, at: null, view: { incidents: [], places: [], unshaped: [] }, basemap: [] };
const EMPTY_INTERESTS: InterestsPayload = { format: INTERESTS_FORMAT, people: [] };
const EMPTY_HEALTH: HealthPayload = { format: HEALTH_FORMAT, at: null, now: 0, sources: [], longDown: [], lateness: [], coverage: [], copies: [], quotas: [], balances: [], reads: [], channels: [] };
const historyOf = (since: Instant | null): HistoryPayload => ({ format: HISTORY_FORMAT, at: null, since, next: null, incidents: [], regions: [] });
const feedOf = (since: Instant | null): FeedPayload => ({ format: FEED_FORMAT, at: null, since, next: null, incidents: [], reports: [], regions: [] });

// The deadline of each wait of the lifecycle test. A busy runner can take some seconds for the start and the first pass.
const WAIT_LIMIT_MS = 20_000;

/** This function waits until the check is true. It throws at the deadline. */
async function waitUntil(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + WAIT_LIMIT_MS;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`The test waited ${String(WAIT_LIMIT_MS)} ms for ${what}.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** This function tells if an address answers with a status of 200 to 299. A refused connection is false. */
const answers = (url: string): Promise<boolean> => fetch(url).then((response) => response.ok, () => false);

/** The ports that the servers of this process get, in the order of their listens. Node.js tells each listen on a channel. */
const listenPorts = (): { readonly ports: readonly number[]; stop(): void } => {
  const ports: number[] = [];
  const heard = (message: unknown): void => {
    const address = (message as { readonly server: Server }).server.address();
    if (typeof address === "object" && address !== null) ports.push(address.port);
  };
  const { asyncEnd } = tracingChannel("net.server.listen");
  asyncEnd.subscribe(heard);
  return { ports, stop: () => asyncEnd.unsubscribe(heard) };
};

// The names of the workers of a declaration.
const workersOf = (description: ReturnType<ReturnType<typeof declare>["describe"]>): string[] =>
  description.transports.filter((transport) => transport.kind === "worker").map((transport) => transport.name);

// The declaration has the parts of the one procedures host, and each server is a part of the host.
const hostOnly = (description: ReturnType<ReturnType<typeof declare>["describe"]>): boolean => {
  const servers = description.transports.filter((transport) => transport.kind !== "worker").map((transport) => transport.name);
  return servers.length > 0 && servers.every((name) => name === PROCEDURES_HOST || name.startsWith(`${PROCEDURES_HOST}.`));
};

describe("the declaration of the service", () => {
  for (const [name, profile] of Object.entries(PROFILES)) {
    it(`passes describe() and lint() with the profile ${name}`, () => {
      // describe() throws when the declaration lacks a policy, the startup budget, the phases or the effect of a second signal
      const description = declare({ port: 0, probePort: 0, profile, loop: loopOf(), log: { close: () => undefined } }).describe();
      expect(description.dependencies.map((dependency) => dependency.name)).toEqual(["home", "log", "log-check", "shapes", "transit", "quotas", "readings", "start-snapshot", "sources"]);
      expect(workersOf(description)).toEqual(["passes"]);
      // The API is a listener of the one procedures host (AL-212). The service has no other server of its own.
      expect(hostOnly(description)).toBe(true);
      expect(description.checks.map((check) => [check.name, check.gates])).toEqual([["passes.progress", "liveness"]]);
      // A supervisor on Windows stops the service with a message, because the process cannot catch its signal.
      expect(description.shutdown.messages).toEqual([{ match: STOP_MESSAGE, as: "SIGTERM" }]);
      // each rule holds, and no field of the declaration is missing (a "depends" finding of the rule "declaration")
      const findings = lint(description, POD, [O10, O16]);
      expect(findings.map((finding) => finding.rule)).toEqual(expect.arrayContaining(["O10", "O16", "unit-bound", "close-bound"]));
      expect(findings.filter((finding) => finding.verdict !== "holds")).toEqual([]);
    });
  }

  it("serves the routes GET /map, GET /health, GET /history, GET /interests and GET /feed only with their functions", () => {
    const routes = (map?: () => MapPayload, health?: () => HealthPayload, history?: (since: Instant | null) => HistoryPayload, interests?: () => InterestsPayload, feed?: (since: Instant | null) => FeedPayload) =>
      apiProcedures({ port: 0, loop: loopOf(), map, health, history, interests, feed }).map((procedure) => procedure.path.join("."));
    expect(routes()).toEqual(["status"]);
    expect(routes(() => EMPTY_MAP)).toEqual(["status", "map"]);
    expect(routes(undefined, () => EMPTY_HEALTH)).toEqual(["status", "health"]);
    expect(routes(() => EMPTY_MAP, () => EMPTY_HEALTH)).toEqual(["status", "map", "health"]);
    expect(routes(undefined, undefined, historyOf)).toEqual(["status", "history"]);
    expect(routes(undefined, undefined, undefined, () => EMPTY_INTERESTS)).toEqual(["status", "interests"]);
    expect(routes(undefined, undefined, undefined, undefined, feedOf)).toEqual(["status", "feed"]);
  });

  it("gives the face of the API only a GET of the path of a route, with any query", () => {
    expect(isApiRequest({ method: "GET", url: "/status" })).toBe(true);
    expect(isApiRequest({ method: "GET", url: "/history?since=1" })).toBe(true);
    expect(isApiRequest({ method: "GET", url: "/feed?since=1" })).toBe(true);
    for (const [method, url] of [["POST", "/status"], ["HEAD", "/map"], ["GET", "/"], ["GET", "/status/"], ["GET", "/statuses"], ["GET", "/assets/app.js"], ["GET", undefined]] as const) {
      expect(isApiRequest({ method, url }), `${method} ${String(url)}`).toBe(false);
    }
  });

  it("ends the shutdown of each profile with the stage that stops the context of the traces (AL-133)", () => {
    for (const [name, profile] of Object.entries(PROFILES)) expect([name, profile.phases?.at(-1)?.name]).toEqual([name, "flush the output"]);
  });

  it("declares the worker of the deploy of the outage call beside the passes, and each rule still holds", () => {
    const loop = loopOf();
    const outage = outageDeployWorker({ deploy: async () => ({ ok: false, stage: "service", errors: ["The test makes no deploy."] }), clock: realClock, wall: wallClock(), limit: loop.times.passLimit });
    const description = declare({ port: 0, probePort: 0, profile: PROFILES["pod"]!, loop, log: { close: () => undefined }, outage }).describe();
    expect(workersOf(description)).toEqual(["passes", "outage"]);
    expect(hostOnly(description)).toBe(true);
    const findings = lint(description, POD, [O10, O16]);
    expect(findings.map((finding) => finding.rule)).toContain("unit-bound");
    expect(findings.filter((finding) => finding.verdict !== "holds")).toEqual([]);
    // The status shows the state of the deploy only for an instance with an outage call.
    expect(statusOf(loop, outage).outage).toEqual({ state: "pending" });
    expect("outage" in statusOf(loop)).toBe(false);
    // The status shows the files of the start, thus a runtime on the last good set is plain to see.
    expect(statusOf(loop, outage, { use: "good", reasons: 1 }).start).toEqual({ use: "good", reasons: 1 });
    expect("start" in statusOf(loop, outage)).toBe(false);
    // The status shows the last read of each other copy, thus a deploy can tell if another copy is up (AL-186).
    const watch = { copy: "b", skewLimit: 2_000, maxAge: 60_000, since: 1, read: { at: 9, skew: 0, sameConfig: true } };
    // It also shows a copy that is not steady, thus a deploy waits until the copy is steady (AL-204).
    expect(statusOf(loop, outage, undefined, { watches: () => [watch, { copy: "c", skewLimit: 2_000, maxAge: 60_000, since: 1, unsteadySince: 7 }] }).copies).toEqual([
      { copy: "b", readAt: 9, unsteadySince: null, deployUntil: null },
      { copy: "c", readAt: null, unsteadySince: 7, deployUntil: null },
    ]);
    expect("copies" in statusOf(loop, outage)).toBe(false);
  });

  it("has on record why a copy did not start with a transport named exchange: a host and a worker had one name", () => {
    const knobs = {};
    const old = () => service("runtime").worker("exchange", knobs).server("exchange", knobs);
    expect(old).toThrow("runtime already has a transport named exchange");
  });

  it("declares each worker and each listener together, and no worker takes a name of the procedures host", () => {
    const loop = loopOf();
    const outage = outageDeployWorker({ deploy: async () => ({ ok: false, stage: "service", errors: ["The test makes no deploy."] }), clock: realClock, wall: wallClock(), limit: loop.times.passLimit });
    const beside = { outage, mesh: loopOf().worker, memoryStatus: loopOf().worker, exchange: { loop: loopOf().worker } };
    const description = declare({ port: 0, probePort: 0, profile: PROFILES["pod"]!, loop, log: { close: () => undefined }, ...beside, hostParts: hostPartsOf() }).describe();
    expect(workersOf(description)).toEqual(["passes", "outage", MESH_WORKER, MEMORY_STATUS_WORKER, EXCHANGE_WORKER]);
    // Each name that is not the name of a worker is a name of the one host, and no worker has the prefix of the host.
    const others = description.transports.filter((transport) => transport.kind !== "worker").map((transport) => transport.name);
    const ofHost = (name: string): boolean => name === PROCEDURES_HOST || name.startsWith(`${PROCEDURES_HOST}.`);
    expect(others.filter((name) => !ofHost(name))).toEqual([]);
    expect(others.length).toBeGreaterThan(0);
    expect(workersOf(description).filter(ofHost)).toEqual([]);
  });

  it("declares the worker of the exchange and the one procedures host together, as a copy with peers, a listener and the intake has them", () => {
    // A copy with peers and the address listen has the worker and the listener of the exchange. Each name of a server or a worker is unique in the service.
    const hostParts = hostPartsOf();
    const loop = loopOf();
    const description = declare({ port: 0, probePort: 0, profile: PROFILES["pod"]!, loop, log: { close: () => undefined }, exchange: { loop: loopOf().worker }, hostParts }).describe();
    const names = description.transports.map((transport) => transport.name);
    expect(new Set(names).size).toBe(names.length);
    expect(description.transports.filter((transport) => transport.kind === "worker").map((transport) => transport.name)).toEqual(["passes", EXCHANGE_WORKER]);
    // The one host declares its server parts under its name, and no part of the old hosts exchange and tell.
    expect(names.some((name) => name === PROCEDURES_HOST || name.startsWith(`${PROCEDURES_HOST}.`))).toBe(true);
    expect(names.some((name) => name === "tell" || name.startsWith("tell.") || name.startsWith("exchange."))).toBe(false);
    expect(lint(description, POD, [O10, O16]).filter((finding) => finding.verdict !== "holds")).toEqual([]);
  });
});

describe("the lifecycle of the service", () => {
  it("runs the passes, answers the status and the probes, and exits 0 after the shutdown", async () => {
    // embeddedProcess() adds no signal handler and does not end the process of the test
    const loop = loopOf();
    let closes = 0;
    // The shutdown ends the sessions of the sources first, then it closes the log and releases the lock of the home folder.
    const closed: string[] = [];
    const log = {
      close: () => {
        closes += 1;
        closed.push("log");
      },
    };
    const home = {
      release: () => {
        closed.push("home");
        return Promise.resolve();
      },
    };
    const sources = {
      close: () => {
        closed.push("sources");
        return Promise.resolve();
      },
    };
    // The context of the traces stops in the last stage, flush the output, after the lock of the home folder (AL-82).
    const telemetry = {
      shutdown: () => {
        closed.push("telemetry");
        return Promise.resolve();
      },
    };
    // A built page with one file. The path / gives it.
    const page = await mkdtemp(join(tmpdir(), "alerts-page-"));
    await writeFile(join(page, PAGE_INDEX), "<!doctype html><title>the map</title>");
    // The history route records each value of the query that it gets.
    const asked: (Instant | null)[] = [];
    const history = (since: Instant | null): HistoryPayload => {
      asked.push(since);
      return historyOf(since);
    };
    // The feed route records each value of the query that it gets (AL-293).
    const feedAsked: (Instant | null)[] = [];
    const feed = (since: Instant | null): FeedPayload => {
      feedAsked.push(since);
      return feedOf(since);
    };
    const listens = listenPorts();
    const life = await declare({ port: 0, probePort: 0, profile: localDev, loop, log, home, sources, telemetry, map: () => EMPTY_MAP, health: () => EMPTY_HEALTH, history, interests: () => EMPTY_INTERESTS, feed, page }).run({ process: embeddedProcess() });
    try {
      // The probe answers after the start of each transport. The worker starts the first pass at the start of the service.
      let probePort: number | undefined;
      await waitUntil(async () => {
        for (const heard of listens.ports) if (await answers(`http://127.0.0.1:${heard}/readiness`)) probePort = heard;
        return probePort !== undefined;
      }, "the readiness probe");
      // The system chose the two ports: one for the probes, and one for the routes.
      expect(listens.ports).toHaveLength(2);
      const port = listens.ports.find((heard) => heard !== probePort);
      await waitUntil(() => loop.last() !== undefined, "the first pass");
      const status = await fetch(`http://127.0.0.1:${port}/status`);
      expect(status.status).toBe(200);
      const body = (await status.json()) as Status;
      expect(body).toEqual({ at: loop.last()?.at, wakeAt: loop.last()?.wakeAt, fetched: ["nws-api"], sent: 0, conflicts: 0, stuck: null });
      const map = await fetch(`http://127.0.0.1:${port}/map`);
      expect(map.status).toBe(200);
      expect(await map.json()).toEqual(packMap(EMPTY_MAP));
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual(EMPTY_HEALTH);
      const interests = await fetch(`http://127.0.0.1:${port}/interests`);
      expect(interests.status).toBe(200);
      expect(await interests.json()).toEqual(EMPTY_INTERESTS);
      // The history route gives each incident with no query, and the changes at a time or later with the query since.
      expect(await (await fetch(`http://127.0.0.1:${port}/history`)).json()).toEqual(historyOf(null));
      const later = await fetch(`http://127.0.0.1:${port}/history?since=1800000000000`);
      expect(later.status).toBe(200);
      expect(await later.json()).toEqual(historyOf(1_800_000_000_000));
      // A bad query gets 400 with the problem, and the route does not read the history.
      for (const query of ["since=-1", "since=1.5", "since=01", "since=", "since=1&since=2", "since=99999999999999999"]) {
        const bad = await fetch(`http://127.0.0.1:${port}/history?${query}`);
        expect(bad.status, query).toBe(400);
        const answer = (await bad.json()) as { error: string; code: string };
        expect(answer.error, query).toContain("since");
        expect(answer.code, query).toBe("VALIDATION_ERROR");
      }
      expect(asked).toEqual([null, 1_800_000_000_000]);
      // The feed route reads the query since as the history route does.
      expect(await (await fetch(`http://127.0.0.1:${port}/feed`)).json()).toEqual(feedOf(null));
      expect(await (await fetch(`http://127.0.0.1:${port}/feed?since=1800000000000`)).json()).toEqual(feedOf(1_800_000_000_000));
      expect((await fetch(`http://127.0.0.1:${port}/feed?since=-1`)).status).toBe(400);
      expect(feedAsked).toEqual([null, 1_800_000_000_000]);
      // The path / gives the page with the policy of the folder. The routes come first, and a path of no file gets 404.
      const home = await fetch(`http://127.0.0.1:${port}/`);
      expect(home.status).toBe(200);
      expect(home.headers.get("content-type")).toContain("text/html");
      expect(home.headers.get("content-security-policy")).toContain("script-src 'self'");
      expect(await home.text()).toContain("<title>the map</title>");
      expect((await fetch(`http://127.0.0.1:${port}/hello`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${probePort}/readiness`)).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${probePort}/liveness`)).status).toBe(200);
      // The log and the sessions of the sources stay open while the service operates.
      expect(closes).toBe(0);
      expect(closed).toEqual([]);
    } finally {
      listens.stop();
      await life.shutdown("the test ended");
      await rm(page, { recursive: true, force: true });
    }
    expect(await life.done).toBe(0);
    expect(life.errors).toEqual([]);
    expect(closes).toBe(1);
    expect(closed).toEqual(["sources", "log", "home", "telemetry"]);
  }, 3 * WAIT_LIMIT_MS);
});
