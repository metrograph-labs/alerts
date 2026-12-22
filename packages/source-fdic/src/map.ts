/**
 * The map function of the failed banks of the FDIC. The fetch gives one observation for each recent failure, and each
 * observation gives one report. The key of the report is the certificate number and the closing day.
 *
 * The subject of the report is the bank by its certificate number. Thus a person who names the bank as a holding gets its failure.
 * The report has no area: a bank has customers in many places, and its head office tells nothing about them.
 */

import { categoryOf, HOLDING_SYSTEMS, kindLabel, reportId, type MapResult, type Observation, type Report, type SourceId } from "@mark1russell7/alerts";
import { isRecord } from "@mark1russell7/optional/read";
import { errorMessage } from "@mark1russell7/text";

import { dayStart, readFailure, type BankFailure } from "./failure.ts";

/** The id of the source. */
export const SOURCE_ID = "fdic-failures" as SourceId;

/** The origin of the reports: the FDIC. */
export const FDIC_ORIGIN = "fdic";

/** The kind of each report. */
export const FAILURE_KIND = "market.bank.failure";

/** The system of the subject of each report: the certificate numbers of the FDIC. */
export const CERT_SYSTEM: string = HOLDING_SYSTEMS.banks;

/** The page of the failed banks. The web link of each report goes to it. */
export const FAILURES_PAGE = "https://www.fdic.gov/bank-failures/failed-bank-list";

/** The life of a report: 30 days from the closing day. */
export const FAILURE_LIFE_MS: number = 30 * 24 * 3_600_000;

/** The form of an amount in thousands of US dollars. */
const AMOUNT = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });

/** This function maps one observation. It does not throw. A body that it does not understand gives a fatal problem. */
export function mapObservation(observation: Observation): MapResult {
  try {
    const body: unknown = JSON.parse(observation.body);
    const failure = isRecord(body) ? readFailure(body) : { bad: "" };
    if ("bad" in failure) return { reports: [], problems: [{ path: failure.bad, message: "the observation is not one failure of BankFind: the format changed", fatal: true }] };
    return { reports: [reportOf(observation, failure)], problems: [] };
  } catch (error) {
    return { reports: [], problems: [{ path: "", message: `the map function failed: ${errorMessage(error)}`, fatal: true }] };
  }
}

/** This function gives the headline of a failure. It names the acquirer, or tells that the list names none. */
export function headlineOf(failure: BankFailure): string {
  const place = [failure.city, failure.state].filter((part) => part !== undefined).join(", ");
  const bank = place === "" ? failure.name : `${failure.name} (${place})`;
  return failure.acquirer === undefined ? `${bank} failed, and the FDIC names no acquiring bank` : `${bank} failed, and ${failure.acquirer} takes its deposits`;
}

/**
 * This function gives the report of one failure. A failure with no acquirer is severe. The depositors wait for a payment of
 * the FDIC, and they can lose an amount above the insurance limit. With an acquirer the accounts go on, so it is moderate.
 */
function reportOf(observation: Observation, failure: BankFailure): Report {
  const key = `${failure.cert}/${failure.closed}`;
  const sent = dayStart(failure.closed);
  const texts = {
    city: failure.city,
    state: failure.state,
    acquirer: failure.acquirer,
    transaction: failure.transaction,
    assets: failure.assets === undefined ? undefined : AMOUNT.format(failure.assets * 1000),
    deposits: failure.deposits === undefined ? undefined : AMOUNT.format(failure.deposits * 1000),
  };
  return {
    id: reportId({ source: SOURCE_ID, key, version: observation.id }),
    source: SOURCE_ID,
    origin: FDIC_ORIGIN,
    key,
    references: [],
    correlation: [],
    status: "actual",
    op: "alert",
    kind: { code: FAILURE_KIND, label: kindLabel(FAILURE_KIND) },
    categories: [categoryOf(FAILURE_KIND)],
    severity: failure.acquirer === undefined ? "severe" : "moderate",
    urgency: "expected",
    certainty: "observed",
    response: ["monitor"],
    sent,
    received: observation.fetched,
    effective: sent,
    expires: sent + FAILURE_LIFE_MS,
    areas: [],
    about: [{ system: CERT_SYSTEM, id: failure.cert, label: failure.name }],
    sender: "FDIC",
    headline: headlineOf(failure),
    web: FAILURES_PAGE,
    observation: observation.id,
    parameters: Object.fromEntries(Object.entries(texts).flatMap(([name, text]) => (text === undefined ? [] : [[name, [text]]]))),
  };
}
