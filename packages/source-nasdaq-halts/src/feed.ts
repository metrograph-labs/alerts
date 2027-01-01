/**
 * The reader of the trade halts RSS feed of Nasdaq Trader. Each item of the channel holds the fields of one halt in the
 * namespace of Nasdaq Trader, for example `ndaq:HaltDate`. The reader gives the text of each field, with no change.
 * The parser of the values is in `halt.ts`.
 */

import type { MapProblem } from "@mark1russell7/alerts";
import { openFeed, nodeText } from "@mark1russell7/alerts-news-reader/feed";
import { isRecord } from "@mark1russell7/optional/read";

/** The namespace of the fields of the feed. */
export const NDAQ_NAMESPACE = "http://www.nasdaqtrader.com/";

/** The fields of one item of the feed, in the order of the feed. */
export const ITEM_FIELDS = [
  "HaltDate",
  "HaltTime",
  "IssueSymbol",
  "IssueName",
  "Market",
  "ReasonCode",
  "PauseThresholdPrice",
  "ResumptionDate",
  "ResumptionQuoteTime",
  "ResumptionTradeTime",
] as const;

/** One field of an item. */
export type ItemField = (typeof ITEM_FIELDS)[number];

/** The texts of the fields of one item. An empty field is absent. */
export type RawItem = Partial<Record<ItemField, string>>;

/** The feed, as `readHaltsFeed` reads it. `malformed` tells of a text that is not well formed: a cut answer gives such a text. */
export type HaltsFeed =
  | {
      readonly ok: true;
      readonly items: readonly RawItem[];
      /** The count of items that the channel gives in its field `numItems`. It is absent when the channel has no count. */
      readonly declared?: number;
      readonly problems: readonly MapProblem[];
    }
  | { readonly ok: false; readonly reason: string; readonly malformed: boolean };

/** The fields of the feed by the local name of each element. */
const FIELD_NAMES: ReadonlySet<string> = new Set(ITEM_FIELDS);

/** This function gives the local name of an element name with a prefix, or `undefined` for a name with no prefix. */
function localName(name: string): string | undefined {
  const colon = name.lastIndexOf(":");
  return colon <= 0 ? undefined : name.slice(colon + 1);
}

/** This function gives the texts of the fields of one item element. The reader takes each field with a prefix. */
export function rawItemOf(node: Readonly<Record<string, unknown>>): RawItem {
  const item: Partial<Record<ItemField, string>> = {};
  for (const [name, value] of Object.entries(node)) {
    const local = localName(name);
    if (local === undefined || !FIELD_NAMES.has(local)) continue;
    const text = nodeText(value);
    if (text !== undefined) item[local as ItemField] = text;
  }
  return item;
}

/**
 * This function reads the feed. It does not throw. A text that is not a feed gives `{ ok: false }`. An item element with
 * no fields gives a problem, and the reader skips it.
 */
export function readHaltsFeed(xml: string): HaltsFeed {
  const open = openFeed(xml);
  if (!open.ok) return open;
  if (open.format !== "rss") return { ok: false, reason: "the feed is not an RSS feed", malformed: false };
  const problems = [...open.problems.list];
  const items: RawItem[] = [];
  open.nodes.forEach((node, index) => {
    const item = isRecord(node) ? rawItemOf(node) : {};
    if (Object.keys(item).length === 0) problems.push({ path: `item[${String(index)}]`, message: "the item has no field of Nasdaq Trader", fatal: false, lossy: true });
    else items.push(item);
  });
  const count = Object.entries(open.head).find(([name]) => localName(name) === "numItems")?.[1];
  const declared = Number(nodeText(count));
  return { ok: true, items, ...(Number.isSafeInteger(declared) && declared >= 0 && nodeText(count) !== undefined ? { declared } : {}), problems };
}
