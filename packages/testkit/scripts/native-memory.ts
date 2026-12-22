/**
 * This script measures the memory of the runtime outside its V8 heap: the anonymous resident memory less the size of the
 * heap. Each child is a fresh process (`freshArms` of `@mark1russell7/rigor-bench`). It opens a copy of a seeded home, and it
 * does passes for a fixed time. The arms are the start with no flag and the start with each memory setting:
 *
 * - `plain`: the heap limit only.
 * - `semi-<n>`: also `--max-semi-space-size=<n>`, the largest size of a half of the new space in MiB.
 * - `arenas-2`: also `MALLOC_ARENA_MAX=2` in the environment.
 * - `no-pool`: also `--no-memory-pool`, thus V8 keeps no freed page for a new use.
 * - `small-host`: the flags that the supervisor gives the runtime on a small host (`SMALL_HOST_FLAGS`).
 * - `otlp-logs`: the settings of `small-host`, and the OTLP export of the log records to a fake receiver of the same process.
 * - `otlp-all`: also the OTLP export of the spans and of the metrics.
 *
 * Each child starts the context of the traces, as the runtime does. The difference of `otlp-logs` and `small-host` is the
 * memory cost of the export. The receiver keeps no body, thus its part is small.
 *
 * The order of the arms turns in each round. The line of a child gives the medians over its samples and its CPU time, because
 * a small new space collects more frequently. It is a measure, not a gate, and it needs `/proc` (Linux).
 *
 * Usage: `node scripts/native-memory.ts <folder> [rounds] [seconds] [persons] [arm,...]`. With no arms, the script operates each
 * arm. The script writes the record of each child to
 * `<folder>/native-memory.jsonl` and a table of the medians to its output and to `GITHUB_STEP_SUMMARY`.
 */
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { emitUptime, openMeasuredRuntime, procFields, runtimeExport, SMALL_HOST_FLAGS, startBlockWatch, startTelemetry, STATUS_PATH } from "@mark1russell7/alerts-runtime";
import { wallClock } from "@mark1russell7/algebra/clock";
import { freshArms, type ArmProcess } from "@mark1russell7/rigor-bench/fresh";
import { median } from "@mark1russell7/rigor-statistics";
import { createFakeChannels } from "../src/fake-channels.ts";
import { createFakeFeeds } from "../src/fake-feeds.ts";
import { startFake } from "../src/fake-server.ts";
import { DEFAULT_LEVELS, readSeedRecord, seedHome } from "../src/seed-home.ts";

const MIB = 1_048_576;
const SCRIPT = fileURLToPath(import.meta.url);

/** The heap limit of each arm in MiB: the limit of the runtime on a host with 1 GiB of memory. */
const HEAP = 448;

/** The variable of a child that exports its telemetry to a fake receiver. */
const EXPORT_VARIABLE = "NATIVE_MEMORY_EXPORT";

const SMALL = { flags: [...SMALL_HOST_FLAGS], env: [] };

/** The memory settings of each arm: the node flags and the environment of its child. */
export const NATIVE_ARMS: Readonly<Record<string, { readonly flags: readonly string[]; readonly env: readonly string[] }>> = {
  plain: { flags: [], env: [] },
  "semi-4": { flags: ["--max-semi-space-size=4"], env: [] },
  "semi-8": { flags: ["--max-semi-space-size=8"], env: [] },
  "semi-16": { flags: ["--max-semi-space-size=16"], env: [] },
  "arenas-2": { flags: [], env: ["MALLOC_ARENA_MAX=2"] },
  "no-pool": { flags: ["--no-memory-pool"], env: [] },
  "small-host": SMALL,
  "otlp-logs": { ...SMALL, env: [`${EXPORT_VARIABLE}=1`, "OTEL_TRACES_EXPORTER=none", "OTEL_METRICS_EXPORTER=none"] },
  "otlp-all": { ...SMALL, env: [`${EXPORT_VARIABLE}=1`, "OTEL_METRIC_EXPORT_INTERVAL=5000", "OTEL_METRIC_EXPORT_TIMEOUT=2000"] },
};

/** The fields of the line of a child that the table shows, in bytes. */
export const NATIVE_FIELDS = ["openRss", "rss", "native", "nativeHigh", "heapTotal"] as const;

/** This function gives the table of the medians of each arm: the memory in MiB, and the CPU time of one pass. */
export function nativeTable(processes: readonly ArmProcess[]): string {
  const rows = [...new Set(processes.map((record) => record.arm))].map((arm) => {
    const own = processes.filter((record) => record.arm === arm);
    const of = (field: string): number =>
      median(
        own.map((record) => {
          const value = record.fields?.extra?.[field];
          if (typeof value !== "number") throw new Error(`The child of the arm ${arm} in round ${String(record.round)} has no number ${field}.`);
          return value;
        }),
      );
    return `| ${arm} | ${String(own.length)} | ${NATIVE_FIELDS.map((field) => (of(field) / MIB).toFixed(0)).join(" | ")} | ${median(own.map((record) => record.ms)).toFixed(1)} |`;
  });
  return [
    "### The memory of the runtime outside its heap",
    "",
    "Each memory is the median of the children in MiB. The native memory is the anonymous resident memory less the heap.",
    "",
    "| arm | children | rss after the open | rss | native | native, 90th percentile | heap | CPU ms of a pass |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

/** This function gives the arms with these names, or each arm with no names. It refuses a name that is not an arm. */
export function armsOf(names: string | undefined): readonly string[] {
  if (names === undefined) return Object.keys(NATIVE_ARMS);
  const list = names.split(",");
  for (const name of list) if (!Object.hasOwn(NATIVE_ARMS, name)) throw new Error(`The arm ${name} is not one of ${Object.keys(NATIVE_ARMS).join(", ")}.`);
  return list;
}

/** This function gives the value at the fraction `p` of the sorted values. */
const at = (values: readonly number[], p: number): number => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(p * values.length))]!;

