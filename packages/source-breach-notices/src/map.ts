/**
 * The map function of a list of data breach notices. The fetch gives one observation for each recent notice. Each
 * notice gives one report.
 *
 * An organization reports its own breach to a regulator: a legal notice, not a claim. Thus the certainty is `likely`.
 * The severity is minor and the response is `monitor`: a notice comes weeks after the breach.
 *
 * The report has no area. The state is the regulator, not the place of the harm, so the state is a parameter. The
 * report has no subject: the lists give no domain, and the core has no system for the names of organizations. A person
 * who names the kind `cyber.data-breach` gets each report.
 *
 * The correlation keys hold the folded name and the dates (`noticeCorrelation`). Thus the notice of one breach to the two
 * states gives one incident.
 */

import { categoryOf, kindLabel, reportId, type MapResult, type Observation, type Report } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";

import { isNoticeBody, NOTICE_LIFE_MS, noticeCorrelation, type NoticeBody } from "./notice.ts";
import { NOTICE_KIND, type NoticeProvider } from "./providers.ts";

/** The form of a count of residents in a headline, for example `16,307`. */
const COUNT_FORMAT = new Intl.NumberFormat("en-US");

/** This function gives the headline of a notice. It names the organization and the state, and the count of residents when the list gives it. */
export function headlineOf(provider: Pick<NoticeProvider, "state">, notice: NoticeBody): string {
  const base = `${notice.organization} reported a data breach to the ${provider.state} attorney general`;
  if (notice.residents === undefined) return base;
  const noun = notice.residents === 1 ? "resident" : "residents";
  return `${base}: ${COUNT_FORMAT.format(notice.residents)} ${provider.state} ${noun} affected`;
}

/** This function makes the map function of one source. The function does not throw. */
export function createNoticeMap(provider: NoticeProvider): (observation: Observation) => MapResult {
  return (observation) => {
    try {
      return mapOrThrow(provider, observation);
    } catch (error) {
      return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
    }
  };
}

/** This function maps one observation, and can throw. The map function catches each error. */
function mapOrThrow(provider: NoticeProvider, observation: Observation): MapResult {
  let fields: unknown;
  try {
    fields = JSON.parse(observation.body);
  } catch {
    return { reports: [], problems: [{ path: "", message: "the body is not JSON", fatal: true }] };
  }
  if (!isRecord(fields) || !isNoticeBody(fields)) {
    return { reports: [], problems: [{ path: "", message: `the observation is not one notice of the ${provider.short}: the format changed`, fatal: true }] };
  }
  return { reports: [reportOf(provider, observation, fields)], problems: [] };
}

/** This function gives the parameters of a notice: the state, the facts that the list gives, and the license. */
function parametersOf(provider: NoticeProvider, notice: NoticeBody): Readonly<Record<string, readonly string[]>> {
  return {
    state: [provider.state],
    ...(notice.residents === undefined ? {} : { residents: [String(notice.residents)] }),
    ...(notice.breach === undefined ? {} : { breach: notice.breach }),
    ...(notice.cause === undefined ? {} : { cause: [notice.cause] }),
    ...(notice.attack === undefined ? {} : { attack: [notice.attack] }),
    ...(notice.industry === undefined ? {} : { industry: [notice.industry] }),
    license: [provider.license],
  };
}

/** This function gives the report of one valid notice. */
function reportOf(provider: NoticeProvider, observation: Observation, notice: NoticeBody): Report {
  const sent = Date.parse(`${notice.reported}T00:00:00Z`);
  return {
    id: reportId({ source: provider.id, key: notice.key, version: observation.id }),
    source: provider.id,
    origin: provider.origin,
    key: notice.key,
    references: [],
    correlation: noticeCorrelation(notice),
    status: "actual",
    op: "alert",
    kind: { code: NOTICE_KIND, label: kindLabel(NOTICE_KIND) },
    categories: [categoryOf(NOTICE_KIND)],
    severity: "minor",
    urgency: "unknown",
    certainty: "likely",
    response: ["monitor"],
    sent,
    received: observation.fetched,
    effective: sent,
    expires: sent + NOTICE_LIFE_MS,
    areas: [],
    about: [],
    sender: provider.short,
    headline: headlineOf(provider, notice),
    web: provider.page,
    observation: observation.id,
    parameters: parametersOf(provider, notice),
  };
}
