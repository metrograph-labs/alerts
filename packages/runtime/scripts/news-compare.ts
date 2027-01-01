/**
 * This script makes the paid comparison of the news reader with the real language models, and it writes the record. It costs
 * money: `--cap` is the most that it costs, in US dollars. It operates only on a host with the federation rule of the models.
 *
 * With `OTEL_EXPORTER_OTLP_ENDPOINT`, for example from `otel.env`, the script exports its signals as the runtime does.
 *
 * Usage: `node --env-file=<secrets.env> [--env-file=<otel.env>] scripts/news-compare.ts --cap <US dollars> --out <file>`
 *
 * The exit code is 0 for a ladder that is worth its cost, 1 for a ladder that is not, 2 for a wrong command and 3 for no verdict.
 */
import { accessSync, constants, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { errorMessage } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { writeFileAtomicSync } from "@procedures/fs/files";
import { compareNewsModels, newsComparisonLines } from "../src/news-compare.ts";
import { runtimeExport, runtimeVersion, startTelemetry } from "../src/telemetry.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });
const { values } = parseArgs({ options: { cap: { type: "string" }, out: { type: "string" } } });
if (values.cap === undefined || values.out === undefined) {
  print.error("Usage: node --env-file=<secrets.env> [--env-file=<otel.env>] scripts/news-compare.ts --cap <US dollars> --out <file>");
  process.exitCode = 2;
} else {
  const telemetry = startTelemetry({ version: await runtimeVersion(), copy: "news-compare", ...(await runtimeExport()) });
  try {
    // A folder that takes no file must stop the script before the cost, not after it.
    const folder = dirname(values.out);
    mkdirSync(folder, { recursive: true });
    accessSync(folder, constants.W_OK);
    const compared = await compareNewsModels({ secret: (name) => process.env[name], fetch, now: Date.now, cap: Number(values.cap) });
    if (compared.tag === "err") {
      print.error(compared.error);
      process.exitCode = 2;
    } else {
      // The lines come before the file, thus a full disk does not hide a result that cost money.
      for (const line of newsComparisonLines(compared.value)) print.line(line);
      process.exitCode = { worth: 0, "not-worth": 1, unread: 3 }[compared.value.verdict];
      writeFileAtomicSync(values.out, `${JSON.stringify(compared.value, null, 2)}\n`);
    }
  } catch (error) {
    print.error(errorMessage(error));
    process.exitCode = 3;
  } finally {
    await telemetry.shutdown();
  }
}
