/**
 * This script makes the configuration of the chain (`chain` of `config.json`) from a joined stack and its risk report
 * (AL-263). It writes the result into one file with the mode 0o600. It does not change `config.json`.
 *
 * - The subjects come from the field `chain` of `config.json` in the private folder, or from the file of `--subjects`.
 * - The output names only counts. The stack and the subjects are private.
 * - The exit code is 1 when the input has a problem. Then the script writes no file.
 *
 * Usage: `node scripts/chain-of-joined.ts --joined <file> --risk <file> --out <file> [--subjects <file>]`
 */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createPrinter } from "@mark1russell7/text/print";
import type { ChainSubject } from "@mark1russell7/alerts";
import { chainOfJoined } from "../src/chain.ts";
import { alertsHome, CONFIG_FILE } from "../src/config.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });
const { values } = parseArgs({ options: { joined: { type: "string" }, risk: { type: "string" }, out: { type: "string" }, subjects: { type: "string" } } });
if (values.joined === undefined || values.risk === undefined || values.out === undefined) {
  print.error("Usage: node scripts/chain-of-joined.ts --joined <file> --risk <file> --out <file> [--subjects <file>]");
  process.exit(2);
}

const subjectsOf = async (): Promise<readonly ChainSubject[]> => {
  if (values.subjects !== undefined) return JSON.parse(await readFile(values.subjects, "utf8")) as ChainSubject[];
  const config = JSON.parse(await readFile(join(alertsHome(process.env, process.cwd()), CONFIG_FILE), "utf8")) as { chain?: { subjects?: ChainSubject[] } };
  return config.chain?.subjects ?? [];
};

const made = chainOfJoined({ joined: await readFile(values.joined, "utf8"), risk: JSON.parse(await readFile(values.risk, "utf8")) as unknown, subjects: await subjectsOf() });
if (!made.ok) {
  print.error(made.problems.join("\n"));
  process.exit(1);
}
await writeFile(values.out, `${JSON.stringify(made.config, null, 2)}\n`, { mode: 0o600 });
const parts = Array.isArray(made.config.stack["parts"]) ? made.config.stack["parts"].length : 0;
print.line(`The chain has ${String(parts)} parts, ${String(made.functions)} functions and ${String(made.config.subjects.length)} subjects.`);
