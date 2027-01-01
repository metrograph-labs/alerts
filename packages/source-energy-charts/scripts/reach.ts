/**
 * This script measures how one network reaches the API of Energy-Charts: the lookup of the name, the address family and the
 * answer. Two records, one from each of two networks, tell if a fault is of the server or of the network. No test starts it.
 *
 * It makes four requests, with `MIN_INTERVAL_MS` between two of them:
 *
 * - `ipv4` and `ipv6` connect to one family only.
 * - `default` is a request of the global `fetch` of Node.js, which selects the family itself, as in the runtime.
 * - `patient` is the same request, but each address gets `PATIENT_MS` for its connection.
 *
 * Usage: `node scripts/reach.ts [--out=<file>]`. The record holds no address of the machine that measures.
 */
import { lookup, Resolver } from "node:dns/promises";
import { writeFileSync } from "node:fs";
import { request } from "node:https";
import { getDefaultAutoSelectFamily, getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { ENERGY_CHARTS_BASE_URL, MIN_INTERVAL_MS, queryPath } from "../src/fetch.ts";

/**
 * The longest time of one request, in milliseconds. The front server of the API waits 30 s for the server behind it, and then
 * answers `504`. A shorter limit gives a time-out with no cause, thus this limit is longer than the limit of the source.
 */
const TIMEOUT_MS = 45_000;
/** The time for the connection to one address in the request `patient`, in milliseconds. */
const PATIENT_MS = 5_000;
const USER_AGENT = "alerts-reach/0 (one measure of the reach of the API)";
const HOST = new URL(ENERGY_CHARTS_BASE_URL).hostname;

interface Fault {
  readonly error: string;
  /** The code of each error in the error, with the address of the server. */
  readonly causes: readonly string[];
}

/** This function gives the name of an error, and the code and the server address of each error in it. */
function faultOf(error: unknown): Fault {
  const inner = error instanceof Error && error.cause !== undefined ? error.cause : error;
  const all: readonly unknown[] = inner instanceof AggregateError ? inner.errors : [inner];
  const text = (one: unknown): string => {
    const { code, address } = one as { readonly code?: string | number; readonly address?: string };
    return [code ?? (one instanceof Error ? one.name : typeof one), address].filter((part) => part !== undefined).join(" ");
  };
  return { error: error instanceof Error ? error.name : typeof error, causes: all.map(text) };
}

const since = (start: number): number => Math.round((performance.now() - start) * 10) / 10;

async function timed<T>(work: () => Promise<T>): Promise<{ readonly ms: number; readonly value?: T; readonly fault?: Fault }> {
  const start = performance.now();
  try {
    const value = await work();
    return { ms: since(start), value };
  } catch (error) {
    return { ms: since(start), fault: faultOf(error) };
  }
}

/** The count of the characters of an error page that the record keeps: enough for the name of the server that refused. */
const PAGE_CHARS = 200;

/** This function gives the facts of an answer. An answer that is not 200 also has the start of its page. */
const answerOf = (status: number | undefined, body: Buffer): object => ({
  status,
  bytes: body.length,
  ...(status === 200 ? {} : { page: body.toString("utf8").replace(/\s+/g, " ").slice(0, PAGE_CHARS) }),
});

const target = (): string => `${ENERGY_CHARTS_BASE_URL}${queryPath(Date.now())}`;

/** This function makes one request on one address family, and gives the time of each phase from the start of the request. */
function oneFamily(family: 4 | 6): Promise<object> {
  return new Promise((resolve) => {
    const start = performance.now();
    const phases: Record<string, unknown> = {};
    const end = (last: object): void => resolve({ ...phases, ...last, totalMs: since(start) });
    const call = request(target(), { family, headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) }, (reply) => {
      phases["headersMs"] = since(start);
      const chunks: Buffer[] = [];
      reply.on("data", (chunk: Buffer) => chunks.push(chunk));
      reply.on("end", () => end(answerOf(reply.statusCode, Buffer.concat(chunks))));
      reply.on("error", (error) => end({ fault: faultOf(error) }));
    });
    call.on("socket", (socket) => {
      socket.on("lookup", () => (phases["lookupMs"] = since(start)));
      socket.on("connect", () => (phases["connectMs"] = since(start)));
      socket.on("secureConnect", () => (phases["tlsMs"] = since(start)));
    });
    call.on("error", (error) => end({ fault: faultOf(error) }));
    call.end();
  });
}

const byFetch = () =>
  timed(async () => {
    const reply = await fetch(target(), { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return answerOf(reply.status, Buffer.from(await reply.arrayBuffer()));
  });

const { values } = parseArgs({ options: { out: { type: "string" } } });
const resolver = new Resolver();
const names = {
  system: await timed(() => lookup(HOST, { all: true, order: "verbatim" })),
  a: await timed(() => resolver.resolve4(HOST, { ttl: true })),
  aaaa: await timed(() => resolver.resolve6(HOST, { ttl: true })),
};
const node = { version: process.version, autoSelectFamily: getDefaultAutoSelectFamily(), attemptTimeoutMs: getDefaultAutoSelectFamilyAttemptTimeout() };
const requests: Record<string, unknown> = { ipv4: await oneFamily(4) };
await sleep(MIN_INTERVAL_MS);
requests["ipv6"] = await oneFamily(6);
await sleep(MIN_INTERVAL_MS);
requests["default"] = await byFetch();
await sleep(MIN_INTERVAL_MS);
setDefaultAutoSelectFamilyAttemptTimeout(PATIENT_MS);
requests["patient"] = await byFetch();

const record = `${JSON.stringify({ host: HOST, at: new Date().toISOString(), node, names, requests }, null, 2)}\n`;
if (values.out === undefined) process.stdout.write(record);
else writeFileSync(values.out, record);
