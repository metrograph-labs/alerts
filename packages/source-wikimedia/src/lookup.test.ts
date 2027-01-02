import { createRequester } from "@mark1russell7/alerts-fetch";
import { HostScheduler } from "polite-crawler/politeness";
import { describe, expect, it } from "vitest";

import { WIKIMEDIA_DESCRIPTOR } from "./index.ts";
import { askItems, askNormal } from "./lookup.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ARTICLE = { project: "en.wikipedia", title: "Sample eruption" } as Parameters<typeof askNormal>[1];

/** This function makes a requester whose server gives one answer. */
function requesterOf(body: string, status = 200) {
  const clock = { now: () => NOW, sleep: async () => {} };
  return createRequester({
    source: WIKIMEDIA_DESCRIPTOR.id,
    pace: { scheduler: new HostScheduler(clock, 4), now: clock.now },
    transport: async () => ({ status, statusText: "", headers: {}, body }),
    baseUrl: "https://lookup.example",
    headers: { "user-agent": "alerts-tests" },
    minIntervalMs: 0,
  });
}

describe("the lookups", () => {
  const ask = {
    items: (body: string, status?: number) => askItems(requesterOf(body, status), "enwiki", ["Sample eruption"]),
    normal: (body: string, status?: number) => askNormal(requesterOf(body, status), ARTICLE, NOW),
  };

  it.each(["items", "normal"] as const)("%s: a body that is cut is a fault of the connection, as for each other source", async (name) => {
    const looked = await ask[name]('{"entities": {"Q1"');
    expect(looked).toMatchObject({ ok: false, failure: { kind: "network" } });
    expect(looked.ok ? "" : looked.failure.message).toMatch(/^truncated or malformed body: https:\/\/lookup\.example\//);
  });

  it.each(["items", "normal"] as const)("%s: a whole body of another form is a fault of the server", async (name) => {
    const looked = await ask[name]("{}");
    expect(looked).toMatchObject({ ok: false, failure: { kind: "server" } });
    expect(looked.ok ? "" : looked.failure.message).toContain("the format changed");
  });

  it("gives the rate 0 for an article with no history, and the failure for another status", async () => {
    expect(await ask.normal("{}", 404)).toEqual({ ok: true, value: 0 });
    expect(await ask.normal("{}", 403)).toMatchObject({ ok: false });
  });
});
