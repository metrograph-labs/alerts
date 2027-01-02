/**
 * The time of the demo. The scrubber of the page sets a time between the first step and the last step. This module
 * gives the picture of that time.
 *
 * A picture changes at each step. It also changes between two steps, when a message expires or when the health of a
 * source changes. Each such time is a moment with its own frame, from the same replay as the steps. The functions are
 * pure, and the time has the precision of one minute, as the clock of the page has.
 */

import type { Instant, PersonWatch, WatchedPlace } from "@mark1russell7/alerts";
import { changeIndex, type TimeSpan } from "@mark1russell7/visuals";
import type { Step } from "./demo.ts";
import { clock, stepLabel } from "./explain.ts";
import { replay, type Frame, type SourceWorld } from "./replay.ts";

/** The length of a minute, in milliseconds. */
export const MINUTE_MS = 60_000;

/** A time at which the picture of the demo changes, with the frames up to that time. */
export interface Moment {
  readonly at: Instant;
  /** The index of the last step at this time or before it. */
  readonly step: number;
  /** This value is true for a change between two steps. No message arrives at such a time. */
  readonly quiet: boolean;
  /** The frames of the steps up to this time. For a quiet moment, its own frame is the last one. */
  readonly frames: readonly Frame[];
  /** The frame of this moment: the last one of `frames`. */
  readonly frame: Frame;
}

/** This function gives the minute of a time. A slider gives a part of its range, so a time can be a fraction of a second before its minute. */
export function minuteOf(at: number): Instant {
  return Math.floor(Math.round(at / 1000) / 60) * MINUTE_MS;
}

/** This function gives the text of what a frame shows: the incidents, the levels, the health and the coverage. Two frames with one text have one picture. */
export function lookOf(frame: Frame): string {
  const { sources } = frame;
  return JSON.stringify([
    [...frame.incidents, ...sources.incidents].map((incident) => [incident.kind.code, incident.live, incident.reports.length]),
    [...frame.assessments, ...sources.assessments].map((assessment) => [assessment.person, assessment.level]),
    sources.health.map((entry) => [entry.source, entry.state]),
    sources.coverage.map((entry) => [entry.place, entry.kind, entry.independent, entry.short]),
  ]);
}

/** This function gives the frame of a time with no new message: the steps up to that time, and then a step with no message. */
export function quietFrame(at: Instant, steps: readonly Step[], people: readonly PersonWatch[], places: readonly WatchedPlace[], world: SourceWorld): Frame {
  const past = steps.filter((step) => step.at < at);
  const title = past.at(-1)?.title ?? "";
  return replay([...past, { at, title, story: "" }], people, places, world).at(-1)!;
}

/**
 * This function gives the moments of the demo, from the oldest. `frames` are the frames of the steps.
 *
 * The times to examine between the steps are the end of each message and each change of the health. The function makes
 * one frame for each of them, and it keeps the frames with a new picture.
 */
export function demoMoments(frames: readonly Frame[], people: readonly PersonWatch[], places: readonly WatchedPlace[], world: SourceWorld): Moment[] {
  const steps = frames.map((frame) => frame.step);
  const first = steps[0]?.at ?? 0;
  const last = steps.at(-1)?.at ?? 0;
  const ends = frames.at(-1)?.state.reports.flatMap((report) => report.expires ?? []) ?? [];
  const turns = frames.flatMap((frame) => frame.sources.transitions.flatMap((change) => change.at ?? []));
  const taken = new Set(steps.map((step) => step.at));
  const minutes = new Set([...ends, ...turns].map((at) => Math.ceil(at / MINUTE_MS) * MINUTE_MS));
  const quiet = [...minutes].filter((at) => at > first && at < last && !taken.has(at));
  const moments: Moment[] = [];
  for (const at of [...taken, ...quiet].sort((a, b) => a - b)) {
    const step = changeIndex([...taken], at) - 1;
    if (taken.has(at)) {
      moments.push({ at, step, quiet: false, frames: frames.slice(0, step + 1), frame: frames[step]! });
      continue;
    }
    const frame = quietFrame(at, steps, people, places, world);
    if (lookOf(frame) !== lookOf(moments.at(-1)!.frame)) moments.push({ at, step, quiet: true, frames: [...frames.slice(0, step + 1), frame], frame });
  }
  return moments;
}

/** This function gives the range of the scrubber: from the first moment to the last moment. */
export function momentSpan(moments: readonly Moment[]): TimeSpan {
  return { from: moments[0]?.at ?? 0, to: moments.at(-1)?.at ?? 0 };
}

/** This function gives the moment that the page shows at a time: the last one at that time or before it. */
export function momentAt(moments: readonly Moment[], at: number): Moment {
  const times = moments.map((moment) => moment.at);
  return moments[Math.max(0, changeIndex(times, minuteOf(at)) - 1)]!;
}

/** This function tells if a time is the time of the step of its moment. At each other time the page shows a time after the step. */
export function atStep(moment: Moment, at: number): boolean {
  return !moment.quiet && minuteOf(at) === moment.at;
}

/** This function writes the title and the story of a time. Between two steps, the title names the last step. */
export function momentWords(moment: Moment, at: number, count: number): { readonly title: string; readonly story: string } {
  const { step } = moment.frames[moment.step]!;
  const label = stepLabel(moment.step, count);
  if (atStep(moment, at)) return { title: `${label}: ${step.title}`, story: step.story };
  const title = `After ${label.toLowerCase()}: ${step.title}`;
  if (!moment.quiet) return { title, story: step.story };
  const turned = moment.frame.sources.transitions.length > 0;
  return { title, story: `No message arrives at ${clock(moment.at)}. ${turned ? "The health of a source changes." : "A message expires, so its incident ends."}` };
}
