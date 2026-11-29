/**
 * The reader of the answer of RansomLook. The path `/api/recent` gives a JSON array of the newest posts of the leak sites.
 * The reader reads only the fields `post_title`, `discovered`, `group_name`, `misp_uuid` and `private` of each post. The
 * other fields, for example `description`, `magnet` and `screen`, can hold personal data.
 */

import { isRecord } from "@mark1russell7/optional/read";

import { cleanName, type AnswerRead, type ClaimBody } from "./claim.ts";

/** The pattern of the field `discovered`: a date and a time in UTC with no zone, and an optional fraction of a second. */
const DISCOVERED_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?$/;

/** This function reads the field `discovered` of a post as a time in UTC, or gives `undefined`. */
export function readDiscovered(text: string): number | undefined {
  const match = DISCOVERED_PATTERN.exec(text.trim());
  if (match === null) return undefined;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [number, number, number, number, number, number];
  const time = Date.UTC(year, month - 1, day, hour, minute, second);
  // A day that does not exist, for example 2026-02-30, moves to a different day.
  return new Date(time).getUTCDate() === day && month >= 1 && month <= 12 && hour < 24 && minute < 60 && second < 60 ? time : undefined;
}

/** This function gives the claim of one post, or `undefined` for a post with no title, no group, no id or no valid time. */
function claimOf(post: Record<string, unknown>): ClaimBody | undefined {
  const title = typeof post["post_title"] === "string" ? cleanName(post["post_title"]) : "";
  const group = typeof post["group_name"] === "string" ? cleanName(post["group_name"]) : "";
  const key = typeof post["misp_uuid"] === "string" ? post["misp_uuid"].trim() : "";
  const time = typeof post["discovered"] === "string" ? readDiscovered(post["discovered"]) : undefined;
  if (title === "" || group === "" || key === "" || time === undefined) return undefined;
  return { key, victim: title, group, time: new Date(time).toISOString() };
}

/** This function reads one answer of RansomLook. A body that is not JSON, or not an array, is not a list of claims. */
export function readRansomLook(body: string): AnswerRead {
  let posts: unknown;
  try {
    posts = JSON.parse(body);
  } catch {
    return { ok: false, reason: "the body is not JSON", malformed: true };
  }
  if (!Array.isArray(posts)) return { ok: false, reason: "the body is not an array of posts", malformed: false };
  const claims: ClaimBody[] = [];
  let invalid = 0;
  let withheld = 0;
  for (const post of posts) {
    if (!isRecord(post)) invalid += 1;
    else if (post["private"] === true) withheld += 1;
    else {
      const claim = claimOf(post);
      if (claim === undefined) invalid += 1;
      else claims.push(claim);
    }
  }
  return { ok: true, claims, invalid, withheld };
}
