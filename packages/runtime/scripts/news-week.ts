/**
 * This script writes the record of the news reader on live news from a copy of the log of a copy of the system: each report with
 * its kind, its place and its probability, and the spend of the month.
 *
 * Give copies of the files (`VACUUM INTO`), not the live files. The record holds no title and no address of an article.
 *
 * Usage: `node scripts/news-week.ts --log <copy of runtime.sqlite> --out <file> [--days 7] [--at <ISO time>] [--quotas <copy of quotas.sqlite> --cap <monthly cap>]`
 *
 * The exit code is 0 for a record, 2 for a wrong command and 3 for a window with no fetch of the news source.
 */
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { countOf } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { writeFileAtomicSync } from "@procedures/fs/files";
import { SqliteHostStateStore } from "polite-crawler";
import { NEWS_WEEK, newsMonthSpend, readNewsWeek } from "../src/news-week.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });
const { values } = parseArgs({
  options: { log: { type: "string" }, out: { type: "string" }, days: { type: "string" }, at: { type: "string" }, quotas: { type: "string" }, cap: { type: "string" } },
});
const { log, out, quotas } = values;
const length = values.days === undefined ? NEWS_WEEK : Number(values.days) * 86_400_000;
const to = values.at === undefined ? Date.now() : Date.parse(values.at);
const cap = Number(values.cap);
// The store makes a file that is absent. A wrong path must not give a spend of 0.
const spendAsked = quotas !== undefined || values.cap !== undefined;
const spendKnown = quotas !== undefined && existsSync(quotas) && Number.isFinite(cap) && cap > 0;
if (log === undefined || out === undefined || !(Number.isFinite(length) && length > 0) || Number.isNaN(to) || (spendAsked && !spendKnown)) {
  print.error("Usage: node scripts/news-week.ts --log <copy of runtime.sqlite> --out <file> [--days 7] [--at <ISO time>] [--quotas <copy of quotas.sqlite> --cap <monthly cap>]");
  process.exitCode = 2;
} else {
  const store = quotas === undefined ? undefined : new SqliteHostStateStore(quotas);
  const record = readNewsWeek(log, { from: to - length, to }, store === undefined ? undefined : newsMonthSpend(store, cap, to));
  store?.close();
  writeFileAtomicSync(out, `${JSON.stringify(record, null, 2)}\n`);
  print.line(`${countOf(record.fetches, "fetch", "fetches")}, ${String(record.failures)} failed. ${countOf(record.reports.length, "report")}.`);
  for (const [kind, count] of Object.entries(record.kinds)) print.line(`  ${kind}: ${String(count)}`);
  if (record.monthSpend !== undefined) print.line(`Spend of the month: ${record.monthSpend.toFixed(4)}.`);
  process.exitCode = record.fetches === 0 ? 3 : 0;
}
