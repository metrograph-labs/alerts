/**
 * The check of the age of the code of a copy.
 *
 * A copy operates on the commit of its last deploy. A copy with old code has none of the later repairs, and no part told the owner.
 * This check counts the commits of `main` after the commit of the copy, one time in each day. It is one more check of the
 * drift watch. Thus a copy far behind gives the system report `system.drift.changed`, which gets `notice` at most.
 *
 * - The compare answer of the GitHub API gives the count. The repository is public, thus the request has no key.
 * - The step names the highest level that the count reached. Thus the report changes at a level, not at each commit.
 */
import { errorMessage } from "@mark1russell7/text";
import { send, statusLine, type Exchange, type Pace, type Transport } from "polite-crawler/api";
import type { DriftReading, DriftSource } from "./drift.ts";

/** The name of the check in the drift reports and in the health. */
export const CODE_AGE_CHECK = "commits-behind-main";

/** The levels of the count of commits behind `main`. A count below the first level gives no report. */
export const CODE_AGE_LEVELS: readonly number[] = [100, 200, 400, 800];

/** The public repository of the code of each copy. */
export const CODE_REPOSITORY = "metrograph-labs/alerts";

/**
 * This function gives the request of the compare of `commit` with `main`. The second page has the count and no list of the
 * files, thus the answer is small.
 */
export function codeAgeRequest(commit: string, userAgent: string): Exchange {
  const url = `https://api.github.com/repos/${CODE_REPOSITORY}/compare/${encodeURIComponent(commit)}...main?per_page=1&page=2`;
  return { method: "GET", url, headers: { accept: "application/vnd.github+json", "user-agent": userAgent }, body: null };
}

/** This function gives the reading of a compare answer: one change with the highest level that the count reached, or no change. */
export function codeAgeOf(body: string): DriftReading {
  let ahead: unknown;
  try {
    ahead = (JSON.parse(body) as { readonly ahead_by?: unknown } | null)?.ahead_by;
  } catch {
    ahead = undefined;
  }
  if (typeof ahead !== "number" || !Number.isSafeInteger(ahead) || ahead < 0) return { ok: false, message: "The compare answer has no count of commits." };
  const level = CODE_AGE_LEVELS.findLast((one) => ahead >= one);
  return level === undefined ? { ok: true, changes: 0, steps: [] } : { ok: true, changes: 1, steps: [`${String(level)}-or-more`] };
}

/** The options of the check of the age of the code. */
export interface CodeAgeOptions {
  /** The commit of the stage that this copy runs. */
  readonly commit: string;
  readonly transport: Transport;
  readonly pace: Pace;
  readonly userAgent: string;
}

/** This function makes the check of the age of the code, for the option `sources` of the drift watch. */
export function codeAge(options: CodeAgeOptions): DriftSource {
  const exchange = codeAgeRequest(options.commit, options.userAgent);
  const request = { source: "GitHub", host: new URL(exchange.url).host, what: "the compare of the commit with main", exchange, secrets: [], redact: (text: string) => text };
  return {
    name: CODE_AGE_CHECK,
    async read(signal) {
      try {
        const { reply } = await send(options.pace, options.transport, request, signal);
        return reply.status === 200 ? codeAgeOf(reply.body) : { ok: false, message: `GitHub gave ${statusLine(reply)} for the compare of the commit with main.` };
      } catch (error) {
        // The schedule ignores a read that the stop ended.
        if (signal.aborted) throw error;
        return { ok: false, message: errorMessage(error) };
      }
    },
  };
}
