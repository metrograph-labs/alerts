/**
 * The bars of the milestones, from the file of the plan (`docs/ROADMAP.md`). The build writes them into the page as HTML,
 * so the page needs no read and no script for them. The plan is the one source: a changed row changes the bars at the
 * next build.
 */

import { readFileSync } from "node:fs";
import { escapeHtml } from "@mark1russell7/text";
import { countOf } from "@mark1russell7/text/english";
import type { Plugin } from "vite";

/** The state of an item of the plan, in the order of a bar. */
export type PlanState = "done" | "progress" | "blocked" | "later";

/** The states, in the order of a bar. */
export const PLAN_STATES: readonly PlanState[] = ["done", "progress", "blocked", "later"];

/** The words of each state. */
export const PLAN_WORDS: Readonly<Record<PlanState, string>> = { done: "done", progress: "in progress", blocked: "blocked", later: "later" };

/** One milestone: its name, its goal and the count of its items in each state. */
export interface Milestone {
  readonly name: string;
  readonly goal: string;
  readonly counts: Readonly<Record<PlanState, number>>;
}

/** The place of the bars in the page. The build replaces this comment. */
export const MILESTONES_MARK = "<!-- milestones -->";

/** The name and the goal of the last bar: each item of the plan that no milestone names. */
const REST = { name: "After v2", goal: "each other item of the plan" };

const ROW = /^\| [A-Z]+-(\d+) \|/;
const HEAD = /^- \*\*(v\d+): (.+?)\.?\*\*$/;

/**
 * This function gives the state of the words of a status cell. A date or a link can come after the word `done`.
 *
 * @throws Error when the words are not a status of the plan. Thus a new word stops the build, and no bar is wrong.
 */
export function planState(words: string): PlanState {
  if (words === "done in the code" || words === "in progress") return "progress";
  if (words === "done" || words.startsWith("done ")) return "done";
  if (words === "blocked" || words === "later") return words;
  throw new Error(`The plan has a status that the page does not know: "${words}".`);
}

/** This function gives the numbers of a list of items, for example `X-1 to X-3 and X-7`. */
export function itemNumbers(text: string): number[] {
  return [...text.matchAll(/[A-Z]+-(\d+)(?: to [A-Z]+-(\d+))?/g)].flatMap(([, from, to]) => {
    const [low, high] = [Number(from), Number(to ?? from)];
    return Array.from({ length: Math.max(0, high - low + 1) }, (_, index) => low + index);
  });
}

/**
 * This function gives the milestones of the text of the plan. The section "Milestones" gives the name, the goal and the
 * items of each one. The tables give the state of each item. The last milestone has each other item. An item that
 * no table has is not in a count.
 */
export function milestonesOf(plan: string): Milestone[] {
  const states = new Map<number, PlanState>();
  const named: { readonly name: string; readonly goal: string; items: number[] }[] = [];
  for (const line of plan.split(/\r?\n/)) {
    const row = ROW.exec(line);
    if (row !== null) states.set(Number(row[1]), planState((line.split(/(?<!\\)\|/)[3] ?? "").trim()));
    const head = HEAD.exec(line);
    if (head !== null) named.push({ name: head[1]!, goal: head[2]!, items: [] });
    const last = named.at(-1);
    if (last !== undefined && line.startsWith("  - Items: ")) last.items = itemNumbers(line);
  }
  const taken = new Set(named.flatMap((one) => one.items));
  const rest = { ...REST, items: [...states.keys()].filter((item) => !taken.has(item)) };
  return [...named, rest].map(({ name, goal, items }) => {
    const counts: Record<PlanState, number> = { done: 0, progress: 0, blocked: 0, later: 0 };
    for (const item of new Set(items)) {
      const state = states.get(item);
      if (state !== undefined) counts[state] += 1;
    }
    return { name, goal, counts };
  });
}

/** This function gives the words of the counts of a milestone, for example `8 of 10 items are done. 2 blocked.` */
export function milestoneText(milestone: Milestone): string {
  const total = PLAN_STATES.reduce((sum, state) => sum + milestone.counts[state], 0);
  const others = PLAN_STATES.filter((state) => state !== "done" && milestone.counts[state] > 0).map((state) => `${String(milestone.counts[state])} ${PLAN_WORDS[state]}`);
  return `${String(milestone.counts.done)} of ${countOf(total, "item")} ${total === 1 ? "is" : "are"} done.${others.length === 0 ? "" : ` ${others.join(", ")}.`}`;
}

/** This function gives the HTML of the bars. A bar is an SVG with one part for each state. The text below it has the same counts. */
export function milestonesHtml(milestones: readonly Milestone[]): string {
  const bars = milestones.map((milestone) => {
    const total = Math.max(1, PLAN_STATES.reduce((sum, state) => sum + milestone.counts[state], 0));
    let x = 0;
    const parts = PLAN_STATES.flatMap((state) => {
      const width = (100 * milestone.counts[state]) / total;
      const part = `<rect class="plan-${state}" x="${x.toFixed(2)}" y="0" width="${width.toFixed(2)}" height="4"></rect>`;
      x += width;
      return width === 0 ? [] : [part];
    });
    return `<li><h3>${escapeHtml(milestone.name)}: ${escapeHtml(milestone.goal)}</h3><svg class="plan-bar" viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true">${parts.join("")}</svg><p>${escapeHtml(milestoneText(milestone))}</p></li>`;
  });
  return `<ul class="plan">${bars.join("")}</ul>`;
}

/** This function makes the plugin of the build. It writes the bars of the plan at `MILESTONES_MARK` of a page. */
export function milestonesFile(plan: URL): Plugin {
  return {
    name: "alerts-milestones",
    transformIndexHtml: (html) => (html.includes(MILESTONES_MARK) ? html.replace(MILESTONES_MARK, () => milestonesHtml(milestonesOf(readFileSync(plan, "utf8")))) : html),
  };
}
