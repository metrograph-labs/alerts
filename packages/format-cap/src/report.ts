/**
 * The map of one CAP message to reports in the one format of the system. This module is the one home of the map.
 * The alerting authorities send event codes of the OASIS list or the awareness types of MeteoAlarm. The names that only one
 * authority uses, for example its region codes, come from its profile (`CapProfile`).
 *
 * The map gives one report for each info block in the chosen language. A tsunami center puts a warning, an advisory
 * and a watch in three blocks of one message, each with its own areas. The reports of one message have the key of
 * the message, so a later reference to the message ends each of them. The merge puts them in one incident, with one
 * line for each block. When the language has two or more blocks, the path of each block is the part of its id.
 *
 * Three rules keep an alert safe when its message lacks a fact:
 * - An area with no readable form gives the region of the source, so the alert still arrives (`elementAreas`, `sourceRegion`).
 * - The identifier of a message is unique only for its sender. Each report has the mark of its sender, and the marks of the
 *   senders of its references when they differ. Thus a cancel of one sender does not end an alert of a second sender.
 * - An alert with no expiry time ends at the end of its event, or after the longest time of its kind (`defaultEnd`).
 */

import {
  CAP_REFERENCE_SENDERS_PARAMETER,
  CAP_SENDER_PARAMETER,
  capMessageKey,
  capSenderMark,
  categoryOf,
  elementAreas,
  guardMap,
  hasKind,
  Problems,
  reportId,
  SOURCE_REGION_SYSTEM,
  sourceRegion,
  type Area,
  type Category,
  type CorrelationKey,
  type Instant,
  type Kind,
  type MapResult,
  type MapShape,
  type Observation,
  type Operation,
  type ProblemSink,
  type ReadCode,
  type Report,
  type ResponseType,
  type SourceId,
  type Status,
} from "@mark1russell7/alerts";
import { present } from "@mark1russell7/optional/read";
import { DEFAULT_END_PARAMETER, defaultEnd, resolveKind, vtecKeys, type ResolvedKind } from "@mark1russell7/alerts-format-nws";

import { capCircle, capPolygon } from "./geometry.ts";
import { chooseInfo, DEFAULT_LANGUAGES, primaryOf } from "./info.ts";
import { codedKind, termKind, type CodedKind } from "./kinds.ts";
import type { CapEventFacts, CapProfile } from "./profile.ts";
import { quoted } from "./quote.ts";
import { isAbsence, readCap, type CapAlert, type CapInfo, type CapPair } from "./read.ts";
import { CAP_CATEGORIES, CAP_NOT_ALERTS, CAP_OPERATIONS, CAP_RESPONSES, CAP_SEVERITY, CAP_STATUS, CAP_URGENCY, capCertainty, capTime, capValue, isCapValue } from "./values.ts";

/** The options of the map of one CAP message. */
export interface CapReportOptions {
  /** The source of the reports. */
  readonly source: SourceId;
  /** The authority of the message, for example the NWS. The source finds it from the sender. */
  readonly origin: string;
  /**
   * The rule of the areas. With `true`, the shapes of an area element decide for it, and each area has the path of
   * its element as its key. With `false`, the area of an element is the union of its parts, as CAP tells.
   */
  readonly keyed: boolean;
  /**
   * The languages in the order of choice. The reports have the info blocks of the first language that the message has. The
   * default is `DEFAULT_LANGUAGES`.
   */
  readonly languages?: readonly string[];
  /**
   * The names of the codes and the parameters of the authority, for example `NWS_PROFILE`. With no profile, the map reads
   * only the facts of CAP, and each region code keeps the name of its value as its system.
   */
  readonly profile?: CapProfile;
  /**
   * The region of the source as ISO 3166 codes, for example its coverage. An alert with an area that has no readable form
   * goes to each place of this region.
   */
  readonly region: readonly string[];
}

/** The parameters that this map writes. A parameter of the message with one of these names does not enter the report. */
const OWN_PARAMETERS: ReadonlySet<string> = new Set([CAP_SENDER_PARAMETER, CAP_REFERENCE_SENDERS_PARAMETER, DEFAULT_END_PARAMETER]);

/** The fields of a message that each of its reports has. */
interface Message {
  readonly key: string;
  readonly sent: Instant;
  readonly status: Status;
  readonly op: Operation;
  readonly references: readonly string[];
  /** The mark of the sender, or `undefined` for a message with an empty sender. */
  readonly sender: string | undefined;
  /** The marks of the senders of the references, in their order. It is absent when each reference has the sender of the message. */
  readonly referenceSenders?: readonly string[];
}

