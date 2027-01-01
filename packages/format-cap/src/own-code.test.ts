/** The alert format has only its own code. The general readers of a feed and of an XML text have their home in the news reader package. */

import * as feed from "@mark1russell7/alerts-news-reader/feed";
import * as xml from "@mark1russell7/alerts-news-reader/xml";
import { expect, it } from "vitest";
import * as own from "./index.ts";

it("exports no name of the general feed reader or of the XML helpers", () => {
  const general = new Set([...Object.keys(feed), ...Object.keys(xml)]);
  expect(general.has("readFeed") && general.has("xmlParser")).toBe(true);
  expect(Object.keys(own).filter((name) => general.has(name))).toEqual([]);
});
