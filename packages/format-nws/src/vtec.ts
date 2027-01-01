/**
 * The Valid Time Event Code of the NWS (P-VTEC, NWS Directive 10-1703). Each warning, watch and
 * advisory of the NWS has one, and each later message about the same event repeats it.
 *
 * The form is `/k.aaa.cccc.pp.s.####.yymmddThhnnZ-yymmddThhnnZ/`: the class, the action, the office,
 * the phenomenon, the significance, the event number, the start and the end.
 */

import type { CorrelationKey, Instant } from "@mark1russell7/alerts";

/** The class of a VTEC string: `O` operational, `T` test, `E` experimental, `X` experimental VTEC. */
export type VtecClass = "O" | "T" | "E" | "X";

/** One VTEC string, in parts. */
export interface Vtec {
  readonly productClass: VtecClass;
  /** The action, for example `NEW`, `CON`, `EXT`, `UPG`, `CAN` or `EXP`. */
  readonly action: string;
  /** The office with four letters, for example `KTOP`. */
  readonly office: string;
  /** The phenomenon with two letters, for example `TO` (tornado). */
  readonly phenomenon: string;
  /** The significance with one letter: `W` warning, `A` watch, `Y` advisory, `S` statement and others. */
  readonly significance: string;
  /** The event number of the office, the phenomenon and the significance in one year. */
  readonly eventNumber: number;
  /** The start of the event. Absent: the event started before the message. */
  readonly start?: Instant;
  /** The end of the event. Absent: the end is not known. */
  readonly end?: Instant;
}

const VTEC = /^\/([OTEX])\.([A-Z]{3})\.([A-Z0-9]{4})\.([A-Z]{2})\.([A-Z])\.(\d{4})\.(\d{6}T\d{4}Z)-(\d{6}T\d{4}Z)\/$/;
const TIME = /^(\d{2})(\d{2})(\d{2})T(\d{2})(\d{2})Z$/;

/** The VTEC time of an absent start or end. */
export const NO_TIME = "000000T0000Z";

/**
 * The actions that close an event for the area of a message. `CAN` and `UPG` end the event for that area, and a different area can keep it.
 * `EXP` tells that the event ended, or ends, at its scheduled time. Thus `EXP` can come while the event is active.
 */
export const CLOSING_ACTIONS: ReadonlySet<string> = new Set(["CAN", "EXP", "UPG"]);

/**
 * This function reads a VTEC time. The value `000000T0000Z` and a time that is not a real date give
 * `undefined`. A month of 13 is not a real date, but `Date.UTC` moves it into the next year. Thus the
 * function compares each field of the result with the text.
 */
export function parseVtecTime(text: string): Instant | undefined {
  const match = TIME.exec(text);
  if (match === null || text === NO_TIME) return undefined;
  const [, yy, mo, dd, hh, mi] = match.map(Number) as [number, number, number, number, number, number];
  const time = Date.UTC(2000 + yy, mo - 1, dd, hh, mi);
  const date = new Date(time);
  const real = date.getUTCMonth() === mo - 1 && date.getUTCDate() === dd && date.getUTCHours() === hh && date.getUTCMinutes() === mi;
  return real ? time : undefined;
}

/**
 * This function reads one VTEC string. A text that is not a P-VTEC string gives `undefined`. A
 * time that is not `000000T0000Z` and is not a real date also gives `undefined`.
 */
