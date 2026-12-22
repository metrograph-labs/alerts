import { INTERESTS_FORMAT, personPlan, type ChannelId, type EscalationPolicy, type InterestsPerson, type PersonId } from "@mark1russell7/alerts";
import { describe, expect, it } from "vitest";
import type { InterestsRead } from "./interests-read.ts";
import { NO_PLAN_TEXT, planPanel, stepTime } from "./plans-view.ts";

// Made-up people and channels.
const push = "push" as ChannelId;
const sms = "sms" as ChannelId;
const MINUTE = 60_000;
const LIFE_SAFETY: EscalationPolicy = { level: "life-safety", steps: [{ channel: push, at: 0 }, { channel: sms, at: 5 * MINUTE }], exhaustedAfter: 30 * MINUTE };
const URGENT: EscalationPolicy = { ...LIFE_SAFETY, level: "urgent" };
const DIGEST: EscalationPolicy = { level: "digest", daily: { zone: "America/Chicago", time: "08:00" }, about: { system: "alerts.drill" }, steps: [{ channel: push, at: 0 }], exhaustedAfter: 60 * MINUTE };
const about = { system: "alerts.drill", id: "push-weekly" };
const PLAN = personPlan({
  policies: [LIFE_SAFETY, URGENT, DIGEST],
  channelRules: [
    { kinds: ["system.drill.run"], about, keep: "only", channels: [push] },
    { kinds: ["system.drill.failed"], about, keep: "except", channels: [push] },
  ],
});
const person = (id: string, fields: Partial<InterestsPerson> = {}): InterestsPerson => ({ person: id as PersonId, routing: "places", rows: [], mutes: [], labels: {}, ...fields });
const readOf = (...people: InterestsPerson[]): InterestsRead => ({ ok: true, payload: { format: INTERESTS_FORMAT, people } });

describe("the panel of the plans", () => {
  it("gives the steps of each level, with the words of the times", () => {
    expect([0, 30_000, 1000, 5 * MINUTE, 60 * MINUTE].map(stepTime)).toEqual(["at once", "after 30 seconds", "after 1 second", "after 5 minutes", "after 1 hour"]);
    const { verdict, people } = planPanel(readOf(person("ana", { label: "Ana", plan: PLAN })));
    expect(verdict).toEqual({ tone: "good", text: "1 person with a plan." });
    expect(people[0]).toMatchObject({ name: "Ana", tone: "good", text: "3 policies. The channel rules change 3 cases." });
    expect(people[0]?.lines[0]).toEqual({
      level: "life-safety",
      scope: "",
      steps: [{ channel: "push", at: "at once", removed: false }, { channel: "sms", at: "after 5 minutes", removed: false }],
      end: "Ends after 30 minutes",
    });
    expect(people[0]?.lines[2]?.scope).toBe("Only for each alerts.drill. Each day at 08:00 America/Chicago");
  });

  it("joins the levels that lose the same steps, and tells a case with no message", () => {
    const cases = planPanel(readOf(person("ana", { plan: PLAN }))).people[0]?.cases ?? [];
    expect(cases.map(({ text, word, steps }) => [text, word, steps.map((step) => step.removed)])).toEqual([
      ["Drill (alerts.drill push-weekly): Urgent, Life-safety", "1 step removed", [false, true]],
      ["Failed drill (alerts.drill push-weekly): Digest", "No message", [true]],
      ["Failed drill (alerts.drill push-weekly): Urgent, Life-safety", "1 step removed", [true, false]],
    ]);
  });

  it("warns of a person with no policy, and tells a runtime that gives no plan", () => {
    const empty = planPanel(readOf(person("ana", { plan: PLAN }), person("ben", { plan: { policies: [], cases: [] } })));
    expect(empty.verdict).toEqual({ tone: "warn", text: "1 person with no policy. No alert reaches them." });
    expect(empty.people[1]).toMatchObject({ tone: "warn", word: "No plan" });
    expect(planPanel(readOf(person("ana")))).toEqual({ verdict: { tone: "quiet", text: NO_PLAN_TEXT }, people: [] });
    expect(planPanel(readOf()).verdict.text).toBe("The configuration has no people.");
    expect(planPanel({ ok: false, absent: true }).verdict).toEqual({ tone: "quiet", text: NO_PLAN_TEXT });
    expect(planPanel({ ok: false, absent: false, text: "No answer." }).verdict).toEqual({ tone: "warn", text: "No answer." });
  });
});
