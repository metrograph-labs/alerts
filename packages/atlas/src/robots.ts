/**
 * The robots check of the planned sources. A source with the decision `plan` gets an adapter later. The robots.txt of
 * its host can forbid the path before that time. This module compares the path of each planned source with the
 * robots.txt of its origin, and it reads each robots.txt one time. The caller gives the reader, so the module sends no request.
 */

import { errorMessage } from "@mark1russell7/text";
import { decide, type Robots } from "polite-crawler/robots";

import type { Source } from "./atlas.ts";

/** One planned source with the path that the check compares. */
export interface PlannedPath {
  /** The id of the source. */
  readonly source: string;
  /** The URL of the source. */
  readonly url: string;
}

/** One planned source whose path a rule of robots.txt forbids. */
export interface RefusedPath extends PlannedPath {
  /** The pattern of the rule, or `null` when the decision gives no rule. */
  readonly rule: string | null;
  /** The line of the rule in robots.txt, from 1, or `null` when the decision gives no line. */
  readonly line: number | null;
}

/** One origin whose robots.txt the check cannot read. The check does not know the rules of its paths. */
export interface UnreadOrigin {
  readonly origin: string;
  /** The reason, in words. */
  readonly reason: string;
  /** The ids of the planned sources of the origin. */
  readonly sources: readonly string[];
}

/** The result of the check. */
export interface RobotsReport {
  /** The count of the planned sources. */
  readonly sources: number;
  /** The count of the origins. The check reads one robots.txt for each of them. */
  readonly origins: number;
  /** The count of the sources with a permitted path. */
  readonly permitted: number;
  readonly refused: readonly RefusedPath[];
  readonly unread: readonly UnreadOrigin[];
}

/** This function gives the planned paths of each origin. An origin is the scheme, the host and the port of a URL. */
export function plannedPaths(sources: readonly Source[]): Map<string, PlannedPath[]> {
  const origins = new Map<string, PlannedPath[]>();
  for (const { decision, id, url } of sources) {
    if (decision !== "plan") continue;
    const { origin } = new URL(url);
    const paths = origins.get(origin);
    if (paths === undefined) origins.set(origin, [{ source: id, url }]);
    else paths.push({ source: id, url });
  }
  return origins;
}

/**
 * This function checks the path of each planned source. The function `read` gives the robots.txt of an origin, and the
 * check calls it one time for each origin. A `read` that rejects, or a robots.txt with `unreachable`, gives an unread
 * origin. It is not a refusal, because no rule of the site forbids the path.
 */
export async function checkRobots(sources: readonly Source[], read: (origin: string) => Promise<Robots>, token: string): Promise<RobotsReport> {
  const planned = plannedPaths(sources);
  const refused: RefusedPath[] = [];
  const unread: UnreadOrigin[] = [];
  let count = 0;
  const answers = await Promise.all(
    [...planned].map(async ([origin, paths]) => {
      try {
        const robots = await read(origin);
        return { origin, paths, robots, reason: robots.unreachable };
      } catch (error) {
        return { origin, paths, robots: undefined, reason: errorMessage(error) };
      }
    }),
  );
  for (const { origin, paths, robots, reason } of answers) {
    count += paths.length;
    if (robots === undefined || reason !== undefined) {
      unread.push({ origin, reason: reason ?? "no answer", sources: paths.map(({ source }) => source) });
      continue;
    }
    for (const path of paths) {
      const { pathname, search } = new URL(path.url);
      const { allowed, rule } = decide(robots, [token], `${pathname}${search}`);
      if (!allowed) refused.push({ ...path, rule: rule?.pattern ?? null, line: rule?.line ?? null });
    }
  }
  const unknown = unread.reduce((sum, { sources: ids }) => sum + ids.length, 0);
  return { sources: count, origins: planned.size, permitted: count - unknown - refused.length, refused, unread };
}

/** This function gives the report as Markdown lines, for the summary of a CI job. */
export function robotsText({ sources, origins, permitted, refused, unread }: RobotsReport): string {
  const lines = [`The check read the robots.txt of ${String(origins)} origins for ${String(sources)} planned sources. The rules permit ${String(permitted)} paths.`];
  if (refused.length > 0) {
    lines.push("", `A rule forbids the path of ${String(refused.length)} planned sources. Give each of them a different path, or a different decision:`, "");
    for (const { source, url, rule, line } of refused) {
      lines.push(`- \`${source}\`: ${url} (rule \`${rule ?? "unknown"}\`${line === null ? "" : `, line ${String(line)}`})`);
    }
  }
  if (unread.length > 0) {
    lines.push("", `The check cannot read the robots.txt of ${String(unread.length)} origins. These do not make the check fail:`, "");
    for (const { origin, reason, sources: ids } of unread) lines.push(`- ${origin}: ${reason} (${ids.map((id) => `\`${id}\``).join(", ")})`);
  }
  return `${lines.join("\n")}\n`;
}