/** One message that a message references: its identifier and the mark of its sender. */
interface Reference {
  readonly key: string;
  readonly sender: string;
}

/**
 * This function gives each message that a message references, one time and in order. A message is its identifier and its
 * sender, so two senders with one identifier give two references. A reference with no sender has the sender of the message.
 * The message itself is not one of its references.
 */
function referencesOf(alert: CapAlert, key: string, own: string | undefined): Reference[] {
  const found = new Map<string, Reference>();
  for (const reference of alert.references) {
    const identifier = reference.identifier.trim();
    const sender = capSenderMark(reference.sender) ?? own ?? "";
    if (identifier === "" || (identifier === key && sender === (own ?? ""))) continue;
    found.set(JSON.stringify([sender, identifier]), { key: identifier, sender });
  }
  return [...found.values()];
}

/** This function gives the sent times of the messages that a message references. A bad time is a lossy problem. */
function namedTimes(alert: CapAlert, { key, sender }: Message, problems: ProblemSink): Instant[] {
  return alert.references.flatMap((reference) => {
    const own = reference.identifier.trim() === key && (capSenderMark(reference.sender) ?? sender) === sender;
    const sent = own ? undefined : capTime(reference.sent.trim(), "references", problems);
    return sent === undefined ? [] : [sent];
  });
}

/** This function gives the path of an info block in the message. */
const pathOfInfo = (info: CapInfo): string => `info[${String(info.index)}]`;

/**
 * This function reads the areas of one info block: the polygons, the circles and the geocodes.
 *
 * With keyed areas, the key of each area is the path of its CAP `area` element in the document, for example `info[0].area[1]`.
 * Then the shapes of an element decide for it. The NWS writes the warned area as the polygon, and the codes name each
 * region that the polygon touches. Another sender can mean the union of the parts, so its areas get no key. A circle with the radius
 * 0 holds no place. When its element has a readable code, such a circle does not decide: the map leaves it out with a note.
 *
 * The profile of the authority reads each code. A value can have two or more codes with blanks between them. A code of a system
 * that the profile does not know stays in the report. Its system is the name of its value in small letters. A place with
 * that code gets the alert, and a lossy problem tells of the name.
 *
 * With an element that has no readable form (`elementAreas`), or with no element at all, the report also has the region. The
 * readable areas stay. A cancel does not get the region, because it warns nobody.
 */
function areasOf(info: CapInfo, { keyed, region, profile }: CapReportOptions, op: Operation, phenomena: readonly string[], problems: ProblemSink): Area[] {
  const areas: Area[] = [];
  const once = new Set<string>();
  const lost: string[] = info.areas.length === 0 ? [`${pathOfInfo(info)}.area`] : [];
  for (const area of info.areas) {
    const path = `${pathOfInfo(info)}.area[${String(area.index)}]`;
    for (const name of ["altitude", "ceiling"] as const) {
      if (area[name] !== undefined) problems.add(`${path}.${name}`, `the report does not hold the ${name}, so the area has each height`, "note");
    }
    const read: (MapShape | undefined)[] = [
      ...area.polygons.map((text, one) => capPolygon(text, `${path}.polygon[${String(one)}]`, problems)),
      ...area.circles.map((text, one) => capCircle(text, `${path}.circle[${String(one)}]`, problems)),
    ];
    const codes: ReadCode[] = [];
    const others: Area[] = [];
    for (const geocode of area.geocodes) {
      const name = geocode.valueName.trim().toLowerCase();
      const system = profile?.geocodes.find((one) => one.name.toLowerCase() === name);
      if (system === undefined) {
        problems.add(`${path}.geocode`, `the map function does not know the geocode ${quoted(geocode.valueName)}`);
        const code = geocode.value.trim();
        // A message does not write the region of its source: that system is a mark of the map.
        if (name !== "" && name !== SOURCE_REGION_SYSTEM && code !== "") others.push({ type: "code", system: name, code, ...(keyed ? { block: path } : {}) });
        continue;
      }
      for (const code of geocode.value.split(/\s+/).filter((one) => one !== "")) {
        const one = system.read(code, phenomena);
        if (!one.readable) problems.add(`${path}.geocode`, `the value ${quoted(code)} is not a ${system.name} code`);
        codes.push(one);
      }
    }
    const coded = keyed && codes.some((code) => code.readable);
    const shapes = read.filter((shape) => !(coded && shape?.type === "circle" && shape.radiusKm === 0));
    if (shapes.length < read.length) problems.add(`${path}.circle`, "a circle with the radius 0 holds no place: the codes of the area decide", "note");
    const element = elementAreas({ shapes, codes, block: keyed ? path : undefined });
    if (!element.readable) lost.push(path);
    for (const one of [...element.areas, ...others]) {
      // Two area elements can name one region. The report has it one time in each element, or one time with no key.
      if (one.type === "code") {
        const id = JSON.stringify([one.block ?? null, one.system, one.code]);
        if (once.has(id)) continue;
        once.add(id);
      }
      areas.push(one);
    }
  }
  if (op === "cancel" || lost.length === 0) return areas;
  for (const path of lost) problems.add(path, "the area has no readable form: the alert goes to each place in the region of its source");
  return [...areas, ...sourceRegion(region)];
}

