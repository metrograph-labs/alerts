/**
 * This script measures the steps of a pass before the view of the state, with the fixture of `src/view-steps.ts`. The job
 * `blocks-measure` of the workflow `gates.yml` starts it in CI, because time on a shared computer tells nothing.
 *
 * Usage: node scripts/view-steps.ts <folder>. The script writes one JSON line. With the environment variable `STEP_LIMIT_MS`,
 * it is a gate. It exits with 1 when one step has more work of the thread than the limit, or when it cannot read the case.
 */
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { measureViewSteps, viewStepsVerdict } from "../src/view-steps.ts";

const [folder] = process.argv.slice(2);
if (folder === undefined) throw new Error("Give a scratch folder.");
const limitText = process.env["STEP_LIMIT_MS"] ?? "";
await mkdir(folder, { recursive: true });
const dir = await mkdtemp(join(folder, "view-steps-"));
try {
  const record = await measureViewSteps(dir);
  console.log(JSON.stringify({ kind: "view-steps", ...record }));
  if (limitText !== "") {
    const verdict = viewStepsVerdict(record, Number(limitText));
    console.error(verdict.text);
    if (!verdict.ok) process.exitCode = 1;
  }
} finally {
  await rm(dir, { recursive: true, force: true });
}
