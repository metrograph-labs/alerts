/**
 * This script measures the up share of each check of Healthchecks.io in `secrets.env` (AL-261). It reads the list of the
 * checks one time, then the flips of each check. It gives the share of 24 hours, 3 days and 7 days, with the rules of the
 * runtime (`uptimeWindows`).
 *
 * - A check is each key of `secrets.env` with `PING_URL` in its name. The output names only the key.
 * - The output holds no key of the API, no ping URL and no id of a check.
 * - The exit code is 1 when the shared check (`HEALTHCHECKS_LOUD_PING_URL`) is down longer than `JOINT_LIMIT` in 7 days.
 *
 * A fixed window (AL-148) reads the window from `--from` to `--to` in place of the windows before the read:
 *
 * - Each `--exclude <start>/<end>` cuts a span out of the counted time, for example a deploy of a copy.
 * - The output gives the joint down share, the down share of each copy, their product and the excess (`jointWindowRead`).
 *   Each has a 95% bootstrap interval over the days of the window.
 * - The exit code is 1 when the joint down share is above the share of the target (`JOINT_LIMIT` in 7 days).
 *
 * Usage: `node scripts/measure-uptime.ts [--from <ISO time> --to <ISO time> [--exclude <ISO time>/<ISO time>]...]`
 * (the private folder is `ALERTS_HOME`, or `~/.alerts`)
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { countOf, errorMessage } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { redactSecrets } from "@mark1russell7/text/redact";
import { fetchTransport, send, statusLine, type Exchange } from "polite-crawler/api";
import { HostScheduler, realClock } from "polite-crawler/politeness";
import { alertsHome, parseSecrets, readText, SECRETS_FILE } from "../src/config.ts";
import { checkOfPingUrl, checksRequest } from "../src/heartbeat.ts";
import { CHECKS_KEY, LOUD_PING_URL_KEY, USER_AGENT_NAME } from "../src/instance.ts";
import { flipsOf, flipsRequest, JOINT_LIMIT, JOINT_WINDOW, uptimeWindows } from "../src/joint.ts";
import { jointWindowRead, type CheckFlips, type FixedWindow } from "../src/joint-window.ts";
import type { UptimeWindow } from "../src/uptime-window.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });

// The fixed window of the arguments, or undefined for the windows before the read.
function windowOfArgs(): FixedWindow | undefined {
  const { values } = parseArgs({ options: { from: { type: "string" }, to: { type: "string" }, exclude: { type: "string", multiple: true } } });
  if (values.from === undefined && values.to === undefined && values.exclude === undefined) return undefined;
  const time = (text: string | undefined, name: string): number => {
    const at = text === undefined ? Number.NaN : Date.parse(text);
    if (!Number.isFinite(at)) throw new RangeError(`The option ${name} needs an ISO time, for example 2026-12-02T02:30:00Z.`);
    return at;
  };
  const exclude = (values.exclude ?? []).map((span) => {
    const [start, end, ...rest] = span.split("/");
    if (rest.length > 0) throw new RangeError("The option --exclude needs two ISO times with a slash between them.");
    return { start: time(start, "--exclude"), end: time(end, "--exclude") };
  });
  return { from: time(values.from, "--from"), to: time(values.to, "--to"), exclude };
}

let fixed: FixedWindow | undefined;
try {
  fixed = windowOfArgs();
} catch (error) {
  print.error(errorMessage(error));
  process.exit(2);
}

const home = alertsHome(process.env, process.cwd());
const parsed = parseSecrets(await readText(() => readFile(join(home, SECRETS_FILE), "utf8")));
if (parsed.tag === "err") {
  print.error(parsed.error.join("\n"));
  process.exit(2);
}
const keys = parsed.value;
const apiKey = keys[CHECKS_KEY] ?? "";
const checks = Object.keys(keys)
  .filter((name) => name.includes("PING_URL") && (keys[name] ?? "") !== "")
  .sort();
if (apiKey === "" || checks.length === 0) {
  print.error(`The file ${SECRETS_FILE} needs ${CHECKS_KEY} and at least one key with PING_URL in its name.`);
  process.exit(2);
}
const secrets = [apiKey, ...checks.map((name) => keys[name]!)];
const pace = { scheduler: new HostScheduler(realClock, 1), now: realClock.now };
const transport = fetchTransport({ userAgent: USER_AGENT_NAME });

// The body of one request, or a problem with no secret.
async function get(exchange: Exchange, what: string): Promise<{ readonly body: string } | { readonly problem: string }> {
  try {
    const input = { source: "Healthchecks.io", host: new URL(exchange.url).host, what, exchange, secrets, redact: redactSecrets };
    const answer = await send(pace, transport, input);
    return answer.reply.status === 200 ? { body: answer.reply.body } : { problem: `The management API gave ${statusLine(answer.reply)} for ${what}.` };
  } catch (error) {
    return { problem: redactSecrets(errorMessage(error), secrets) };
  }
}

const percent = (share: number): string => `${(share * 100).toFixed(2)}%`;
const hours = (ms: number): string => `${(ms / 3_600_000).toFixed(2)} h`;
const windowText = (window: UptimeWindow): string => `${window.name} ${percent(window.share)} (${hours(window.down)} down, ${countOf(window.spans, "span")})`;

const listed = await get(checksRequest(apiKey, USER_AGENT_NAME), "the checks of the project");
if ("problem" in listed) {
  print.error(listed.problem);
  process.exit(2);
}
let failed = false;
const at = realClock.now();
const read: CheckFlips[] = [];
for (const name of checks) {
  const found = checkOfPingUrl(listed.body, keys[name]!);
  if (!found.ok || found.check.id === "") {
    print.error(`${name}: ${found.ok ? "The check has no id." : found.problem}`);
    failed ||= name === LOUD_PING_URL_KEY;
    continue;
  }
  const flipped = await get(flipsRequest(apiKey, found.check.id, USER_AGENT_NAME), `the flips of ${name}`);
  const flips = "problem" in flipped ? flipped : flipsOf(flipped.body);
  if ("problem" in flips) {
    print.error(`${name}: ${flips.problem}`);
    failed ||= name === LOUD_PING_URL_KEY;
    continue;
  }
  read.push({ name, flips: flips.flips, status: found.check.status, lag: found.check.timeout + found.check.grace });
  if (fixed !== undefined) continue;
  const windows = uptimeWindows({ flips: flips.flips, status: found.check.status, lag: found.check.timeout + found.check.grace, at });
  print.line(`${name}: ${found.check.status}. ${windows.map(windowText).join(", ")}.`);
  const week = windows.find((window) => window.size === JOINT_WINDOW);
  if (name === LOUD_PING_URL_KEY && week !== undefined && week.down > JOINT_LIMIT) {
    print.error(`${name}: the shared check is down ${hours(week.down)} in 7 days. The limit is ${hours(JOINT_LIMIT)}.`);
    failed = true;
  }
}
if (fixed !== undefined) failed = windowReport(fixed, read) || failed;
process.exitCode = failed ? 1 : 0;

// The report of a fixed window. It gives true when the joint down share is above the share of the target.
function windowReport(window: FixedWindow, flips: readonly CheckFlips[]): boolean {
  const joint = flips.find((check) => check.name === LOUD_PING_URL_KEY);
  if (joint === undefined) {
    print.error(`The fixed window needs the flips of ${LOUD_PING_URL_KEY}.`);
    return true;
  }
  const result = jointWindowRead(joint, flips.filter((check) => check !== joint), window);
  const interval = (value: { readonly estimate: number; readonly low: number; readonly high: number }): string =>
    `${value.estimate.toFixed(5)} (95% interval ${value.low.toFixed(5)} to ${value.high.toFixed(5)})`;
  print.line(`Window ${new Date(window.from).toISOString()} to ${new Date(window.to).toISOString()}: ${hours(result.counted)} counted, ${countOf(result.blocks.length, "block")}.`);
  print.line(`${joint.name}: joint down share ${interval(result.joint.interval)}, ${hours(result.joint.down)} down, ${countOf(result.joint.spans, "span")}.`);
  for (const copy of result.copies) print.line(`${copy.name}: down share ${copy.downShare.toFixed(5)}, ${hours(copy.down)} down, ${countOf(copy.spans, "span")}.`);
  if (result.product !== undefined) print.line(`The product of the copy shares: ${interval(result.product)}.`);
  if (result.excess !== undefined) print.line(`The excess of the joint share over the product: ${interval(result.excess)}.`);
  const target = JOINT_LIMIT / JOINT_WINDOW;
  if (result.joint.downShare <= target) return false;
  print.error(`${joint.name}: the joint down share ${result.joint.downShare.toFixed(5)} is above the share of the target, ${target.toFixed(5)}.`);
  return true;
}
