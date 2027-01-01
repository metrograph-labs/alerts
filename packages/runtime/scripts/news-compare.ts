/**
 * This script makes the paid comparison of the news reader with the real language models, and it writes the record. It costs
 * money: `--cap` is the most that it costs, in US dollars. It operates only on a host with the federation rule of the models.
 *
 * Usage: `node --env-file=<secrets.env> scripts/news-compare.ts --cap <US dollars> --out <file>`
 *
 * The exit code is 0 for a ladder that is worth its cost, 1 for a ladder that is not, 2 for a wrong command and 3 for no verdict.
 */
import { parseArgs } from "node:util";
import { errorMessage } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { writeFileAtomicSync } from "@procedures/fs/files";
import { compareNewsModels, newsComparisonLines } from "../src/news-compare.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });
const { values } = parseArgs({ options: { cap: { type: "string" }, out: { type: "string" } } });
if (values.cap === undefined || values.out === undefined) {
  print.error("Usage: node --env-file=<secrets.env> scripts/news-compare.ts --cap <US dollars> --out <file>");
  process.exitCode = 2;
} else {
  try {
    const compared = await compareNewsModels({ secret: (name) => process.env[name], fetch, now: Date.now, cap: Number(values.cap) });
    if (compared.tag === "err") {
      print.error(compared.error);
      process.exitCode = 2;
    } else {
      writeFileAtomicSync(values.out, `${JSON.stringify(compared.value, null, 2)}\n`);
      for (const line of newsComparisonLines(compared.value)) print.line(line);
      process.exitCode = { worth: 0, "not-worth": 1, unread: 3 }[compared.value.verdict];
    }
  } catch (error) {
    print.error(errorMessage(error));
    process.exitCode = 3;
  }
}
