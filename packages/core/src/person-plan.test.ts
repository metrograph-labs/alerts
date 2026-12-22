import { describe, expect, it } from "vitest";
import { channelDownRules } from "./config.ts";
import { LEVELS, type ChannelId, type EscalationPolicy } from "./contracts.ts";
import type { ChannelRule } from "./delivery.ts";
import { personPlan } from "./person-plan.ts";
import { personPlanSchema } from "./schemas.ts";
import { DRILL_SUBJECT } from "./system-reports.ts";

// Made-up channels of one person.
const push = "push" as ChannelId;
const sms = "sms" as ChannelId;
const MINUTE = 60_000;
const about = { system: DRILL_SUBJECT, id: "push-weekly" };
const LIFE_SAFETY: EscalationPolicy = { level: "life-safety", steps: [{ channel: push, at: 0 }, { channel: sms, at: 5 * MINUTE }], exhaustedAfter: 30 * MINUTE };
const NOTICE: EscalationPolicy = { level: "notice", steps: [{ channel: push, at: 0 }], exhaustedAfter: 60 * MINUTE };
const onlyPush: ChannelRule = { kinds: ["system.drill.run"], about, keep: "only", channels: [push] };
const exceptPush: ChannelRule = { kinds: ["system.drill.failed"], about, keep: "except", channels: [push] };

describe("the plan of a person", () => {
  it("gives each policy, and each case with the steps that the rules remove", () => {
    const plan = personPlan({ policies: [LIFE_SAFETY, NOTICE], channelRules: [onlyPush, exceptPush] });
    expect(plan.policies).toEqual([LIFE_SAFETY, NOTICE]);
    // The run of the level notice loses no step, thus it is not a case.
    expect(plan.cases).toEqual([
      { kind: "system.drill.run", about, level: "life-safety", policy: 0, dropped: [1] },
      { kind: "system.drill.failed", about, level: "notice", policy: 1, dropped: [0] },
      { kind: "system.drill.failed", about, level: "life-safety", policy: 0, dropped: [0] },
    ]);
    expect(personPlanSchema.safeParse(plan).success).toBe(true);
  });

  it("gives the steps that two rules of one kind remove together, one time", () => {
    const rest: ChannelRule = { ...onlyPush, keep: "except" };
    expect(personPlan({ policies: [LIFE_SAFETY], channelRules: [onlyPush, rest] }).cases).toEqual([{ kind: "system.drill.run", about, level: "life-safety", policy: 0, dropped: [0, 1] }]);
  });

  it("uses the policy of the subject of the rule before the policy of the level", () => {
    const own: EscalationPolicy = { ...LIFE_SAFETY, about: { system: DRILL_SUBJECT }, steps: [{ channel: sms, at: 0 }, { channel: push, at: MINUTE }] };
    expect(personPlan({ policies: [LIFE_SAFETY, own], channelRules: [onlyPush] }).cases).toEqual([{ kind: "system.drill.run", about, level: "life-safety", policy: 1, dropped: [0] }]);
  });

  it("gives the case of a rule with no subject and of a rule for a whole system", () => {
    const anyDrill: ChannelRule = { ...onlyPush, about: { system: DRILL_SUBJECT } };
    const { about: _, ...noSubject } = onlyPush;
    expect(personPlan({ policies: [LIFE_SAFETY], channelRules: [anyDrill] }).cases).toEqual([{ kind: "system.drill.run", about: { system: DRILL_SUBJECT }, level: "life-safety", policy: 0, dropped: [1] }]);
    expect(personPlan({ policies: [LIFE_SAFETY], channelRules: [noSubject] }).cases).toEqual([{ kind: "system.drill.run", level: "life-safety", policy: 0, dropped: [1] }]);
  });

  it("gives the report of each down channel on the other channels, and no case with no rule", () => {
    const plan = personPlan({ policies: LEVELS.map((level) => ({ ...LIFE_SAFETY, level })), channelRules: channelDownRules([push, sms]) });
    expect(plan.cases).toHaveLength(2 * LEVELS.length);
    expect(plan.cases.filter((entry) => entry.about?.id === push).every((entry) => entry.dropped.join() === "0")).toBe(true);
    expect(plan.cases.filter((entry) => entry.about?.id === sms).every((entry) => entry.dropped.join() === "1")).toBe(true);
    expect(personPlan({ policies: [NOTICE] })).toEqual({ policies: [NOTICE], cases: [] });
  });
});
