/**
 * This script is the bench test of the receiver with a real SDR dongle and a real transmitter. It starts the receiver of
 * the runtime, records each line of the decoder, and ends at the first weekly or monthly test. A person runs it on the
 * host of the dongle. CI has no dongle, thus the job `nwr-decode` does not use it.
 *
 * Usage:
 * - `node scripts/bench.ts host` tells which programs the host has.
 * - `node scripts/bench.ts listen --frequency <hertz> --out <file> [--minutes <n>] [--ppm <n>] [--gain <dB>] [--device <n>]` listens, and adds each line to the record file.
 * - `node scripts/bench.ts judge --lines <file>` judges a record file again. It needs no dongle.
 *
 * The exit code is 0 for a pass, 1 for a bench with no test, and 2 for a host or an option that is not correct.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { wallClock } from "@mark1russell7/algebra/clock";
import { benchRecord, benchReport, judgeBench, readBenchRecord, type BenchLine, type BenchResult } from "../src/bench.ts";
import { GROUP_GAP_MS } from "../src/assembler.ts";
import { createLineFeed } from "../src/feed.ts";
import { readDecoderLine } from "../src/lines.ts";
import { checkHost, createReceiver, type TunerOptions } from "../src/receiver.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  allowNegative: false,
  options: { frequency: { type: "string" }, out: { type: "string" }, lines: { type: "string" }, minutes: { type: "string", default: "90" }, ppm: { type: "string" }, gain: { type: "string" }, device: { type: "string" } },
});
const mode = positionals[0];
const print = (text: string): void => void process.stdout.write(`${text}\n`);

const numericOption = (name: string, value: string | undefined): number | undefined => {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (value.trim() === "" || !Number.isFinite(number)) throw new RangeError(`The option --${name} is not a number.`);
  return number;
};

async function host(): Promise<boolean> {
  const check = await checkHost();
  for (const program of check.programs) print(program.found ? `${program.name}: ${program.path}` : `${program.name}: the host does not have it`);
  return check.ready;
}

async function listen(tuner: TunerOptions, out: string, minutes: number): Promise<BenchResult> {
  const clock = wallClock();
  const feed = createLineFeed(1);
  const lines: BenchLine[] = [];
  let finish: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const receiver = createReceiver({
    feed: {
      ...feed,
      add: (text, at) => {
        lines.push({ at, text });
        appendFileSync(out, benchRecord({ at, text }));
        print(text);
        // The gap closes the last group of copies. Then the judge reads the record with the message complete.
        if (readDecoderLine(text)?.kind === "end") clock.after(GROUP_GAP_MS + 1000, () => void judgeBench(lines, clock.now()).then((result) => (result.pass ? finish() : undefined)));
      },
    },
    tuner,
    clock,
    onLog: (log) => print(`${log.program}: ${log.line}`),
  });
  const limit = clock.after(minutes * 60_000, finish);
  process.once("SIGINT", finish);
  receiver.start();
  await ended;
  limit();
  const { ended: stop } = receiver.state();
  if (stop !== undefined) print(`The last stop of the receiver: ${stop.reason}`);
  await receiver.close();
  return judgeBench(lines, clock.now());
}

async function main(): Promise<number> {
  if (mode === "host") return (await host()) ? 0 : 2;
  if (mode === "judge") {
    if (values.lines === undefined) throw new RangeError("The mode judge needs the option --lines.");
    const lines = readBenchRecord(readFileSync(values.lines, "utf8"));
    const result = await judgeBench(lines, (lines.at(-1)?.at ?? 0) + GROUP_GAP_MS + 1000);
    print(benchReport(result));
    return result.pass ? 0 : 1;
  }
  if (mode !== "listen") throw new RangeError("The mode is host, listen or judge.");
  const frequency = numericOption("frequency", values.frequency);
  const minutes = numericOption("minutes", values.minutes) ?? 90;
  if (frequency === undefined || values.out === undefined) throw new RangeError("The mode listen needs the options --frequency and --out.");
  if (minutes <= 0) throw new RangeError("The option --minutes must be more than 0.");
  if (!(await host())) return 2;
  const [ppm, gain, device] = [numericOption("ppm", values.ppm), numericOption("gain", values.gain), numericOption("device", values.device)];
  const result = await listen({ frequency, ...(ppm === undefined ? {} : { ppm }), ...(gain === undefined ? {} : { gain }), ...(device === undefined ? {} : { device }) }, values.out, minutes);
  print(benchReport(result));
  return result.pass ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  if (!(error instanceof RangeError)) throw error;
  print(error.message);
  process.exitCode = 2;
}
// A timer of the judge can still wait after the end of the bench.
process.exit();
