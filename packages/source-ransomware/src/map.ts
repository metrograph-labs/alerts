/**
 * The map function of a source of ransomware claims. The fetch gives one observation for each recent claim. Each claim
 * gives one report.
 *
 * A claim is the word of a criminal group, not a fact. Thus the certainty is `unknown`, and the headline says who claims
 * the attack. The severity is minor and the response is `monitor`: no work of the core names the kind.
 *
 * The key of a report is the id of the claim in its source. The correlation key holds the folded group and the folded
 * name of the victim. Thus the claim of one victim from the two sources gives one incident. A victim with a domain name gets
 * the subject `domain`. A person who names that domain gets the report. A victim with a plain name has no subject: the
 * core has no system for the names of organizations.
 */

import { categoryOf, kindLabel, reportId, type MapResult, type Observation, type Report, type Subject, type SubjectSystem } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";

import { CLAIM_LIFE_MS, claimCorrelation, domainOf, isClaimBody, type ClaimBody } from "./claim.ts";
import { CLAIM_KIND, CLAIM_ORIGIN, type RansomProvider } from "./providers.ts";

/** The system of the subject of a victim with a domain name. */
export const DOMAIN_SYSTEM: SubjectSystem = "domain";

/** This function gives the headline of a claim. It names the group that claims the attack. */
export function headlineOf(claim: ClaimBody): string {
  const country = claim.country === undefined ? "" : ` (${claim.country})`;
  return `Claimed by ${claim.group}: a ransomware attack on ${claim.victim}${country}`;
}

/** This function gives the subjects of a claim: the domain of the victim, from its website or from its name. */
export function subjectsOf(claim: ClaimBody): readonly Subject[] {
  const domain = claim.website ?? domainOf(claim.victim);
  return domain === undefined ? [] : [{ system: DOMAIN_SYSTEM, id: domain, label: claim.victim }];
}

/** This function makes the map function of one source. The function does not throw. */
export function createRansomMap(provider: RansomProvider): (observation: Observation) => MapResult {
  return (observation) => {
    try {
      return mapOrThrow(provider, observation);
    } catch (error) {
      return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
    }
  };
}

/** This function maps one observation, and can throw. The map function catches each error. */
function mapOrThrow(provider: RansomProvider, observation: Observation): MapResult {
  let fields: unknown;
  try {
    fields = JSON.parse(observation.body);
  } catch {
    return { reports: [], problems: [{ path: "", message: "the body is not JSON", fatal: true }] };
  }
  if (!isRecord(fields) || !isClaimBody(fields)) {
    return { reports: [], problems: [{ path: "", message: `the observation is not one claim of ${provider.short}: the format changed`, fatal: true }] };
  }
  return { reports: [reportOf(provider, observation, fields)], problems: [] };
}

/** This function gives the report of one valid claim. */
function reportOf(provider: RansomProvider, observation: Observation, claim: ClaimBody): Report {
  const sent = Date.parse(claim.time);
  const correlation = claimCorrelation(claim.group, claim.victim);
  const web = claim.link ?? provider.groupPage?.(claim.group);
  return {
    id: reportId({ source: provider.id, key: claim.key, version: observation.id }),
    source: provider.id,
    origin: CLAIM_ORIGIN,
    key: claim.key,
    references: [],
    correlation: correlation === undefined ? [] : [correlation],
    status: "actual",
    op: "alert",
    kind: { code: CLAIM_KIND, label: kindLabel(CLAIM_KIND) },
    categories: [categoryOf(CLAIM_KIND)],
    severity: "minor",
    urgency: "unknown",
    certainty: "unknown",
    response: ["monitor"],
    sent,
    received: observation.fetched,
    effective: sent,
    expires: sent + CLAIM_LIFE_MS,
    areas: [],
    about: subjectsOf(claim),
    sender: provider.short,
    headline: headlineOf(claim),
    ...(web === undefined ? {} : { web }),
    observation: observation.id,
    parameters: {
      group: [claim.group],
      ...(claim.country === undefined ? {} : { country: [claim.country] }),
      license: [`${provider.license}, ${provider.short}`],
    },
  };
}
