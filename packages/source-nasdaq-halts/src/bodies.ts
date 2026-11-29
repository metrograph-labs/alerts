/**
 * The bodies of the observations of one feed. Each halt of a single security gives one body with the texts of its item.
 * The items of one market-wide circuit breaker give one body together: the feed can list each security of the halt, and
 * one breaker is one event. The body of an item that does not change stays the same, so its observation id stays.
 */

import { readReasonCode, type KnownCode } from "./codes.ts";
import { ITEM_FIELDS, type RawItem } from "./feed.ts";
import { readTime, timeText } from "./halt.ts";

/** The body of one observation: the scope of the halt and the texts of its fields. */
export interface HaltBody {
  readonly scope: "security" | "market-wide";
  readonly item: RawItem;
}

/** The rank of each code of a market-wide circuit breaker. The group takes the code of the highest rank. */
const BREAKER_RANK: Readonly<Partial<Record<KnownCode, number>>> = { MWC3: 4, MWC2: 3, MWC1: 2, MWC0: 1, MWCQ: 0 };

/** This function gives the time of an item in the form `HH:MM:SS.mmm`, or its text when it is not a time. */
function normalTime(text: string | undefined): string {
  const time = readTime(text);
  return time === undefined ? (text ?? "") : timeText(time);
}

/** This function tells if an item is of a market-wide circuit breaker. */
export function isMarketWide(item: RawItem): boolean {
  const code = readReasonCode(item.ReasonCode);
  return code.kind === "known" && code.facts.class === "marketwide";
}

/** This function gives the key of the group of a market-wide item: the halt date and the minute of the halt. */
export function breakerGroup(item: RawItem): string {
  return `${item.HaltDate ?? ""} ${normalTime(item.HaltTime).slice(0, 5)}`;
}

/** This function gives the rank of the code of an item. */
function rankOf(item: RawItem): number {
  const code = readReasonCode(item.ReasonCode);
  return code.kind === "known" ? (BREAKER_RANK[code.code] ?? -1) : -1;
}

/** This function gives the moment of the resumption of the trades of an item, as a text that sorts, or an empty text. */
function resumptionOrder(item: RawItem): string {
  const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(item.ResumptionDate ?? "");
  return date === null ? "" : `${date[3] ?? ""}${date[1] ?? ""}${date[2] ?? ""} ${normalTime(item.ResumptionTradeTime)}`;
}

/**
 * This function gives the item of one market-wide group. Its halt time is the first of the group, and its code is the code
 * of the highest rank. It has a resumption only when each item of the group has a resumption trade time: then it takes
 * the last resumption. It holds no symbol and no name, so a change of the list of the securities does not change it.
 */
export function breakerItem(group: readonly RawItem[]): RawItem {
  const first = [...group].sort((a, b) => (normalTime(a.HaltTime) < normalTime(b.HaltTime) ? -1 : normalTime(a.HaltTime) > normalTime(b.HaltTime) ? 1 : 0))[0] ?? {};
  const top = [...group].sort((a, b) => rankOf(b) - rankOf(a))[0] ?? {};
  const resumed = group.every((item) => item.ResumptionTradeTime !== undefined);
  const last = resumed ? [...group].sort((a, b) => (resumptionOrder(a) < resumptionOrder(b) ? 1 : resumptionOrder(a) > resumptionOrder(b) ? -1 : 0))[0] : undefined;
  const fields: Partial<Record<(typeof ITEM_FIELDS)[number], string | undefined>> = {
    HaltDate: first.HaltDate,
    HaltTime: first.HaltTime,
    ReasonCode: top.ReasonCode,
    ResumptionDate: last?.ResumptionDate,
    ResumptionQuoteTime: last?.ResumptionQuoteTime,
    ResumptionTradeTime: last?.ResumptionTradeTime,
  };
  const item: Partial<Record<(typeof ITEM_FIELDS)[number], string>> = {};
  for (const name of ITEM_FIELDS) {
    const value = fields[name];
    if (value !== undefined) item[name] = value;
  }
  return item;
}

/** This function gives the bodies of the items of one feed, in the order of the feed. A group takes the place of its first item. */
export function bodiesOf(items: readonly RawItem[]): readonly HaltBody[] {
  const groups = new Map<string, RawItem[]>();
  for (const item of items) {
    if (!isMarketWide(item)) continue;
    const key = breakerGroup(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  const bodies: HaltBody[] = [];
  const placed = new Set<string>();
  for (const item of items) {
    if (!isMarketWide(item)) {
      bodies.push({ scope: "security", item });
      continue;
    }
    const key = breakerGroup(item);
    if (placed.has(key)) continue;
    placed.add(key);
    bodies.push({ scope: "market-wide", item: breakerItem(groups.get(key) ?? [item]) });
  }
  return bodies;
}