/** This function gives a made-up flip of the check of this copy. */
const flip = (time: number): Parameters<typeof emitUptime>[0][number] => ({ id: `flip:measure:${String(time)}`, type: "flip", time, at: new Date(time).toISOString(), check: "measure", up: true, flipAt: time });

/** This function operates one child: the open of a copy of the seeded home, then passes for `seconds`. */
async function child(seed: string, seconds: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "native-memory-"));
  const home = join(dir, "home");
  cpSync(seed, home, { recursive: true });
  const start = readSeedRecord(home).end + 60_000;
  const feeds = createFakeFeeds({ streams: [{ kind: "event", perSecond: 0.5, eventBytes: 2000 }], start: start - 600_000, seed: "native-memory" });
  const servers = [await startFake(feeds.handler), await startFake(createFakeChannels().handler)];
  let received = 0;
  if (process.env[EXPORT_VARIABLE] === "1") {
    const receiver = await startFake(() => {
      received += 1;
      return { status: 200, headers: { "content-type": "application/json" }, body: "{}" };
    });
    servers.push(receiver);
    process.env["OTEL_EXPORTER_OTLP_ENDPOINT"] = receiver.url;
    process.env["OTEL_EXPORTER_OTLP_PROTOCOL"] = "http/json";
  }
  const telemetry = startTelemetry({ version: "0.0.0", copy: "measure", ...(await runtimeExport()) });
  // The live runtime has the watch of long blocks and its worker thread, thus the child has them too.
  const watch = startBlockWatch({ target: join(dir, "block-watch.log") });
  await watch.ready;
  const measured = await openMeasuredRuntime(home, { wall: wallClock({ start }), startSnapshot: true, services: { feeds: servers[0]!.url, channels: servers[1]!.url } });
  const openRss = process.memoryUsage.rss();
  const rows: { readonly rss: number; readonly native: number; readonly heapTotal: number }[] = [];
  const sample = (): void => {
    const anon = procFields(readFileSync(STATUS_PATH, "utf8"), ["RssAnon"]).RssAnon;
    if (anon === undefined) throw new Error(`The file ${STATUS_PATH} has no RssAnon.`);
    const { rss, heapTotal } = process.memoryUsage();
    rows.push({ rss, native: anon - heapTotal, heapTotal });
  };
  const timer = setInterval(sample, 250);
  const cpu = process.cpuUsage();
  const until = performance.now() + seconds * 1000;
  let passes = 0;
  while (performance.now() < until) {
    await measured.pass();
    passes += 1;
    // The measured runtime reads no check of its up time, thus the child gives the records of one flip for each pass.
    emitUptime([flip(start + passes)]);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  clearInterval(timer);
  sample();
  const used = process.cpuUsage(cpu);
  const native = rows.map((row) => row.native);
  const line = {
    ms: (used.user + used.system) / 1000 / passes,
    passes,
    openRss,
    rss: median(rows.map((row) => row.rss)),
    native: median(native),
    nativeHigh: at(native, 0.9),
    nativeLow: at(native, 0),
    heapTotal: median(rows.map((row) => row.heapTotal)),
  };
  await measured.close();
  await watch.stop();
  await telemetry.shutdown();
  process.stdout.write(`${JSON.stringify({ ...line, received })}\n`);
  for (const server of servers) await server.close();
  rmSync(dir, { recursive: true, force: true });
}

if (import.meta.main === true) {
  if (process.argv[2] === "--child") {
    await child(process.argv[3]!, Number(process.argv[4]));
  } else {
    const [folder, roundsText, secondsText, personsText, armsText] = process.argv.slice(2);
    if (folder === undefined) throw new Error("Give the folder of the records.");
    const [rounds, seconds, persons] = [Number(roundsText ?? "6"), Number(secondsText ?? "20"), Number(personsText ?? "5")];
    const arms = armsOf(armsText);
    mkdirSync(folder, { recursive: true });
    const scratch = mkdtempSync(join(tmpdir(), "native-memory-seed-"));
    const seed = join(scratch, "home");
    await seedHome(seed, { log: 80 * MIB, seed: "native-memory", levels: { ...DEFAULT_LEVELS, persons, incidents: 200 } });
    const run = await freshArms({
      arms: arms.map((id) => ({
        id,
        case: id,
        command: ["env", ...NATIVE_ARMS[id]!.env, process.execPath, `--max-old-space-size=${String(HEAP)}`, ...NATIVE_ARMS[id]!.flags, SCRIPT],
      })),
      args: () => ["--child", seed, String(seconds)],
      rounds,
    });
    rmSync(scratch, { recursive: true, force: true });
    writeFileSync(join(folder, "native-memory.jsonl"), run.processes.map((record) => `${JSON.stringify({ ...record, env: run.env })}\n`).join(""));
    const table = nativeTable(run.processes);
    process.stdout.write(table);
    const summary = process.env["GITHUB_STEP_SUMMARY"];
    if (summary !== undefined && summary !== "") appendFileSync(summary, table);
  }
}
