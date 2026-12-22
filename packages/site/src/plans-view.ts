/**
 * The panel of the plans of the local page. It tells the steps of each level of each person.
 * It also tells the steps that the channel rules remove from a test or from a report of the system itself.
 *
 * The data function is pure. The draw function makes the elements of the panel from that data.
 */

import { durationText, kindLabel, LEVELS, type EscalationPolicy, type InterestsPerson, type Level, type PersonPlan, type RuledCase } from "@mark1russell7/alerts";
import { h } from "@mark1russell7/site-pages/chrome";
import { countOf } from "@mark1russell7/text/english";
import { LEVEL_WORDS, levelChip, toneChip } from "./draw.ts";
import type { Tone } from "./health-look.ts";
import type { Verdict } from "./health-view.ts";
import type { InterestsRead } from "./interests-read.ts";

/** One step of a plan: its channel, its time, and the sign that a channel rule removes it. */
export interface PlanStep {
  readonly channel: string;
  /** The words of the time from the start, for example "at once" or "after 5 minutes". */
  readonly at: string;
  readonly removed: boolean;
}

/** One policy of a person: its level and its steps. */
export interface PlanLine {
  readonly level: Level;
  /** The words of the subject or of the daily time. An empty text has none. */
  readonly scope: string;
  readonly steps: readonly PlanStep[];
  /** The words of the end of the escalation. */
  readonly end: string;
}

/** The incidents that lose the same steps: one kind and one subject, at one or more levels. */
export interface PlanCase {
  readonly text: string;
  readonly steps: readonly PlanStep[];
  /** The words of the result: the count of the removed steps, or that no message goes out. */
  readonly word: string;
}

/** The data of one person: the chip, a sentence of the counts, the policies and the cases. */
export interface PlanPerson {
  readonly name: string;
  readonly tone: Tone;
  readonly word: string;
  readonly text: string;
  readonly lines: readonly PlanLine[];
  readonly cases: readonly PlanCase[];
}

/** The data of the panel: one sentence for all the people, and one entry for each person. */
export interface PlanPanel {
  readonly verdict: Verdict;
  readonly people: readonly PlanPerson[];
}

/** The sentence of a runtime that gives no plan. */
export const NO_PLAN_TEXT = "This runtime gives no plans. The runtime of the version of this page gives them.";

const SECOND = 1000;

/** This function gives the words of the time of a step. A time that is not in whole minutes is in seconds. */
export function stepTime(at: number): string {
  if (at === 0) return "at once";
  return `after ${at % (60 * SECOND) === 0 ? durationText(at) : countOf(Math.round(at / SECOND), "second")}`;
}

const stepsOf = (policy: EscalationPolicy, dropped: readonly number[] = []): PlanStep[] =>
  policy.steps.map((step, index) => ({ channel: step.channel, at: stepTime(step.at), removed: dropped.includes(index) }));

const subjectText = (about: RuledCase["about"]): string => (about === undefined ? "" : about.id === undefined ? `each ${about.system}` : `${about.system} ${about.id}`);

function planLine(policy: EscalationPolicy): PlanLine {
  const scope = [...(policy.about === undefined ? [] : [`Only for ${subjectText(policy.about)}`]), ...(policy.daily === undefined ? [] : [`Each day at ${policy.daily.time} ${policy.daily.zone}`])].join(". ");
  return { level: policy.level, scope, steps: stepsOf(policy), end: `Ends ${stepTime(policy.exhaustedAfter)}` };
}

/** This function joins the levels of a kind and a subject that lose the same steps of the same plan into one case. */
export function planCases(plan: PersonPlan): PlanCase[] {
  const groups = new Map<string, { readonly entry: RuledCase; readonly steps: PlanStep[]; readonly levels: Level[] }>();
  for (const entry of plan.cases) {
    const policy = plan.policies[entry.policy];
    if (policy === undefined) continue;
    const steps = stepsOf(policy, entry.dropped);
    const key = JSON.stringify([entry.kind, entry.about, steps]);
    const known = groups.get(key);
    if (known === undefined) groups.set(key, { entry, steps, levels: [entry.level] });
    else known.levels.push(entry.level);
  }
  return [...groups.values()].map(({ entry, steps, levels }) => {
    const subject = subjectText(entry.about);
    const names = LEVELS.filter((level) => levels.includes(level)).map((level) => LEVEL_WORDS[level]);
    const left = steps.filter((step) => !step.removed).length;
    return {
      text: `${kindLabel(entry.kind)}${subject === "" ? "" : ` (${subject})`}: ${names.join(", ")}`,
      steps,
      word: left === 0 ? "No message" : `${countOf(steps.length - left, "step")} removed`,
    };
  });
}

