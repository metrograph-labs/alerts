/**
 * This script measures the up share of each check of Healthchecks.io in `secrets.env` (AL-261). It reads the list of the
 * checks one time, then the flips of each check. It gives the share of 24 hours, 3 days and 7 days, with the rules of the
 * runtime (`uptimeWindows`).
 *
 * - A check is each key of `secrets.env` with `PING_URL` in its name. The output names only the key.
 * - The output holds no key of the API, no ping URL and no id of a check.
 * - The exit code is 1 when the shared check (`HEALTHCHECKS_LOUD_PING_URL`) is down longer than `JOINT_LIMIT` in 7 days.
 *
 * Usage: `node scripts/measure-uptime.ts` (the private folder is `ALERTS_HOME`, or `~/.alerts`)
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { countOf, errorMessage } from "@mark1russell7/text";
import { createPrinter } from "@mark1russell7/text/print";
import { redactSecrets } from "@mark1russell7/text/redact";
import { fetchTransport, send, statusLine, type Exchange } from "polite-crawler/api";
import { HostScheduler, realClock } from "polite-crawler/politeness";
import { alertsHome, parseSecrets, readText, SECRETS_FILE } from "../src/config.ts";
import { checkOfPingUrl, checksRequest } from "../src/heartbeat.ts";
import { CHECKS_KEY, LOUD_PING_URL_KEY, USER_AGENT_NAME } from "../src/instance.ts";
import { flipsOf, flipsRequest, JOINT_LIMIT, JOINT_WINDOW, uptimeWindows, type UptimeWindow } from "../src/joint.ts";

const print = createPrinter({ out: process.stdout, err: process.stderr });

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
  const windows = uptimeWindows({ flips: flips.flips, status: found.check.status, lag: found.check.timeout + found.check.grace, at });
  print.line(`${name}: ${found.check.status}. ${windows.map(windowText).join(", ")}.`);
  const week = windows.find((window) => window.size === JOINT_WINDOW);
  if (name === LOUD_PING_URL_KEY && week !== undefined && week.down > JOINT_LIMIT) {
    print.error(`${name}: the shared check is down ${hours(week.down)} in 7 days. The limit is ${hours(JOINT_LIMIT)}.`);
    failed = true;
  }
}
process.exitCode = failed ? 1 : 0;