/**
 * This function gives the name and value pairs that the report does not hold in a field of its own.
 * These are the parameters, the event codes, some elements of the message and the marks of the senders.
 *
 * A parameter can have the name of an element, for example `note`. Then the list has the value of the element first and each different
 * value of the parameter after it. A parameter with a name of `OWN_PARAMETERS` stays out with a note.
 */
function parametersOf(alert: CapAlert, info: CapInfo | undefined, { sender, referenceSenders }: Message, problems: ProblemSink): Record<string, string[]> {
  // The sender chooses the names, so the lists are in a map: a name such as `constructor` is only a name there.
  const result = new Map<string, string[]>();
  const push = ({ valueName, value }: CapPair, prefix = ""): void => {
    const name = `${prefix}${valueName}`;
    result.set(name, [...(result.get(name) ?? []), value]);
  };
  /** This function puts the values of an element of the message before the values of a parameter with its name. */
  const lead = (name: string, values: readonly string[]): void => {
    if (values.length > 0) result.set(name, [...values, ...(result.get(name) ?? []).filter((value) => !values.includes(value))]);
  };
  for (const pair of info?.parameters ?? []) {
    if (OWN_PARAMETERS.has(pair.valueName)) problems.add(`${pathOfInfo(info!)}.parameter`, `the map writes the parameter ${quoted(pair.valueName)}, so the value of the message stays out`, "note");
    else push(pair);
  }
  for (const pair of info?.eventCodes ?? []) push(pair, "eventCode.");
  const single = { note: alert.note, scope: alert.scope, source: alert.source, restriction: alert.restriction, language: info?.language, audience: info?.audience, contact: info?.contact };
  for (const [name, value] of Object.entries(single)) if (value !== undefined && value.trim() !== "") lead(name, [value]);
  lead("code", alert.codes);
  lead("incidents", alert.incidents);
  if (sender !== undefined) result.set(CAP_SENDER_PARAMETER, [sender]);
  if (referenceSenders !== undefined) result.set(CAP_REFERENCE_SENDERS_PARAMETER, [...referenceSenders]);
  return Object.fromEntries(result);
}

/** This function reads the values of a CAP list that the core knows, in lower case. A different value is a problem. */
function knownValues<T extends string>(values: readonly string[], allowed: ReadonlySet<T>, path: string, what: string, problems: ProblemSink): T[] {
  const known: T[] = [];
  for (const value of values) {
    const text = value.trim().toLowerCase();
    if (isCapValue(allowed, text)) known.push(text);
    else problems.add(path, `the ${what} ${quoted(value)} is not a CAP ${what}`);
  }
  return known;
}

/**
 * This function chooses the kind of one info block. The first choice is an event code of the OASIS list or an awareness
 * type of MeteoAlarm. The next choices are the NWS tables, then the OASIS term with the name of the event, then the first CAP category of the
 * block. A category of `other` gives the unknown kind of the NWS tables. The label is the event of the block, when the block has one.
 *
 * An event code gives no stage. When the NWS tables give the same kind, or a kind above or below it, their stage (a warning or a watch) stays.
 */
function kindOf(coded: CodedKind | undefined, resolved: ResolvedKind, categories: readonly Category[], name: string | undefined): Kind {
  const label = name ?? resolved.kind.label;
  if (coded !== undefined) {
    const { code, significance } = resolved.kind;
    const near = resolved.known && (hasKind([code], coded.code) || hasKind([coded.code], code));
    return { code: coded.code, ...(near && significance !== undefined ? { significance } : {}), label };
  }
  if (resolved.known) return resolved.kind;
  const code = termKind(name) ?? categories.find((one) => one !== "other");
  return code === undefined ? resolved.kind : { code, label };
}