/** This function gives the data of one person from the plan of the payload. */
export function planPerson(view: Pick<InterestsPerson, "person" | "label">, plan: PersonPlan): PlanPerson {
  const lines = plan.policies.map(planLine);
  const cases = planCases(plan);
  const none = lines.length === 0;
  return {
    name: view.label ?? view.person,
    tone: none ? "warn" : "good",
    word: none ? "No plan" : "Plan",
    text: none ? "The person has no policy. No alert reaches the person." : `${countOf(lines.length, "policy", "policies")}. The channel rules change ${countOf(cases.length, "case")}.`,
    lines,
    cases,
  };
}

/** This function gives the data of the panel from one read of the interests, because that payload holds the plans. */
export function planPanel(read: InterestsRead): PlanPanel {
  if (!read.ok) return { verdict: read.absent ? { tone: "quiet", text: NO_PLAN_TEXT } : { tone: "warn", text: read.text }, people: [] };
  const people = read.payload.people.flatMap((person) => (person.plan === undefined ? [] : [planPerson(person, person.plan)]));
  if (people.length === 0) return { verdict: { tone: "quiet", text: read.payload.people.length === 0 ? "The configuration has no people." : NO_PLAN_TEXT }, people };
  const empty = people.filter((person) => person.tone === "warn").length;
  if (empty > 0) return { verdict: { tone: "warn", text: `${countOf(empty, "person", "people")} with no policy. No alert reaches them.` }, people };
  return { verdict: { tone: "good", text: `${countOf(people.length, "person", "people")} with a plan.` }, people };
}

function drawSteps(steps: readonly PlanStep[]): HTMLElement {
  const items = steps.map((step) => {
    const text = `${step.channel} ${step.at}`;
    // A screen reader does not always tell a deleted text, thus the word is in the text too.
    return h("li", { class: "plan-step", "data-removed": String(step.removed) }, step.removed ? h("del", {}, text) : text, step.removed ? " removed" : null);
  });
  return h("ol", { class: "plan-steps" }, ...items);
}

function drawPerson(person: PlanPerson): HTMLElement {
  const lines = person.lines.map((line) =>
    h("li", { class: "plan-row" }, levelChip(line.level), line.scope === "" ? null : h("span", { class: "plan-scope" }, line.scope), drawSteps(line.steps), h("span", { class: "plan-end" }, line.end)),
  );
  const cases = person.cases.map((entry) => h("li", { class: "plan-row" }, h("span", { class: "plan-case" }, entry.text), h("span", { class: "plan-end" }, entry.word), drawSteps(entry.steps)));
  return h(
    "li",
    { class: "source-row" },
    h("strong", { class: "source-name" }, person.name),
    h("span", { class: "source-state" }, toneChip(person.tone, person.word)),
    h("span", { class: "source-read" }, person.text),
    h(
      "div",
      { class: "source-more" },
      lines.length === 0 ? null : h("ul", { class: "interest-rows" }, ...lines),
      cases.length === 0 ? null : h("details", { class: "interest-more" }, h("summary", {}, `The ${countOf(cases.length, "case")} that the channel rules change`), h("ul", { class: "interest-rows" }, ...cases)),
    ),
  );
}

/** This function draws the entries of the panel. A panel with no person gives no element. */
export function drawPlans(panel: PlanPanel): HTMLElement[] {
  return panel.people.length === 0 ? [] : [h("ul", { class: "source-list", "aria-label": "The alert plan of each person" }, ...panel.people.map(drawPerson))];
}
