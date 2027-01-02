/**
 * The fault test of the event stream on a real connection. A small server on the loopback host sends the events. A proxy of
 * `@mark1russell7/rigor-proxy` puts the faults of a plan between the server and the reader. A later read continues at the last
 * event that the user has, so each event arrives one time, in its order.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { SourceId } from "@mark1russell7/alerts";
import { faultPlan, faultPlanOf, type FaultPlan } from "@mark1russell7/rigor-chaos";
import { seedsFrom } from "@mark1russell7/rigor-generators";
import { startFaultProxy } from "@mark1russell7/rigor-proxy";
import { HostScheduler } from "polite-crawler/politeness";
import { afterEach, describe, expect, it } from "vitest";

import { createEventStream, type StreamRead } from "./events.ts";
import { createRequester, type Requested } from "./index.ts";

const SEEDS = seedsFrom(process.env["SEED"], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
const COUNT = 40;
const eventText = (id: number): string => `é ${String(id)}`;
const ALL = Array.from({ length: COUNT }, (_, index) => eventText(index + 1));

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

/** A server that sends the events after the header `last-event-id`, and then closes the answer. */
async function eventServer(): Promise<number> {
  const server: Server = createServer((request, response) => {
    const after = Number(request.headers["last-event-id"] ?? 0);
    response.writeHead(200, { "content-type": "text/event-stream", connection: "close" });
    for (let id = after + 1; id <= COUNT; id += 1) response.write(`id: ${String(id)}\ndata: ${eventText(id)}\n\n`);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return (server.address() as AddressInfo).port;
}

/** This function reads the stream through a proxy with the plan, until a read ends at the end of the stream. */
async function readAll(plan: FaultPlan, maxMs = 5000) {
  const proxy = await startFaultProxy({ target: { port: await eventServer() }, plan, protocol: "http" });
  closers.push(() => proxy.close());
  const taken: string[] = [];
  const reads: StreamRead[] = [];
  const failures: Requested[] = [];
  const clock = { now: () => 0, sleep: async () => {} };
  let lastId: string | undefined;
  for (let round = 0; round < 12 && taken.length < COUNT; round += 1) {
    const stream = createEventStream({ open: (url, init) => fetch(url, init), take: ({ data }) => taken.push(data) > 0, maxBytes: 1_000_000, maxMs });
    const requester = createRequester({
      source: "sample" as SourceId,
      // Each round has its own scheduler, because a failure of the host makes the next request wait.
      pace: { scheduler: new HostScheduler(clock, 1), now: clock.now },
      transport: stream.transport,
      baseUrl: `http://127.0.0.1:${String(proxy.port)}`,
      headers: lastId === undefined ? {} : { "last-event-id": lastId },
      minIntervalMs: 0,
    });
    const requested = await requester.send({ path: "/changes", what: "the changes" });
    if (!requested.ok) failures.push(requested);
    const read = stream.read();
    reads.push(read);
    lastId = read.lastId ?? lastId;
  }
  return { taken, reads, failures, kinds: proxy.records.map(({ kind }) => kind) };
}

describe("the faults of an event stream", () => {
  it("continues after a cut and after a reset, with each event one time", async () => {
    for (const kind of ["cut", "reset"] as const) {
      const { taken, reads, kinds } = await readAll(faultPlanOf([{ connection: 0, direction: "down", at: { byte: 500 }, kind }]));
      expect(kinds, kind).toEqual([kind]);
      expect(taken, kind).toEqual(ALL);
      expect(reads[0], kind).toMatchObject({ end: "cut", cause: expect.stringMatching(/./) });
      expect(reads[0]?.events, kind).toBeGreaterThan(0);
      expect(reads.at(-1), kind).toMatchObject({ end: "closed", lastId: String(COUNT) });
    }
  });

  it("gives a failure for a cut before the first event", async () => {
    const { taken, reads, failures } = await readAll(faultPlanOf([{ connection: 0, direction: "down", at: { byte: 0 }, kind: "cut" }]));
    expect(failures).toEqual([expect.objectContaining({ ok: false, failure: expect.objectContaining({ kind: "network" }) })]);
    // The cut is before the answer, so there is no stream that ended.
    expect(reads[0]).toEqual({ end: "none", events: 0, bytes: 0 });
    expect(taken).toEqual(ALL);
  });

  it("gives the end of the time for a stream that stalls, and continues after it", async () => {
    const { taken, reads } = await readAll(faultPlanOf([{ connection: 0, direction: "down", at: { byte: 500 }, kind: "stall", ms: 60_000 }]), 300);
    expect(reads[0]?.end).toBe("time");
    expect(taken).toEqual(ALL);
  });

  it("gives each event one time for each seeded plan of cuts, resets, splits and delays", async () => {
    const applied = new Set<string>();
    for (const seed of SEEDS) {
      const plan = faultPlan(
        { connections: 4, perConnection: 3, kinds: { split: 4, cut: 2, reset: 1, delay: 1 }, within: { byte: 900 }, directions: ["down"], ranges: { splitPieces: [2, 9], splitGapMs: [0, 3], delayMs: [1, 10], delayForMs: [1, 20] } },
        seed,
      );
      const { taken, kinds } = await readAll(plan);
      for (const kind of kinds) applied.add(kind);
      expect(taken, String(seed)).toEqual(ALL);
    }
    expect([...applied]).toEqual(expect.arrayContaining(["split", "cut"]));
  }, 60_000);
});