/**
 * This function maps one info block to a report. With no block, the report has no kind and no area. The part names
 * the block in the id of the report when the message has two or more blocks in the language.
 */
function blockReport(alert: CapAlert, message: Message, info: CapInfo | undefined, part: string | undefined, observation: Observation, options: CapReportOptions, problems: ProblemSink): Report {
  const at = info === undefined ? "info" : pathOfInfo(info);
  const facts: CapEventFacts = info === undefined ? {} : (options.profile?.event?.(info, at, problems) ?? {});
  const { vtec = [], nwsCode, sameCode, ends } = facts;
  const name = info?.event.trim() === "" ? undefined : info?.event.trim();
  const coded = info === undefined ? undefined : codedKind(info);
  for (const code of coded?.unknown ?? []) problems.add(`${at}.eventCode`, `the kind tables do not know the event code ${quoted(code)}`);
  const resolved = resolveKind({
    vtec,
    ...(nwsCode === undefined ? {} : { nwsCode }),
    ...(sameCode === undefined ? {} : { sameCode }),
    ...(name === undefined ? {} : { name }),
  });
  const categories = knownValues<Category>(info?.categories ?? [], CAP_CATEGORIES, `${at}.category`, "category", problems);
  const kind = kindOf(coded?.kind, resolved, categories, name);
  if (coded?.kind === undefined && !resolved.known && termKind(name) === undefined && info !== undefined) {
    const event = quoted(name ?? nwsCode ?? sameCode);
    const fallback = kind.code === resolved.kind.code ? "" : `: the report has the kind of its category, ${kind.code}`;
    problems.add(`${at}.event`, `the kind tables do not know the event ${event}${fallback}`);
  }
  if (categories.length === 0) categories.push(categoryOf(kind.code));
  const response = knownValues<ResponseType>(info?.responseTypes ?? [], CAP_RESPONSES, `${at}.responseType`, "response", problems);

  // Only an operational VTEC (class O) names an event of the NWS. A test or an experiment does not join an incident.
  // The sent times of the referenced messages tell the year of an event near a new year.
  const named = vtec.length === 0 ? [] : namedTimes(alert, message, problems);
  const correlation = new Map<string, CorrelationKey>(vtecKeys(vtec, message.sent, { named }).map((key) => [key.id, key]));
  // The key of the message joins its copies from other sources, also with no VTEC (AL-8).
  const messageKey = capMessageKey({ sender: alert.sender, identifier: message.key, sent: message.sent, part });
  if (messageKey !== undefined) correlation.set(messageKey.id, messageKey);

  if (info !== undefined && info.resources.length > 0) problems.add(`${at}.resource`, `the report does not hold the resources of the block: ${String(info.resources.length)}`, "note");

  const areaText = [...new Set((info?.areas ?? []).map((area) => area.areaDesc.trim()).filter((text) => text !== ""))].join("; ");
  const expires = capTime(info?.expires, `${at}.expires`, problems);
  // A center of the NWS sent an information statement that expires before its sent time. The report keeps the value.
  if (expires !== undefined && expires < message.sent) problems.add(`${at}.expires`, "the expires time is before the sent time, so the report is not live", "note");

  // A field with no value is absent from the report, so two copies of one report are equal
  const onset = capTime(info?.onset, `${at}.onset`, problems);
  // CAP 1.2 permits an alert with no expiry time. Such an alert gets an end, and the note does not change the health of the source.
  const end = expires !== undefined || info === undefined || message.op === "cancel" ? undefined : defaultEnd({ kind: kind.code, sent: message.sent, onset, ends, vtec });
  if (end !== undefined) {
    const basis = end.basis === "event" ? "the end of its event" : "the longest time of its kind";
    problems.add(`${at}.expires`, `the alert has no expiry time: the map uses ${basis}`, "note");
  }
  const optional = present({
    effective: capTime(info?.effective, `${at}.effective`, problems),
    onset,
    expires: expires ?? end?.expires,
    ends,
    areaText: areaText === "" ? undefined : areaText,
    description: info?.description,
    instruction: info?.instruction,
    web: info?.web,
  });
  return {
    id: reportId({ source: options.source, key: message.key, sent: message.sent, part, sender: message.sender }),
    source: options.source,
    origin: options.origin,
    key: message.key,
    references: [...message.references],
    correlation: [...correlation.values()],
    status: message.status,
    op: message.op,
    kind,
    categories,
    // A message with no info block has no such values. CAP 1.2 permits it, so its absent values give no problem.
    severity: info === undefined ? "unknown" : capValue(info.severity, CAP_SEVERITY, "unknown", `${at}.severity`, problems),
    urgency: info === undefined ? "unknown" : capValue(info.urgency, CAP_URGENCY, "unknown", `${at}.urgency`, problems),
    certainty: info === undefined ? "unknown" : capCertainty(info.certainty, `${at}.certainty`, problems),
    response,
    sent: message.sent,
    received: observation.fetched,
    areas: info === undefined ? [] : areasOf(info, options, message.op, vtec.map((one) => one.phenomenon), problems),
    about: [],
    sender: info?.senderName?.trim() || alert.sender,
    headline: info?.headline?.trim() || facts.headline || name || message.key,
    observation: observation.id,
    parameters: { ...parametersOf(alert, info, message, problems), ...(end === undefined ? {} : { [DEFAULT_END_PARAMETER]: [end.basis] }) },
    ...optional,
  };
}

