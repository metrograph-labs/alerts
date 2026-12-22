// The plan of a person as data: the escalation policies, and the steps that the channel rules remove. The payload of the
// route `GET /interests` holds it, thus the local page shows it.

import { LEVELS, type EscalationPolicy, type Level, type SubjectWatch } from "./contracts.ts";
import { policyFor, ruleSteps, type Recipient } from "./delivery.ts";

/**
 * The incidents whose policy the channel rules change: one kind, one subject and one level. A rule does not change the
 * steps of a real warning (`RULED_STATUSES`). Thus each case is a report of the system or a test.
 */
export interface RuledCase {
  /** The kind of the incidents: a prefix of the taxonomy, for example `system.drill.run`. */
  readonly kind: string;
  /** The subject of the incidents. Without it, the rule applies to each incident of the kind. */
  readonly about?: SubjectWatch;
  readonly level: Level;
  /** The index of the policy in `PersonPlan.policies`. */
  readonly policy: number;
  /** The indexes of the steps of the policy that the rules remove. Each case has one or more. */
  readonly dropped: readonly number[];
}

/** The plan of one person: each policy with its steps, and each case that loses steps. It holds no address. */
export interface PersonPlan {
  readonly policies: readonly EscalationPolicy[];
  readonly cases: readonly RuledCase[];
}

/**
 * This function gives the plan of a person. Each rule and each of its kinds gives one probe incident for each level. The
 * functions `policyFor` and `ruleSteps` decide, as they do for a real incident. Thus the plan also has the steps that two
 * rules remove together. A case that loses no step is not in the plan.
 */
export function personPlan(recipient: Pick<Recipient, "policies" | "channelRules">): PersonPlan {
  const { policies, channelRules = [] } = recipient;
  const seen = new Set<string>();
  const cases = channelRules.flatMap(({ kinds, about }) =>
    kinds.flatMap((kind) =>
      LEVELS.flatMap((level): RuledCase[] => {
        const key = JSON.stringify([kind, about?.system, about?.id, level]);
        if (seen.has(key)) return [];
        seen.add(key);
        // A rule with no id applies to each subject of its system. The probe then has an id that no other rule names.
        const probe = { status: "system", kind: { code: kind, label: kind }, about: about === undefined ? [] : [{ system: about.system, id: about.id ?? "*" }] } as const;
        const policy = policyFor(policies, level, probe);
        if (policy === undefined) return [];
        const { dropped } = ruleSteps(policy, channelRules, probe);
        return dropped.length === 0 ? [] : [{ kind, ...(about === undefined ? {} : { about }), level, policy: policies.indexOf(policy), dropped }];
      }),
    ),
  );
  return { policies, cases };
}
