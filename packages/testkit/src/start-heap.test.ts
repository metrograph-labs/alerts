import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createFakeChannels } from "./fake-channels.ts";
import { createFakeFeeds } from "./fake-feeds.ts";
import { startFake } from "./fake-server.ts";
import { DEFAULT_LEVELS, LAB_READY, readSeedRecord, seedHome } from "./seed-home.ts";

const SCRIPT = fileURLToPath(new URL("../scripts/lab-runtime.ts", import.meta.url));

/** The persons of the top rung of the capacity lab. */
const PERSONS = 10_000;
const INCIDENTS = 10;

/**
 * The heap limit of the start, as in the capacity lab: 530 MiB. It is the space of the old objects plus three times the space of
 * the young objects. Node.js 24 and 26 have different default sizes of the young space, thus the flags give both.
 *
 * In a Lab run of 2026-12-26, each of 26 starts with 10,000 persons was ready, and the largest heap of a start was 449 MB. The
 * start is also ready with 380 MiB of old space. With the routes of all the persons in one list, the process reaches its limit.
 */
const OLD_SPACE_MIB = 482;
const YOUNG_SPACE_MIB = 16;

/** The end of a start: the line that tells that the first pass is done, or the exit of the process before that line. */
interface StartEnd {
  readonly ready?: { readonly persons: number; readonly routes: number };
  readonly exit?: string;
}

/** This function starts the runtime of the lab in its own process, and stops the process at its ready line. */
function startOf(args: readonly string[]): Promise<StartEnd> {
  return new Promise((resolve, reject) => {
    const flags = [`--max-old-space-size=${String(OLD_SPACE_MIB)}`, `--max-semi-space-size=${String(YOUNG_SPACE_MIB)}`];
    const child = spawn(process.execPath, [...flags, SCRIPT, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let [out, errors] = ["", ""];
    let ready: StartEnd["ready"];
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      out += text;
      const line = out.split("\n").slice(0, -1).find((one) => one.includes(`"ev":"${LAB_READY}"`));
      if (line === undefined || ready !== undefined) return;
      ready = JSON.parse(line) as NonNullable<StartEnd["ready"]>;
      child.kill("SIGKILL");
    });
    // The end of the error text has the cause of a stop, for example the heap limit.
    child.stderr.setEncoding("utf8").on("data", (text: string) => (errors = (errors + text).slice(-4000)));
    child.on("error", reject);
    child.on("close", (code, signal) => resolve(ready === undefined ? { exit: `${String(code ?? signal)}: ${errors}` } : { ready }));
  });
}

describe("the heap of a start with many persons", () => {
  it("does the first pass with 10,000 persons under the heap limit of the capacity lab", { timeout: 240_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "start-heap-"));
    const home = join(dir, "home");
    const servers: Awaited<ReturnType<typeof startFake>>[] = [];
    try {
      await seedHome(home, { log: 2_000_000, seed: "start-heap", levels: { ...DEFAULT_LEVELS, feeds: 10, persons: PERSONS, incidents: INCIDENTS } });
      const feeds = createFakeFeeds({ streams: [], start: readSeedRecord(home).end, seed: "start-heap" });
      servers.push(await startFake(feeds.handler), await startFake(createFakeChannels().handler));
      const end = await startOf([home, ...servers.map((server) => server.url)]);
      expect(end.exit).toBeUndefined();
      expect(end.ready?.persons).toBe(PERSONS);
      // Each person has a route for each incident. With fewer routes, the start did not do the work that the limit is for.
      expect(end.ready?.routes).toBeGreaterThanOrEqual(PERSONS * INCIDENTS);
    } finally {
      for (const server of servers) await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
