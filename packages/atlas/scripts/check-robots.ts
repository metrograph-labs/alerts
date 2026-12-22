/**
 * This script reads the robots.txt of each origin that has a planned source, one time for each origin. It exits with 1
 * when a rule forbids the path of a planned source. It writes the report to the standard output and, in a CI job, to the
 * summary of the job. It sends requests to outside servers, so it operates in CI only.
 */

import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createRuntime } from "polite-crawler";

import { checkRobots, readAtlas, robotsText } from "../src/index.ts";

/** The product token of the check. It is the name in the `User-Agent` of the runtime. */
const TOKEN = "alerts-runtime";

if (import.meta.main) {
  const dir = mkdtempSync(join(tmpdir(), "atlas-robots-"));
  const runtime = createRuntime({ dir, token: TOKEN, userAgent: TOKEN, renderer: false });
  try {
    const report = await checkRobots(readAtlas().sources, async (origin) => (await runtime.crawler.readRobots(`${origin}/`)).robots, TOKEN);
    const text = robotsText(report);
    process.stdout.write(text);
    const summary = process.env["GITHUB_STEP_SUMMARY"];
    if (summary !== undefined && summary !== "") appendFileSync(summary, text);
    if (report.refused.length > 0) process.exitCode = 1;
  } finally {
    await runtime.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