/**
 * This function maps a CAP message with no info block. CAP 1.2 permits such a message. The three cases are:
 *
 * - A cancel with references gives one report with the references and with no kind and no area. The merge then ends each referenced
 *   report. IPAWS sends a cancel in this form.
 * - An update with references gives no report and a skip, and the referenced reports stay live. A tsunami center sent such an update on
 *   2026-11-30. A report with no area replaces them, and that ends a live incident with no cancel. Thus the map gives none.
 * - An alert, and an update or a cancel with no reference, states nothing. It gives no report and a skip.
 */
function noInfoReports(alert: CapAlert, message: Message, observation: Observation, options: CapReportOptions, problems: ProblemSink): Report[] {
  if (message.op === "alert" || message.references.length === 0) {
    const type = quoted(alert.msgType.trim());
    problems.add("info", `the message of the type ${type} has no info block, and it updates or cancels no earlier message, so the map gives no report`, "skip");
    return [];
  }
  if (message.op === "update") {
    problems.add("info", "the update has no info block, so the map gives no report and the referenced reports stay as they are", "skip");
    return [];
  }
  return [blockReport(alert, message, undefined, undefined, observation, options, problems)];
}

/**
 * This function gives the info blocks of the reports: each block in the chosen language.
 *
 * Two tags can name one language, for example `en-US` and `en`: one tag starts with the other. Such a block can have an event that no
 * chosen block has. The reader of the chosen language reads that block too, so it also gives a report, with a note.
 *
 * A block of a different language stays out, because it can be the translation of a chosen block. Two regions or two scripts can also be
 * translations, for example `zh-CN` and `zh-TW`. Such a block with a new event name stays out with a note.
 */
function blocksOf(infos: readonly CapInfo[], chosen: CapInfo, problems: ProblemSink): CapInfo[] {
  const languageOf = ({ language }: CapInfo): string => language.toLowerCase();
  const eventOf = ({ event }: CapInfo): string => event.trim().toLowerCase();
  const isOneLanguage = (one: string, other: string): boolean => `${one}-`.startsWith(`${other}-`) || `${other}-`.startsWith(`${one}-`);
  const own = new Map<string, string>();
  for (const info of infos) if (languageOf(info) === languageOf(chosen)) own.set(eventOf(info), languageOf(info));
  return infos.filter((info) => {
    if (languageOf(info) === languageOf(chosen)) return true;
    if (primaryOf(info.language) !== primaryOf(chosen.language)) return false;
    const event = eventOf(info);
    if (!isOneLanguage(languageOf(info), languageOf(chosen))) {
      if (!own.has(event)) problems.add(`${pathOfInfo(info)}.language`, `the block in ${quoted(info.language)} can be a translation of a block in ${quoted(chosen.language)}, so it gives no report`, "note");
      return false;
    }
    if (!own.has(event)) own.set(event, languageOf(info));
    if (own.get(event) !== languageOf(info)) return false;
    problems.add(`${pathOfInfo(info)}.language`, `no block in ${quoted(chosen.language)} has the event of this block in ${quoted(info.language)}, so it gives a report too`, "note");
    return true;
  });
}