export function parseVtec(text: string): Vtec | undefined {
  const match = VTEC.exec(text.trim());
  if (match === null) return undefined;
  const [, productClass, action, office, phenomenon, significance, number, startText, endText] = match as unknown as [
    string,
    VtecClass,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  const start = parseVtecTime(startText);
  const end = parseVtecTime(endText);
  if ((start === undefined && startText !== NO_TIME) || (end === undefined && endText !== NO_TIME)) return undefined;
  return {
    productClass,
    action,
    office,
    phenomenon,
    significance,
    eventNumber: Number(number),
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
  };
}

/** This function writes a VTEC time to the minute. An absent time gives `000000T0000Z`. */
export function formatVtecTime(time: Instant | undefined): string {
  if (time === undefined) return NO_TIME;
  const date = new Date(time);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}T${two(date.getUTCHours())}${two(date.getUTCMinutes())}Z`;
}

/**
 * This function writes one VTEC string. For each value that `parseVtec` gives, `parseVtec` of the
 * text gives the value again. The times have minutes and years from 2000 to 2099 only.
 */
export function formatVtec(vtec: Vtec): string {
  const parts = [vtec.productClass, vtec.action, vtec.office, vtec.phenomenon, vtec.significance, eventNumberText(vtec.eventNumber)];
  return `/${parts.join(".")}.${formatVtecTime(vtec.start)}-${formatVtecTime(vtec.end)}/`;
}

/** This function writes an event number as the formats write it, with four digits: `0012`. */
export const eventNumberText = (eventNumber: number): string => String(eventNumber).padStart(4, "0");

/**
 * The events with a national event number, each with the reason. A key of two letters holds each significance of the
 * phenomenon. An office gives most alerts its own number. A national number is the same in each office of the event. Thus a count of the events
 * keys such an event with no office. The package `rates` checks this list against the archive of the real alerts.
 */
export const NATIONAL_NUMBERS: Readonly<Record<string, string>> = {
  "TO.A": "The Storm Prediction Center gives each watch a number for the whole country. Each office of the watch sends the watch with that number.",
  "SV.A": "The Storm Prediction Center gives each watch a number for the whole country. Each office of the watch sends the watch with that number.",
  HU: "A tropical alert has the number of its storm from the hurricane center. Each office on the path of the storm sends that number.",
  TR: "A tropical alert has the number of its storm from the hurricane center. Each office on the path of the storm sends that number.",
  SS: "A storm surge alert has the number of its storm from the hurricane center. Each office on the path of the storm sends that number.",
  TY: "A typhoon alert has the number of its storm from the typhoon center. Each office on the path of the storm sends that number.",
};

const DAY = 86_400_000;

/**
 * The longest time from the first message of an event to the first message of an area that the event adds.
 * The longest time in the IEM archive is 11.54 days, for the flood events of three winters (2023 to 2025).
 */
export const ADDED_AREA_SPAN: number = 12 * DAY;

/**
 * The age of the oldest reference from which a list of references is possibly cut. The NWS API gives the
 * references of approximately 30 days. On 2026-12-30, the oldest reference of 799 VTEC messages had an age of 29.48 days.
 * The margin of 10 days is for an event with no message for some days.
 */
export const REFERENCE_SPAN: number = 20 * DAY;

/**
 * The longest time from the first message of an event to its last message, for the kinds that are not 45 days. The
 * source is the IEM archive: 35,795 events of four winters (2022 to 2026). A river flood (`FL`) had 125.7 days. The
 * longest event of the other kinds of this table was a flash flood watch of 2.7 days.
 */
const EVENT_SPANS: ReadonlyMap<string, number> = new Map([
  ["FL", 130 * DAY],
  ["DS", 7 * DAY],
  ["FF", 7 * DAY],
  ["MA", 7 * DAY],
  ["SQ", 7 * DAY],
  ["SV", 7 * DAY],
  ["TO", 7 * DAY],
]);

/**
 * This function gives the longest time from the first message of an event to its last message, for one phenomenon. The
 * time is 130 days for a river flood (`FL`), and 7 days for the storm warnings of some hours. It is 45 days for each
 * other phenomenon: the longest event in the IEM archive had 35.5 days (high surf). With no phenomenon, the function
 * gives the longest time of all.
 */
export function eventSpan(phenomenon?: string): number {
  return phenomenon === undefined ? 130 * DAY : (EVENT_SPANS.get(phenomenon) ?? 45 * DAY);
}

/** The actions that add an area to an event. Such a message is the first message of its area. */
const ADDING_ACTIONS: ReadonlySet<string> = new Set(["EXA", "EXB"]);

/** The facts of one message that tell the year of its VTEC event. */
export interface VtecMessage {
  /** The VTEC action. The default is `NEW`: the first message of its event. */
  readonly action?: string;
  /** The phenomenon with two letters. It tells how long the event is at most. Absent: the longest time of all. */
  readonly phenomenon?: string | undefined;
  readonly sent: Instant;
  /** The start of the event. Absent: the event started before the message. */
  readonly start?: Instant | undefined;
  /** The sent times of the earlier messages that the message names, for example in its CAP references. */
  readonly named?: readonly Instant[];
  /**
   * `true`: the message names each earlier message of the last 30 days, as in the NWS API. The CAP copies of NWWS-OI
   * and IPAWS name only one earlier message, so their oldest named message tells nothing about the first message.
   */
  readonly namesEach?: boolean;
}

const utcYear = (time: Instant): number => new Date(time).getUTCFullYear();

/**
 * This function gives the year of a VTEC event: the UTC year of the first message of the event. It gives `undefined`
 * when the message does not tell the year.
 *
 * NWS Directive 10-1703, section 2.1.6, gives the event number the year of the first issuance. In its example, a
 * `NEW` at 2100Z on 31 December 2011 with a start of 2 January 2012 has the number of 2011. Each office starts its
 * numbers again at 1 on 1 January. Thus an old event and a new event have the same number for some days.
 *
 * - A `NEW` is the first message. Its year is the year of the earlier of the sent time and the start.
 * - Each other message is about an event that is already there. The sent time, the start and the named messages are not
 *   before the first message. When one of them is in an earlier year than the sent time, that year is the year.
 * - In the other case, the first message has an earliest possible time: `eventSpan` of the phenomenon before the sent
 *   time. A message that names each earlier message, or adds an area, can tell a later time. That time is
 *   `ADDED_AREA_SPAN` before the oldest time that the message tells.
 * - The year is known only when this earliest time is in the year of the sent time.
 *
 * A wrong year joins a new warning to an old incident, and an acknowledged incident gives no new notice. No year
 * splits one event into two incidents at worst, and the person gets a second notice. Thus the function does not guess.
 * The references of the message still join it to the earlier messages of its source.
 */
export function vtecYear({ action = "NEW", phenomenon, sent, start, named = [], namesEach = false }: VtecMessage): number | undefined {
  const own = Math.min(sent, start ?? sent);
  if (action === "NEW") return utcYear(own);
  const oldest = named.reduce((least, time) => Math.min(least, time), Infinity);
  const first = Math.min(own, oldest);
  if (utcYear(first) < utcYear(sent)) return utcYear(first);
  const whole = namesEach && named.length > 0 && sent - oldest <= REFERENCE_SPAN;
  const told = whole || ADDING_ACTIONS.has(action) ? first - ADDED_AREA_SPAN : -Infinity;
  const earliest = Math.max(told, sent - eventSpan(phenomenon));
  return utcYear(earliest) === utcYear(sent) ? utcYear(sent) : undefined;
}

/**
 * This function gives the correlation key of a VTEC event: the office, the phenomenon, the significance, the event
 * number and the year. The event numbers start again each year.
 *
 * The year is `vtecYear` of the action, the phenomenon, the sent time, the start and the messages that the message
 * names. With no known year, the function gives `undefined`, and the message has no VTEC key.
 */
export function vtecKey(vtec: Vtec, sent: Instant, references: Pick<VtecMessage, "named" | "namesEach"> = {}): CorrelationKey | undefined {
  const year = vtecYear({ ...references, action: vtec.action, phenomenon: vtec.phenomenon, sent, start: vtec.start });
  return year === undefined ? undefined : vtecEventKey({ ...vtec, year });
}

/** The parts of a VTEC event that give its correlation key. */
export interface VtecEvent {
  /** The office with four letters, for example `KTOP`. */
  readonly office: string;
  readonly phenomenon: string;
  readonly significance: string;
  readonly eventNumber: number;
  /** The year of the event number, as `vtecYear` gives it. */
  readonly year: number;
}

/**
 * This function gives the correlation key of a VTEC event from its parts, for example
 * `KTOP.TO.W.0012.2026`. A source with no VTEC string, for example a list of events, uses it.
 */
export function vtecEventKey(event: VtecEvent): CorrelationKey {
  return { system: "vtec", id: `${event.office}.${event.phenomenon}.${event.significance}.${eventNumberText(event.eventNumber)}.${String(event.year)}` };
}

/**
 * This function tells if a VTEC string names an event. Its class is operational, its action is not `ROU`, and its event number
 * is not 0. A routine statement of a river (`ROU`) has the number 0 and no event.
 */
const isEvent = (vtec: Vtec): boolean => vtec.productClass === "O" && vtec.action !== "ROU" && vtec.eventNumber > 0;

/**
 * This function gives the correlation keys of the events of a message, each key one time. A test, a routine statement and an
 * event with no known year give no key. The sources of the VTEC strings use this function, so they do not choose the strings themselves.
 */
export function vtecKeys(vtec: readonly Vtec[], sent: Instant, references: Pick<VtecMessage, "named" | "namesEach"> = {}): CorrelationKey[] {
  if (!Number.isFinite(sent)) return [];
  const keys = new Map<string, CorrelationKey>();
  for (const one of vtec) {
    const key = isEvent(one) ? vtecKey(one, sent, references) : undefined;
    if (key !== undefined) keys.set(key.id, key);
  }
  return [...keys.values()];
}

/**
 * This function chooses the main VTEC of a message: the first operational VTEC with an action that
 * does not close its event. With no such VTEC, it gives the first operational VTEC. A routine statement (`ROU`) names no event.
 */
export function mainVtec(all: readonly Vtec[]): Vtec | undefined {
  const operational = all.filter((vtec) => vtec.productClass === "O" && vtec.action !== "ROU");
  return operational.find((vtec) => !CLOSING_ACTIONS.has(vtec.action)) ?? operational[0];
}
