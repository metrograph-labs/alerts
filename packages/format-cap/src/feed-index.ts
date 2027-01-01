/**
 * The reader of the index of a CAP feed: an RSS 2.0, RSS 1.0 or Atom 1.0 document whose entries link to CAP messages. The
 * feeds of the WMO register of alerting authorities have this form. Examples are the feeds of the hub of the WMO and
 * the feeds of the DWD.
 */
import type { Instant, MapProblem } from "@mark1russell7/alerts";

import { atomLink, attributeOf, feedElements, hasMediaType, listOf, openFeed, nodeText, type OpenFeed, type XmlObject } from "@mark1russell7/alerts-news-reader/feed";
import { quoted } from "./quote.ts";

/** The media type of a CAP message in the link of an entry. */
export const CAP_MEDIA_TYPE = "application/cap+xml";

/** The id and the time of one entry of the index of a CAP feed. */
export interface CapIndexMark {
  /** The id of the entry: the `guid` (else the `rdf:about`) of an RSS item or the `id` of an Atom entry. With none of them, the link. */
  readonly id: string;
  /** The time of the last change of the entry, as the feed gives it: `updated` (else `published`) of Atom or `pubDate` (else `dc:date`) of RSS. */
  readonly updated?: string;
}

/** One message of the index of a CAP feed: the newest entry with its link. */
export interface CapIndexEntry extends CapIndexMark {
  /** The URL of the CAP message, as the feed gives it. A relative URL is relative to the URL of the feed. */
  readonly link: string;
  /** The other entries with this link, in the order of the document. A feed can have one entry for each area of a message. */
  readonly joined?: readonly CapIndexMark[];
}

/** The index of a CAP feed, as `readCapIndex` reads it. `malformed` tells a text that is not well formed: a cut answer gives such a text. */
export type CapIndexRead =
  | { readonly ok: true; readonly format: "rss" | "atom"; readonly entries: readonly CapIndexEntry[]; readonly problems: readonly MapProblem[] }
  | { readonly ok: false; readonly reason: string; readonly malformed: boolean };

/**
 * This function chooses the link of an RSS item. An enclosure with the media type of CAP wins, because the `link` of an item can be
 * a page for a person. The next choices are the text of `link`, then a `guid` that is a URL and a permanent link.
 */
function rssLink(item: XmlObject): string | undefined {
  const enclosure = listOf(item["enclosure"]).find((one) => hasMediaType(one, CAP_MEDIA_TYPE) && attributeOf(one, "url") !== undefined);
  if (enclosure !== undefined) return attributeOf(enclosure, "url");
  const text = listOf(item["link"]).map(nodeText).find((link) => link !== undefined);
  if (text !== undefined) return text;
  const [first] = listOf(item["guid"]);
  const guid = nodeText(first);
  return guid !== undefined && attributeOf(first, "isPermaLink") !== "false" && /^https?:\/\//i.test(guid) ? guid : undefined;
}

/** An entry of the index while the reader joins the entries, with the instant of its time. */
interface Entry {
  readonly id: string;
  readonly link: string;
  readonly updated: string | undefined;
  readonly time: Instant | undefined;
}

/** This function tells if an entry is newer than an earlier entry. Two equal times, and an entry with no time, do not tell it. */
const isNewer = (entry: Entry, earlier: Entry): boolean => entry.time !== undefined && earlier.time !== undefined && entry.time > earlier.time;

/** This function gives the id and the time of an entry. */
const markOf = ({ id, updated }: Entry): CapIndexMark => ({ id, ...(updated === undefined ? {} : { updated }) });

/**
 * This function reads the entries of the index. Of two entries with one id, it keeps the newest. It joins the entries with one link, so
 * a source gets each message one time. The newest entry of a link gives the id and the time of the message.
 */
function entriesOf(xml: string, open: OpenFeed & { readonly ok: true }): CapIndexEntry[] {
  const name = open.format === "rss" ? "item" : "entry";
  const byId = new Map<string, Entry>();
  for (const { node, path, key } of feedElements(xml, open)) {
    const link = open.format === "rss" ? rssLink(node) : atomLink(node, CAP_MEDIA_TYPE);
    if (link === undefined) {
      open.problems.add(path, `the ${name} has no link to a CAP message`);
      continue;
    }
    const entry: Entry = { id: key.id ?? link, link, updated: key.updated, time: key.time };
    const earlier = byId.get(entry.id);
    if (earlier !== undefined) open.problems.add(path, `the id ${quoted(entry.id)} is not unique: the reader keeps the newest ${name} of the id`, "note");
    if (earlier === undefined || isNewer(entry, earlier)) byId.set(entry.id, entry);
  }
  return [...Map.groupBy(byId.values(), (entry) => entry.link)].map(([link, same]) => {
    const newest = same.reduce((best, entry) => (isNewer(entry, best) ? entry : best));
    const joined = same.filter((entry) => entry !== newest).map(markOf);
    const { id, ...time } = markOf(newest);
    return { id, link, ...time, ...(joined.length === 0 ? {} : { joined }) };
  });
}

/**
 * This function reads the index of a CAP feed: an RSS 2.0 `rss` document, an RSS 1.0 `rdf:RDF` document or an Atom 1.0 `feed`
 * document. Each link to a CAP message gives one `CapIndexEntry`, in the order of the document. An entry with no link is a
 * lossy problem. The function does not read the messages: `readCap` does that.
 *
 * The reader refuses a text with a DOCTYPE, and a text that is not well formed. So a cut index is not a short index.
 */
export function readCapIndex(xml: string): CapIndexRead {
  const open = openFeed(xml);
  if (!open.ok) return open;
  return { ok: true, format: open.format, entries: entriesOf(xml, open), problems: open.problems.list };
}
