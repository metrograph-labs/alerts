/**
 * The synthetic news items and the fake model ports of the tests. No item names a real person or a real place.
 */
import type { NewsItem } from "./item.ts";
import type { Ask, AskRequest } from "./port.ts";
import { DEFAULT_TERMS } from "./terms.ts";

/** The fixed time of the tests. */
export const NOW: number = Date.UTC(2026, 11, 2, 12, 0, 0);

export const item = (id: string, title: string, text?: string): NewsItem => ({
  id,
  title,
  ...(text === undefined ? {} : { text }),
  url: `https://news.example/${id}`,
  published: NOW - 60_000,
  feed: "feed-a",
});

export const KINDS: readonly string[] = [...Object.keys(DEFAULT_TERMS), "other.unknown"];

export const PRICES = {
  "model-small": { inputPerMillion: 1, outputPerMillion: 5 },
  "model-mid": { inputPerMillion: 3, outputPerMillion: 15 },
  "model-big": { inputPerMillion: 15, outputPerMillion: 75 },
};

/** A fake port: it records each request and answers with the function of the test. */
export function fakeAsk(answer: (request: AskRequest) => unknown, usage = { inputTokens: 100, outputTokens: 20 }): Ask & { readonly calls: AskRequest[] } {
  const calls: AskRequest[] = [];
  const ask = async (request: AskRequest) => {
    calls.push(request);
    return { answer: answer(request), usage };
  };
  return Object.assign(ask, { calls });
}