/**
 * This function maps one CAP message to its reports: one report for each info block in the chosen language (`blocksOf`).
 *
 * - An acknowledgment or an error gives no report and a skip.
 * - A message with no identifier or no valid sent time gives no report and a fatal problem.
 * - A message with a scope other than `Public` gives no report and a skip.
 * - A message with no info block goes to `noInfoReports`.
 * - An area with no readable form gives the region of the source and a lossy problem.
 * - An alert with no expiry time gets an end and a note.
 * - An element with no place in a report gives a note: the resources, the altitude, the ceiling and the addresses.
 * - A value that the map cannot read is a lossy problem.
 *
 * A note and a skip do not change the health of the source.
 */
export function capReports(alert: CapAlert, observation: Observation, options: CapReportOptions, problems: ProblemSink): Report[] {
  const key = alert.identifier.trim();
  if (key === "") {
    problems.add("identifier", "the alert has no identifier", "fatal");
    return [];
  }
  const sent = capTime(alert.sent, "sent", problems);
  if (sent === undefined) {
    problems.add("sent", "the alert has no valid sent time", "fatal");
    return [];
  }
  const messageType = alert.msgType.trim().toLowerCase();
  if (CAP_NOT_ALERTS.has(messageType)) {
    const named = alert.references.map((reference) => reference.identifier).join(", ");
    problems.add("msgType", `the message has the type ${quoted(alert.msgType.trim())}, so the map gives no report. Its references: ${named === "" ? "none" : quoted(named)}`, "skip");
    return [];
  }
  // The addresses of a CAP message name no person of the configuration. A public report of a private or restricted
  // message would reach each person, so the map function maps only the scope Public (AL-92). The skip is not a fatal
  // problem: the message is good, and the health of the source stays as it is. The fetch record counts it (AL-94).
  const scope = alert.scope.trim();
  if (scope.toLowerCase() !== "public") {
    problems.add("scope", `the alert has the scope ${quoted(scope)}, and the map function maps only the scope Public`, "skip");
    return [];
  }

  if (alert.addresses.length > 0) problems.add("addresses", `the report does not hold the addresses of the message: ${String(alert.addresses.length)}`, "note");

  const sender = capSenderMark(alert.sender);
  const references = referencesOf(alert, key, sender);
  const message: Message = {
    key,
    sent,
    status: capValue(alert.status, CAP_STATUS, "actual", "status", problems),
    op: capValue(messageType, CAP_OPERATIONS, "alert", "msgType", problems),
    references: references.map((reference) => reference.key),
    sender,
    ...(references.every((reference) => reference.sender === (sender ?? "")) ? {} : { referenceSenders: references.map((reference) => reference.sender) }),
  };
  const chosen = chooseInfo(alert.infos, options.languages ?? DEFAULT_LANGUAGES);
  if (chosen === undefined) return noInfoReports(alert, message, observation, options, problems);
  const blocks = blocksOf(alert.infos, chosen, problems);
  return blocks.map((info) => blockReport(alert, message, info, blocks.length > 1 ? pathOfInfo(info) : undefined, observation, options, problems));
}

/** The options of the map of one observation, or the function that gives them from the message, for example from its sender. */
export type CapMapOptions = CapReportOptions | ((alert: CapAlert) => CapReportOptions);

/** This function maps one observation, and can throw. `mapCap` catches each error. */
function mapOrThrow(observation: Observation, options: CapMapOptions): MapResult {
  const read = readCap(observation.body);
  if (!read.ok) return { reports: [], problems: [{ path: "", message: `the body is not a CAP message: ${read.reason}`, fatal: true }] };
  const problems = new Problems();
  const reports = capReports(read.alert, observation, typeof options === "function" ? options(read.alert) : options, problems);
  // The reader already told of an element with no value. A fatal problem and a skip stay, because they tell that the message gives no report.
  const absent = new Set(read.problems.filter(isAbsence).map((problem) => problem.path));
  return { reports, problems: [...read.problems, ...problems.list.filter((problem) => problem.fatal || problem.skipped === true || !absent.has(problem.path))] };
}

/**
 * This function maps one observation whose body is one CAP message. It gives the reports of `capReports`, with each problem of
 * the reader and of the map. It is the map function of each CAP source.
 *
 * The function is pure and total. A body that is not a CAP message and an error each give a fatal problem.
 */
export const mapCap: (observation: Observation, options: CapMapOptions) => MapResult = guardMap(mapOrThrow);
