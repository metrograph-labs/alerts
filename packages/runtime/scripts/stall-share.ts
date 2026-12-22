/**
 * This script fits the share of the stall excuse of the liveness probe from logs of the supervisor (`stallShareFit`). It
 * reads each file, or the standard input when it gets no file. It sends nothing and it changes no file.
 *
 * Take a copy of the log in a quiet hour, and read the copy on a different computer. A read of a large journal on a small
 * host can stop the runtime of that host.
 *
 * The output gives the runs by their end, the counts of each share and the picked share. A false stop is a run of failures
 * that ended with an answer, and that stops the runtime with that share. A spared stop is a run that ended with a stop, and
 * that does not stop the runtime with that share. The exit code is 1 when the picked share is not the share of now.
 *
 * Usage: `journalctl --output=cat … | node scripts/stall-share.ts [--large] [<file>...]`. The excuse of now is the one of a small
 * host (`SMALL_HOST_STALL`), and with `--large` the one of each other host (`LIVENESS_STALL`).
 */

import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { countOf, errorMessage } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { LIVENESS_FAILURES, LIVENESS_STALL, SMALL_HOST_STALL } from "../src/host.ts";
import { livenessReader, stallShareFit, type LivenessRun } from "../src/stall-share.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });

// The runs of one log. The reader takes one line at a time, because a journal is large.
async function runsOf(input: NodeJS.ReadableStream): Promise<readonly LivenessRun[]> {
  const reader = livenessReader();
  for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) reader.line(line);
  return reader.end();
}

try {
  const { values, positionals } = parseArgs({ options: { large: { type: "boolean", default: false } }, allowPositionals: true });
  const runs: LivenessRun[] = [];
  if (positionals.length === 0) runs.push(...(await runsOf(process.stdin)));
  for (const path of positionals) runs.push(...(await runsOf(createReadStream(path))));
  const stall = values.large ? LIVENESS_STALL : SMALL_HOST_STALL;
  const fit = stallShareFit(runs, { stall, failures: LIVENESS_FAILURES });
  print.line(`${countOf(runs.length, "run")} of liveness failures: ${String(fit.ends.answered)} ended with an answer, ${String(fit.ends.stopped)} with a stop, and ${String(fit.ends.open)} have no end in the log.`);
  print.line(`${countOf(fit.unmeasured, "failure")} with no measured share.`);
  print.table(
    fit.shares.map(({ share, falseStops, spared }) => [share.toFixed(2), falseStops, spared]),
    { head: ["share", "false stops", "spared stops"], align: ["end", "end", "end"] },
  );
  const change = fit.share !== stall.share;
  print.line(change ? `The fit picks the share ${String(fit.share)}. The share of now is ${String(stall.share)}.` : `The fit keeps the share ${String(stall.share)}: no other share has fewer false stops.`);
  process.exitCode = change ? 1 : 0;
} catch (error) {
  print.error(errorMessage(error));
  process.exitCode = 2;
}
